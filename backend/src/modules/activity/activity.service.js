import { randomUUID } from 'node:crypto';
import { ActivityLog } from './activity.model.js';
import { transactionsAvailable } from '../../config/database.js';
import { ApiError } from '../../utils/ApiError.js';

const activityOwnerModels = new Set();

function logActivityError(label, context, error) {
  console.error(label, {
    ...context,
    errorName: error?.name ?? 'Error',
    errorCode: error?.code,
    message: typeof error?.message === 'string' ? error.message : String(error),
  });
}

export function registerActivityOwnerModel(model) {
  activityOwnerModels.add(model);
}

function withPendingActivity(update, event) {
  if (update.$push?.pendingActivity || update.$set?.pendingActivity) {
    throw new Error('Domain updates must not set pendingActivity directly');
  }
  return {
    ...update,
    $push: {
      ...update.$push,
      pendingActivity: event,
    },
  };
}

export async function publishPendingActivity(model, documentId) {
  const document = await model
    .findById(documentId)
    .select({ pendingActivity: 1 })
    .lean();

  if (!document) {
    return;
  }

  for (const event of document.pendingActivity ?? []) {
    await ActivityLog.updateOne(
      { eventId: event.eventId },
      { $setOnInsert: event },
      { upsert: true },
    );
    await model.updateOne(
      { _id: documentId },
      { $pull: { pendingActivity: { eventId: event.eventId } } },
    );
  }
}

export async function drainPendingActivity() {
  let drained = 0;
  let failed = 0;

  for (const model of activityOwnerModels) {
    let documents;
    try {
      documents = await model
        .find({ 'pendingActivity.0': { $exists: true } })
        .select({ _id: 1 })
        .lean();
    } catch (error) {
      failed += 1;
      logActivityError(
        'Failed to query pending activity documents',
        { model: model?.modelName },
        error,
      );
      continue;
    }

    for (const document of documents) {
      try {
        await publishPendingActivity(model, document._id);
        drained += 1;
      } catch (error) {
        failed += 1;
        logActivityError(
          'Failed to drain pending activity event',
          { model: model?.modelName, documentId: String(document._id) },
          error,
        );
      }
    }
  }

  return { drained, failed };
}

export async function assertPendingActivityDrained() {
  const result = await drainPendingActivity();
  if (result.failed > 0) {
    throw new ApiError(
      503,
      'ACTIVITY_PENDING',
      'Activity history is temporarily unavailable because pending events could not be persisted',
    );
  }
}

export async function listActivity({ entityType, entityId, action, from, to, page, limit }) {
  const filter = {};
  if (entityType) filter.entityType = entityType;
  if (entityId) filter.entityId = entityId;
  if (action) filter.action = action;
  if (from || to) {
    filter.occurredAt = {};
    if (from) filter.occurredAt.$gte = from;
    if (to) filter.occurredAt.$lte = to;
  }

  const [items, total] = await Promise.all([
    ActivityLog.find(filter)
      .sort({ occurredAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    ActivityLog.countDocuments(filter),
  ]);
  return { items, page, limit, total };
}

export async function mutateWithActivity({ model, filter, update, event }) {
  const activityEvent = {
    ...event,
    eventId: event.eventId ?? randomUUID(),
    occurredAt: event.occurredAt ?? new Date(),
  };

  if (transactionsAvailable()) {
    const session = await model.db.startSession();
    let updatedDocument;
    try {
      await session.withTransaction(async () => {
        updatedDocument = await model.findOneAndUpdate(filter, update, {
          returnDocument: 'after',
          runValidators: true,
          session,
        });
        if (!updatedDocument) {
          throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested resource was not found');
        }
        await ActivityLog.create([activityEvent], { session });
      });
    } finally {
      await session.endSession();
    }
    return updatedDocument;
  }

  const updatedDocument = await model.findOneAndUpdate(
    filter,
    withPendingActivity(update, activityEvent),
    { returnDocument: 'after', runValidators: true },
  );
  if (!updatedDocument) {
    throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested resource was not found');
  }

  try {
    await publishPendingActivity(model, updatedDocument._id);
  } catch (error) {
    logActivityError(
      'Failed to publish pending activity after update',
      {
        model: model?.modelName,
        documentId: String(updatedDocument._id),
        eventId: activityEvent.eventId,
        entityType: activityEvent.entityType,
      },
      error,
    );
    throw new ApiError(
      503,
      'ACTIVITY_PENDING',
      'The data change was saved, but its activity record is pending persistence',
      { eventId: activityEvent.eventId },
    );
  }

  return updatedDocument;
}

export async function createWithActivity({ model, data, event }) {
  const activityEvent = {
    ...event,
    eventId: event.eventId ?? randomUUID(),
    occurredAt: event.occurredAt ?? new Date(),
  };

  if (transactionsAvailable()) {
    const session = await model.db.startSession();
    let createdDocument;
    try {
      await session.withTransaction(async () => {
        [createdDocument] = await model.create([data], { session });
        await ActivityLog.create([activityEvent], { session });
      });
    } finally {
      await session.endSession();
    }
    return createdDocument;
  }

  const [createdDocument] = await model.create([
    { ...data, pendingActivity: [activityEvent] },
  ]);
  try {
    await publishPendingActivity(model, createdDocument._id);
  } catch (error) {
    logActivityError(
      'Failed to publish pending activity after create',
      {
        model: model?.modelName,
        documentId: String(createdDocument._id),
        eventId: activityEvent.eventId,
        entityType: activityEvent.entityType,
      },
      error,
    );
    throw new ApiError(
      503,
      'ACTIVITY_PENDING',
      'The data change was saved, but its activity record is pending persistence',
      { eventId: activityEvent.eventId },
    );
  }

  return createdDocument;
}
