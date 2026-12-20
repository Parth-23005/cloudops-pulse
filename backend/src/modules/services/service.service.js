import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { transactionsAvailable } from '../../config/database.js';
import { ActivityLog } from '../activity/activity.model.js';
import { createWithActivity, mutateWithActivity } from '../activity/activity.service.js';
import { ApiError } from '../../utils/ApiError.js';
import { Service } from './service.model.js';

function makeSlug(name) {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toPublicService(service) {
  const result = service.toObject ? service.toObject() : { ...service };
  delete result.activeDeploymentId;
  delete result.incidentRefSeq;
  delete result.pendingActivity;
  delete result.deletedAt;
  return result;
}

export async function createService(input) {
  const slug = makeSlug(input.name);
  if (!slug) {
    throw new ApiError(400, 'INVALID_SERVICE_NAME', 'Name must contain at least one letter or number');
  }

  const serviceId = new mongoose.Types.ObjectId();
  const service = await createWithActivity({
    model: Service,
    data: {
      _id: serviceId,
      name: input.name.trim(),
      slug,
      description: input.description?.trim() ?? '',
      environment: input.environment,
      repositoryUrl: input.repositoryUrl?.trim() || null,
    },
    event: {
      entityType: 'service',
      entityId: serviceId,
      action: 'service.created',
      summary: `Service "${input.name.trim()}" was created`,
      metadata: { environment: input.environment },
    },
  });

  return toPublicService(service);
}

export async function listServices({ search, environment, status, page, limit }) {
  const filter = { deletedAt: null };
  if (environment) filter.environment = environment;
  if (status) filter.status = status;
  if (search?.trim()) {
    const expression = new RegExp(escapeRegex(search.trim()), 'i');
    filter.$or = [{ name: expression }, { slug: expression }, { description: expression }];
  }

  const [services, total] = await Promise.all([
    Service.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Service.countDocuments(filter),
  ]);
  return {
    items: services.map(toPublicService),
    page,
    limit,
    total,
  };
}

export async function getService(serviceId) {
  const service = await Service.findOne({ _id: serviceId, deletedAt: null }).lean();
  if (!service) throw new ApiError(404, 'SERVICE_NOT_FOUND', 'Service was not found');
  return toPublicService(service);
}

export async function updateService(serviceId, changes) {
  const update = { $set: {} };
  for (const field of ['name', 'description', 'environment', 'repositoryUrl', 'status']) {
    if (changes[field] !== undefined) {
      if (field === 'repositoryUrl') {
        update.$set[field] = changes[field]?.trim() || null;
      } else {
        update.$set[field] =
          typeof changes[field] === 'string' ? changes[field].trim() : changes[field];
      }
    }
  }
  if (changes.name !== undefined) {
    const slug = makeSlug(changes.name);
    if (!slug) {
      throw new ApiError(400, 'INVALID_SERVICE_NAME', 'Name must contain at least one letter or number');
    }
    update.$set.slug = slug;
  }

  const existing = await Service.findOne({ _id: serviceId, deletedAt: null }).lean();
  if (!existing) throw new ApiError(404, 'SERVICE_NOT_FOUND', 'Service was not found');

  const healthChanged =
    changes.status !== undefined && changes.status !== existing.status;
  const updatedFields = Object.keys(changes).filter(
    (field) => field !== 'status' || healthChanged,
  );
  if (updatedFields.length === 0) {
    return toPublicService(existing);
  }

  const action = healthChanged ? 'service.health_status_changed' : 'service.updated';
  const summary = healthChanged
    ? `Service health changed from ${existing.status} to ${changes.status}`
    : `Service "${existing.name}" was updated`;

  const service = await mutateWithActivity({
    model: Service,
    filter: { _id: serviceId, deletedAt: null },
    update,
    event: {
      entityType: 'service',
      entityId: new mongoose.Types.ObjectId(serviceId),
      action,
      summary,
      metadata: healthChanged
        ? {
            previousStatus: existing.status,
            status: changes.status,
            fields: updatedFields,
          }
        : { fields: Object.keys(changes) },
    },
  });
  return toPublicService(service);
}

export async function deleteService(serviceId) {
  const deletedAt = new Date();

  if (transactionsAvailable()) {
    const session = await Service.db.startSession();
    let deletedService;
    try {
      await session.withTransaction(async () => {
        const service = await Service.findOne({ _id: serviceId, deletedAt: null })
          .select('+activeDeploymentId')
          .session(session)
          .lean();
        if (!service) throw new ApiError(404, 'SERVICE_NOT_FOUND', 'Service was not found');
        if (service.activeDeploymentId != null) {
          throw new ApiError(
            409,
            'DEPLOYMENT_IN_PROGRESS',
            'Service cannot be deleted while a deployment is active',
          );
        }

        for (const modelName of ['Deployment', 'Incident']) {
          const model = mongoose.models[modelName];
          if (model && (await model.exists({ serviceId }).session(session))) {
            throw new ApiError(
              409,
              'SERVICE_IN_USE',
              'Service cannot be deleted while deployments or incidents reference it',
            );
          }
        }

        // Modifying the same Service document creates a write conflict with any
        // concurrent incident create/relink transaction incrementing incidentRefSeq.
        deletedService = await Service.findOneAndUpdate(
          { _id: serviceId, deletedAt: null, activeDeploymentId: null },
          { $set: { deletedAt } },
          { returnDocument: 'after', runValidators: true, session },
        );
        if (!deletedService) {
          throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested resource was not found');
        }

        await ActivityLog.create([{
          eventId: randomUUID(),
          entityType: 'service',
          entityId: new mongoose.Types.ObjectId(serviceId),
          action: 'service.deleted',
          summary: `Service "${service.name}" was deleted`,
          metadata: { slug: service.slug },
          occurredAt: deletedAt,
        }], { session });
      });
      return { id: String(deletedService._id), deletedAt };
    } catch (error) {
      if (error instanceof ApiError && error.code === 'RESOURCE_NOT_FOUND') {
        const current = await Service.findOne({ _id: serviceId, deletedAt: null })
          .select('+activeDeploymentId')
          .lean();
        if (current?.activeDeploymentId != null) {
          throw new ApiError(
            409,
            'DEPLOYMENT_IN_PROGRESS',
            'Service cannot be deleted while a deployment is active',
          );
        }
        throw new ApiError(404, 'SERVICE_NOT_FOUND', 'Service was not found');
      }
      throw error;
    } finally {
      await session.endSession();
    }
  }

  const service = await Service.findOne({ _id: serviceId, deletedAt: null })
    .select('+activeDeploymentId')
    .lean();
  if (!service) throw new ApiError(404, 'SERVICE_NOT_FOUND', 'Service was not found');
  if (service.activeDeploymentId != null) {
    throw new ApiError(
      409,
      'DEPLOYMENT_IN_PROGRESS',
      'Service cannot be deleted while a deployment is active',
    );
  }

  for (const modelName of ['Deployment', 'Incident']) {
    const model = mongoose.models[modelName];
    if (model && (await model.exists({ serviceId }))) {
      throw new ApiError(
        409,
        'SERVICE_IN_USE',
        'Service cannot be deleted while deployments or incidents reference it',
      );
    }
  }

  let updatedService;
  try {
    updatedService = await mutateWithActivity({
      model: Service,
      filter: { _id: serviceId, deletedAt: null, activeDeploymentId: null },
      update: { $set: { deletedAt } },
      event: {
        entityType: 'service',
        entityId: new mongoose.Types.ObjectId(serviceId),
        action: 'service.deleted',
        summary: `Service "${service.name}" was deleted`,
        metadata: { slug: service.slug },
        occurredAt: deletedAt,
      },
    });
  } catch (error) {
    if (error instanceof ApiError && error.code === 'RESOURCE_NOT_FOUND') {
      const current = await Service.findOne({ _id: serviceId, deletedAt: null })
        .select('+activeDeploymentId')
        .lean();
      if (current?.activeDeploymentId != null) {
        throw new ApiError(
          409,
          'DEPLOYMENT_IN_PROGRESS',
          'Service cannot be deleted while a deployment is active',
        );
      }
      throw new ApiError(404, 'SERVICE_NOT_FOUND', 'Service was not found');
    }
    throw error;
  }

  return { id: String(updatedService._id), deletedAt };
}
