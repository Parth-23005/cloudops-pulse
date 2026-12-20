import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { transactionsAvailable } from '../../config/database.js';
import { ActivityLog } from '../activity/activity.model.js';
import { createWithActivity, mutateWithActivity } from '../activity/activity.service.js';
import { Service } from '../services/service.model.js';
import { ApiError } from '../../utils/ApiError.js';
import { Incident } from './incident.model.js';

function publicIncident(incident) {
  const result = incident.toObject ? incident.toObject() : { ...incident };
  delete result.pendingActivity;
  return result;
}

function transitionConflict(error, message) {
  if (error instanceof ApiError && error.code === 'RESOURCE_NOT_FOUND') {
    throw new ApiError(409, 'INVALID_INCIDENT_TRANSITION', message);
  }
  throw error;
}

function assertTransactionsForServiceLink() {
  if (!transactionsAvailable()) {
    // Standalone MongoDB cannot coordinate cross-document writes between
    // Incident creation/relinking and Service soft deletion safely.
    throw new ApiError(
      503,
      'TRANSACTIONS_REQUIRED',
      'Linking an incident to a service requires MongoDB transaction support to prevent concurrent service deletion races',
    );
  }
}

async function lockActiveServiceReference(serviceId, session) {
  if (serviceId == null) return null;
  // Incrementing incidentRefSeq with timestamps: false forces a write conflict
  // against deleteService on the same Service document without bumping updatedAt.
  const result = await Service.updateOne(
    { _id: serviceId, deletedAt: null },
    { $inc: { incidentRefSeq: 1 } },
    { session, timestamps: false },
  );
  if (result.matchedCount !== 1) {
    throw new ApiError(404, 'SERVICE_NOT_FOUND', 'Service was not found');
  }
  return new mongoose.Types.ObjectId(serviceId);
}

function sameServiceId(left, right) {
  const leftValue = left == null ? null : String(left);
  const rightValue = right == null ? null : String(right);
  return leftValue === rightValue;
}

export async function createIncident(input) {
  const incidentId = new mongoose.Types.ObjectId();
  const title = input.title.trim();
  const description = input.description.trim();
  const startedAt = input.startedAt ? new Date(input.startedAt) : new Date();

  // Unassigned incidents (serviceId == null) require no cross-document lock
  // and remain supported on standalone MongoDB. Service-linked incidents fail
  // closed when transactions are unavailable to prevent write skew with deleteService.
  if (input.serviceId != null) {
    assertTransactionsForServiceLink();
    const session = await Incident.db.startSession();
    let createdIncident;
    try {
      await session.withTransaction(async () => {
        const serviceId = await lockActiveServiceReference(input.serviceId, session);
        const data = {
          _id: incidentId,
          title,
          description,
          serviceId,
          severity: input.severity,
          status: 'open',
          startedAt,
        };
        [createdIncident] = await Incident.create([data], { session });
        await ActivityLog.create([{
          eventId: randomUUID(),
          entityType: 'incident',
          entityId: incidentId,
          action: 'incident.created',
          summary: `Incident "${data.title}" was created`,
          metadata: { severity: data.severity, serviceId: String(serviceId) },
          occurredAt: new Date(),
        }], { session });
      });
      return publicIncident(createdIncident);
    } finally {
      await session.endSession();
    }
  }

  const data = {
    _id: incidentId,
    title,
    description,
    serviceId: null,
    severity: input.severity,
    status: 'open',
    startedAt,
  };
  const incident = await createWithActivity({
    model: Incident,
    data,
    event: {
      entityType: 'incident',
      entityId: incidentId,
      action: 'incident.created',
      summary: `Incident "${data.title}" was created`,
      metadata: { severity: data.severity, serviceId: null },
    },
  });
  return publicIncident(incident);
}

export async function listIncidents({ status, severity, serviceId, from, to, page, limit }) {
  const filter = {};
  if (status) filter.status = status;
  if (severity) filter.severity = severity;
  // Intentional: empty string serviceId filters unassigned incidents (serviceId: null).
  if (serviceId !== undefined) filter.serviceId = serviceId || null;
  if (from || to) {
    filter.startedAt = {};
    if (from) filter.startedAt.$gte = from;
    if (to) filter.startedAt.$lte = to;
  }

  const [items, total] = await Promise.all([
    Incident.find(filter)
      .sort({ startedAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Incident.countDocuments(filter),
  ]);
  return { items: items.map(publicIncident), page, limit, total };
}

export async function getIncident(incidentId) {
  const incident = await Incident.findById(incidentId).lean();
  if (!incident) throw new ApiError(404, 'INCIDENT_NOT_FOUND', 'Incident was not found');
  return publicIncident(incident);
}

function buildUpdatePayload(incident, changes) {
  const set = {};
  const fields = [];
  const metadata = {};

  for (const field of ['title', 'description', 'severity']) {
    if (changes[field] !== undefined) {
      const next = typeof changes[field] === 'string' ? changes[field].trim() : changes[field];
      if (next !== incident[field]) {
        set[field] = next;
        fields.push(field);
        if (field === 'severity') {
          metadata.previousSeverity = incident.severity;
          metadata.severity = next;
        }
      }
    }
  }

  let serviceChanged = false;
  if (changes.serviceId !== undefined && !sameServiceId(changes.serviceId, incident.serviceId)) {
    serviceChanged = true;
    const nextServiceId = changes.serviceId === null
      ? null
      : new mongoose.Types.ObjectId(changes.serviceId);
    set.serviceId = nextServiceId;
    fields.push('serviceId');
    metadata.previousServiceId = incident.serviceId ? String(incident.serviceId) : null;
    metadata.serviceId = nextServiceId ? String(nextServiceId) : null;
  }

  metadata.fields = fields;
  const summary = fields.includes('title')
    ? `Incident "${incident.title}" was updated to "${set.title}"`
    : `Incident "${incident.title}" was updated (${fields.join(', ')})`;

  return { set, fields, metadata, summary, serviceChanged };
}

async function resolveUpdateConflict(incidentId) {
  const latest = await Incident.findById(incidentId).lean();
  if (!latest) {
    throw new ApiError(404, 'INCIDENT_NOT_FOUND', 'Incident was not found');
  }
  if (latest.status === 'resolved') {
    throw new ApiError(409, 'INCIDENT_RESOLVED', 'Resolved incidents cannot be edited');
  }
  throw new ApiError(409, 'INVALID_INCIDENT_TRANSITION', 'Incident changed while it was being updated');
}

export async function updateIncident(incidentId, changes) {
  // Always check incident existence and resolved state before validating a changed service reference.
  const incident = await Incident.findById(incidentId).lean();
  if (!incident) throw new ApiError(404, 'INCIDENT_NOT_FOUND', 'Incident was not found');
  if (incident.status === 'resolved') {
    throw new ApiError(409, 'INCIDENT_RESOLVED', 'Resolved incidents cannot be edited');
  }

  const { set, fields, metadata, summary, serviceChanged } = buildUpdatePayload(incident, changes);
  if (fields.length === 0) {
    return publicIncident(incident);
  }

  const needsServiceCheck = serviceChanged && set.serviceId != null;
  if (needsServiceCheck) {
    assertTransactionsForServiceLink();
    const session = await Incident.db.startSession();
    let updated;
    try {
      await session.withTransaction(async () => {
        await lockActiveServiceReference(set.serviceId, session);
        updated = await Incident.findOneAndUpdate(
          { _id: incidentId, status: { $ne: 'resolved' } },
          { $set: set },
          { returnDocument: 'after', runValidators: true, session },
        );
        if (!updated) {
          throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested resource was not found');
        }
        await ActivityLog.create([{
          eventId: randomUUID(),
          entityType: 'incident',
          entityId: new mongoose.Types.ObjectId(incidentId),
          action: 'incident.updated',
          summary,
          metadata,
          occurredAt: new Date(),
        }], { session });
      });
      return publicIncident(updated);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'RESOURCE_NOT_FOUND') {
        await resolveUpdateConflict(incidentId);
      }
      throw error;
    } finally {
      await session.endSession();
    }
  }

  try {
    const updated = await mutateWithActivity({
      model: Incident,
      filter: { _id: incidentId, status: { $ne: 'resolved' } },
      update: { $set: set },
      event: {
        entityType: 'incident',
        entityId: new mongoose.Types.ObjectId(incidentId),
        action: 'incident.updated',
        summary,
        metadata,
      },
    });
    return publicIncident(updated);
  } catch (error) {
    if (error instanceof ApiError && error.code === 'RESOURCE_NOT_FOUND') {
      await resolveUpdateConflict(incidentId);
    }
    throw error;
  }
}

export async function acknowledgeIncident(incidentId) {
  const incident = await Incident.findById(incidentId).lean();
  if (!incident) throw new ApiError(404, 'INCIDENT_NOT_FOUND', 'Incident was not found');
  if (incident.status !== 'open') {
    throw new ApiError(409, 'INVALID_INCIDENT_TRANSITION', 'Only open incidents can be acknowledged');
  }

  const acknowledgedAt = new Date();
  try {
    const updated = await mutateWithActivity({
      model: Incident,
      filter: { _id: incidentId, status: 'open' },
      update: { $set: { status: 'acknowledged', acknowledgedAt } },
      event: {
        entityType: 'incident',
        entityId: new mongoose.Types.ObjectId(incidentId),
        action: 'incident.acknowledged',
        summary: `Incident "${incident.title}" was acknowledged`,
        metadata: { previousStatus: 'open', status: 'acknowledged' },
        occurredAt: acknowledgedAt,
      },
    });
    return publicIncident(updated);
  } catch (error) {
    transitionConflict(error, 'Incident changed before it could be acknowledged');
  }
}

export async function resolveIncident(incidentId, resolution) {
  if (typeof resolution !== 'string' || resolution.trim().length === 0 || resolution.length > 3000) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Request validation failed', [
      {
        part: 'body',
        field: 'resolution',
        message: 'Must be a non-empty string of at most 3000 characters',
      },
    ]);
  }

  const incident = await Incident.findById(incidentId).lean();
  if (!incident) throw new ApiError(404, 'INCIDENT_NOT_FOUND', 'Incident was not found');
  if (incident.status !== 'acknowledged') {
    throw new ApiError(
      409,
      'INVALID_INCIDENT_TRANSITION',
      'Only acknowledged incidents can be resolved',
    );
  }

  const resolvedAt = new Date();
  try {
    const updated = await mutateWithActivity({
      model: Incident,
      filter: { _id: incidentId, status: 'acknowledged' },
      update: {
        $set: {
          status: 'resolved',
          resolvedAt,
          resolution: resolution.trim(),
        },
      },
      event: {
        entityType: 'incident',
        entityId: new mongoose.Types.ObjectId(incidentId),
        action: 'incident.resolved',
        summary: `Incident "${incident.title}" was resolved`,
        metadata: { previousStatus: 'acknowledged', status: 'resolved' },
        occurredAt: resolvedAt,
      },
    });
    return publicIncident(updated);
  } catch (error) {
    transitionConflict(error, 'Incident changed before it could be resolved');
  }
}
