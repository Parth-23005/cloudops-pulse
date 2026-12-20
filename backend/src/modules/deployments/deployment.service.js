import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { env } from '../../config/env.js';
import { transactionsAvailable } from '../../config/database.js';
import {
  createWithActivity,
  drainPendingActivity,
  mutateWithActivity,
  publishPendingActivity,
} from '../activity/activity.service.js';
import { ActivityLog } from '../activity/activity.model.js';
import { Service } from '../services/service.model.js';
import { ApiError } from '../../utils/ApiError.js';
import { Deployment } from './deployment.model.js';

const activeStatuses = ['queued', 'building', 'deploying'];
const activeSimulations = new Map();

function publicDeployment(deployment) {
  const result = deployment.toObject ? deployment.toObject() : { ...deployment };
  delete result.pendingActivity;
  delete result.finalizationTarget;
  delete result.versionAppliedAt;
  return result;
}

function logDeploymentError(label, context, error) {
  console.error(label, {
    ...context,
    errorName: error?.name ?? 'Error',
    errorCode: error?.code,
    message: typeof error?.message === 'string' ? error.message : String(error),
  });
}

function buildDeploymentMetadata({ serviceId, version, type, rollbackOfDeploymentId }) {
  const metadata = {
    serviceId: String(serviceId),
    version,
    type,
  };
  if (type === 'rollback' && rollbackOfDeploymentId != null) {
    metadata.rollbackOfDeploymentId = String(rollbackOfDeploymentId);
  }
  return metadata;
}

function buildDeploymentSummary({ type, version, phase }) {
  return type === 'rollback'
    ? `Rollback to version ${version} ${phase}`
    : `Deployment of version ${version} ${phase}`;
}

async function drainPendingSafely(context) {
  try {
    await drainPendingActivity();
  } catch (error) {
    logDeploymentError('Pending activity drain failed during deployment query', context, error);
  }
}

function stage(stage, message) {
  return { stage, at: new Date(), message };
}

function sleep(milliseconds, signal) {
  if (signal?.aborted) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, milliseconds);

    function onAbort() {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve(false);
    }

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

async function acquireReservation(serviceId, deploymentId) {
  const service = await Service.findOneAndUpdate(
    { _id: serviceId, deletedAt: null, activeDeploymentId: null },
    { $set: { activeDeploymentId: deploymentId } },
    { returnDocument: 'after', runValidators: true },
  );
  if (!service) {
    const exists = await Service.exists({ _id: serviceId, deletedAt: null });
    if (!exists) throw new ApiError(404, 'SERVICE_NOT_FOUND', 'Service was not found');
    throw new ApiError(409, 'DEPLOYMENT_IN_PROGRESS', 'A deployment is already active for this service');
  }
  return service;
}

async function releaseReservation(serviceId, deploymentId) {
  await Service.updateOne(
    { _id: serviceId, activeDeploymentId: deploymentId },
    { $set: { activeDeploymentId: null } },
  );
}

async function createReservedDeployment({ serviceId, version, requestedOutcome, type, rollbackOfDeploymentId }) {
  const deploymentId = new mongoose.Types.ObjectId();
  const session = transactionsAvailable() ? await Service.db.startSession() : null;
  const queuedSummary = buildDeploymentSummary({ type, version, phase: 'queued' });
  const queuedMetadata = buildDeploymentMetadata({
    serviceId,
    version,
    type,
    rollbackOfDeploymentId,
  });

  try {
    if (session) {
      let deployment;
      await session.withTransaction(async () => {
        const service = await Service.findOneAndUpdate(
          { _id: serviceId, deletedAt: null, activeDeploymentId: null },
          { $set: { activeDeploymentId: deploymentId } },
          { returnDocument: 'after', session, runValidators: true },
        );
        if (!service) {
          const exists = await Service.exists({ _id: serviceId, deletedAt: null }).session(session);
          if (!exists) throw new ApiError(404, 'SERVICE_NOT_FOUND', 'Service was not found');
          throw new ApiError(409, 'DEPLOYMENT_IN_PROGRESS', 'A deployment is already active for this service');
        }

        const previousVersion = service.currentVersion;
        [deployment] = await Deployment.create([{
          _id: deploymentId,
          serviceId,
          version,
          previousVersion,
          type,
          rollbackOfDeploymentId,
          requestedOutcome,
          status: 'queued',
          stageEvents: [stage('queued', queuedSummary)],
        }], { session });
        await ActivityLog.create([{
          eventId: randomUUID(),
          entityType: 'deployment',
          entityId: deploymentId,
          action: 'deployment.queued',
          summary: queuedSummary,
          metadata: queuedMetadata,
          occurredAt: new Date(),
        }], { session });
      });
      return publicDeployment(deployment);
    }

    const service = await acquireReservation(serviceId, deploymentId);
    const previousVersion = service.currentVersion;
    try {
      const deployment = await createWithActivity({
        model: Deployment,
        data: {
          _id: deploymentId,
          serviceId,
          version,
          previousVersion,
          type,
          rollbackOfDeploymentId,
          requestedOutcome,
          status: 'queued',
          stageEvents: [stage('queued', queuedSummary)],
        },
        event: {
          entityType: 'deployment',
          entityId: deploymentId,
          action: 'deployment.queued',
          summary: queuedSummary,
          metadata: queuedMetadata,
        },
      });
      return publicDeployment(deployment);
    } catch (error) {
      let safeToRelease = false;
      try {
        const persistedDeployment = error?.code === 'ACTIVITY_PENDING'
          ? { _id: deploymentId, status: 'queued' }
          : await Deployment.findById(deploymentId).lean();

        if (!persistedDeployment) {
          safeToRelease = true;
        } else if (activeStatuses.includes(persistedDeployment.status)) {
          const failureEvent = {
            eventId: randomUUID(),
            entityType: 'deployment',
            entityId: deploymentId,
            action: 'deployment.failed',
            summary: type === 'rollback'
              ? 'Rollback could not start because its queued activity could not be persisted'
              : 'Deployment could not start because its queued activity could not be persisted',
            metadata: queuedMetadata,
            occurredAt: new Date(),
          };
          const updateResult = await Deployment.updateOne(
            { _id: deploymentId, status: { $in: activeStatuses } },
            {
              $set: {
                status: 'failed',
                finalizationTarget: 'failed',
                failureReason: 'Queued activity persistence failed',
                finishedAt: new Date(),
              },
              $push: {
                stageEvents: stage('failed', 'Deployment was not started'),
                pendingActivity: failureEvent,
              },
            },
          );
          if (updateResult.matchedCount === 1) {
            safeToRelease = true;
          } else {
            const latest = await Deployment.findById(deploymentId).lean();
            safeToRelease = !latest || !activeStatuses.includes(latest.status);
          }
        } else {
          safeToRelease = true;
        }
      } catch (cleanupError) {
        logDeploymentError(
          'Failed to clean up deployment after creation error',
          { serviceId: String(serviceId), deploymentId: String(deploymentId) },
          cleanupError,
        );
      }

      if (safeToRelease) {
        try {
          await releaseReservation(serviceId, deploymentId);
        } catch (releaseError) {
          logDeploymentError(
            'Failed to release deployment reservation after creation error',
            { serviceId: String(serviceId), deploymentId: String(deploymentId) },
            releaseError,
          );
        }
      }
      throw error;
    }
  } finally {
    if (session) await session.endSession();
  }
}

async function finalizeInTransaction(
  deployment,
  finalStatus,
  failureReason = 'Simulated deployment failure',
) {
  const session = await Deployment.db.startSession();
  try {
    await session.withTransaction(async () => {
      const current = await Deployment.findOne({
        _id: deployment._id,
        status: { $in: activeStatuses },
      })
        .select('+finalizationTarget +versionAppliedAt')
        .session(session);
      if (!current) return;

      const effectiveStatus =
        finalStatus === 'failed' &&
        (current.finalizationTarget === 'succeeded' || current.versionAppliedAt != null)
          ? 'succeeded'
          : finalStatus;
      const now = new Date();
      const terminalEvent = {
        eventId: randomUUID(),
        entityType: 'deployment',
        entityId: current._id,
        action: effectiveStatus === 'succeeded' ? 'deployment.succeeded' : 'deployment.failed',
        summary: buildDeploymentSummary({
          type: current.type,
          version: current.version,
          phase: effectiveStatus,
        }),
        metadata: buildDeploymentMetadata({
          serviceId: current.serviceId,
          version: current.version,
          type: current.type,
          rollbackOfDeploymentId: current.rollbackOfDeploymentId,
        }),
        occurredAt: now,
      };

      await Deployment.updateOne(
        { _id: current._id, status: { $in: activeStatuses } },
        {
          $set: {
            status: effectiveStatus,
            finalizationTarget: effectiveStatus,
            versionAppliedAt: effectiveStatus === 'succeeded' ? (current.versionAppliedAt ?? now) : null,
            failureReason: effectiveStatus === 'failed' ? failureReason : null,
            finishedAt: now,
          },
          $push: {
            stageEvents: stage(
              effectiveStatus,
              effectiveStatus === 'succeeded' ? 'Simulation completed successfully' : 'Simulation failed',
            ),
          },
        },
        { session, runValidators: true },
      );

      if (effectiveStatus === 'succeeded') {
        const updatedService = await Service.updateOne(
          { _id: current.serviceId, activeDeploymentId: current._id },
          {
            $set: {
              currentVersion: current.version,
              previousVersion: current.previousVersion,
            },
          },
          { session, runValidators: true },
        );
        if (updatedService.matchedCount !== 1) {
          throw new ApiError(409, 'RESERVATION_LOST', 'Deployment reservation is no longer held by this deployment');
        }
      }

      await ActivityLog.create([terminalEvent], { session });
      await Service.updateOne(
        { _id: current.serviceId, activeDeploymentId: current._id },
        { $set: { activeDeploymentId: null } },
        { session },
      );
    });
  } finally {
    await session.endSession();
  }
}

async function finalizeWithoutTransaction(
  deployment,
  finalStatus,
  failureReason = 'Simulated deployment failure',
) {
  const current = await Deployment.findOne({
    _id: deployment._id,
    status: { $in: activeStatuses },
  })
    .select('+finalizationTarget +versionAppliedAt')
    .lean();
  if (!current) return;

  const effectiveStatus =
    finalStatus === 'failed' &&
    (current.finalizationTarget === 'succeeded' || current.versionAppliedAt != null)
      ? 'succeeded'
      : finalStatus;
  const now = new Date();

  if (effectiveStatus === 'succeeded') {
    if (current.finalizationTarget !== 'succeeded') {
      const intentResult = await Deployment.updateOne(
        { _id: current._id, status: { $in: activeStatuses } },
        { $set: { finalizationTarget: 'succeeded' } },
        { runValidators: true },
      );
      if (intentResult.matchedCount !== 1) {
        return;
      }
    }

    const updated = await Service.updateOne(
      { _id: current.serviceId, activeDeploymentId: current._id },
      {
        $set: {
          currentVersion: current.version,
          previousVersion: current.previousVersion,
        },
      },
    );
    if (updated.matchedCount !== 1) {
      throw new ApiError(409, 'RESERVATION_LOST', 'Deployment reservation is no longer held by this deployment');
    }
  }

  const terminalEvent = {
    entityType: 'deployment',
    entityId: current._id,
    action: effectiveStatus === 'succeeded' ? 'deployment.succeeded' : 'deployment.failed',
    summary: buildDeploymentSummary({
      type: current.type,
      version: current.version,
      phase: effectiveStatus,
    }),
    metadata: buildDeploymentMetadata({
      serviceId: current.serviceId,
      version: current.version,
      type: current.type,
      rollbackOfDeploymentId: current.rollbackOfDeploymentId,
    }),
  };

  try {
    await mutateWithActivity({
      model: Deployment,
      filter: { _id: current._id, status: { $in: activeStatuses } },
      update: {
        $set: {
          status: effectiveStatus,
          finalizationTarget: effectiveStatus,
          versionAppliedAt: effectiveStatus === 'succeeded' ? (current.versionAppliedAt ?? now) : null,
          failureReason: effectiveStatus === 'failed' ? failureReason : null,
          finishedAt: now,
        },
        $push: {
          stageEvents: stage(
            effectiveStatus,
            effectiveStatus === 'succeeded' ? 'Simulation completed successfully' : 'Simulation failed',
          ),
        },
      },
      event: terminalEvent,
    });
  } catch (error) {
    if (error instanceof ApiError && error.code === 'ACTIVITY_PENDING') {
      logDeploymentError(
        'Deployment finalized with pending activity awaiting retry',
        { deploymentId: String(current._id), serviceId: String(current.serviceId) },
        error,
      );
      await releaseReservation(current.serviceId, current._id);
    }
    throw error;
  }

  await releaseReservation(current.serviceId, current._id);
}

async function finalize(
  deployment,
  finalStatus,
  failureReason = 'Simulated deployment failure',
) {
  if (transactionsAvailable()) {
    await finalizeInTransaction(deployment, finalStatus, failureReason);
  } else {
    await finalizeWithoutTransaction(deployment, finalStatus, failureReason);
  }
}

async function setStage(deploymentId, nextStatus, message) {
  const result = await Deployment.updateOne(
    { _id: deploymentId, status: { $in: activeStatuses } },
    {
      $set: { status: nextStatus },
      $push: { stageEvents: stage(nextStatus, message) },
    },
    { runValidators: true },
  );
  return result.matchedCount === 1;
}

function startSimulation(deployment) {
  const id = String(deployment._id);
  const controller = new AbortController();
  const promise = runSimulation(deployment, controller.signal).finally(() => {
    const entry = activeSimulations.get(id);
    if (entry?.promise === promise) {
      activeSimulations.delete(id);
    }
  });
  activeSimulations.set(id, { controller, promise });
}

export async function stopActiveSimulations() {
  while (activeSimulations.size > 0) {
    const entries = Array.from(activeSimulations.entries());
    for (const [, entry] of entries) {
      entry.controller.abort();
    }
    await Promise.allSettled(entries.map(([, entry]) => entry.promise));
    for (const [id, entry] of entries) {
      if (activeSimulations.get(id)?.promise === entry.promise) {
        activeSimulations.delete(id);
      }
    }
  }
}

async function runSimulation(deployment, signal) {
  const delay = env.simulationStageDelayMs;
  try {
    if (signal?.aborted) return;
    if (!(await setStage(deployment._id, 'building', 'Build simulation started'))) return;
    if (!(await sleep(delay, signal)) || signal?.aborted) return;
    if (!(await setStage(deployment._id, 'deploying', 'Deployment simulation started'))) return;
    if (!(await sleep(delay, signal)) || signal?.aborted) return;
    if (signal?.aborted) return;
    const finalStatus = deployment.requestedOutcome === 'success' ? 'succeeded' : 'failed';
    await finalize(deployment, finalStatus);
  } catch (error) {
    if (signal?.aborted) {
      return;
    }
    console.error('Deployment simulation did not finalize', {
      deploymentId: String(deployment._id),
      message: error.message,
    });
  }
}

export async function createDeployment(input) {
  const deployment = await createReservedDeployment({
    serviceId: new mongoose.Types.ObjectId(input.serviceId),
    version: input.version.trim(),
    requestedOutcome: input.requestedOutcome,
    type: 'standard',
    rollbackOfDeploymentId: null,
  });
  startSimulation(deployment);
  return deployment;
}

export async function createRollback(deploymentId, requestedOutcome) {
  const original = await Deployment.findById(deploymentId).lean();
  if (!original) throw new ApiError(404, 'DEPLOYMENT_NOT_FOUND', 'Deployment was not found');
  if (original.status !== 'succeeded' || original.previousVersion == null) {
    throw new ApiError(
      409,
      'ROLLBACK_NOT_AVAILABLE',
      'Rollback requires a succeeded deployment with a captured previous version',
    );
  }

  const rollback = await createReservedDeployment({
    serviceId: original.serviceId,
    version: original.previousVersion,
    requestedOutcome,
    type: 'rollback',
    rollbackOfDeploymentId: original._id,
  });
  startSimulation(rollback);
  return rollback;
}

export async function listDeployments({ serviceId, status, type, page, limit }) {
  await drainPendingSafely({ operation: 'listDeployments' });
  const filter = {};
  if (serviceId) filter.serviceId = serviceId;
  if (status) filter.status = status;
  if (type) filter.type = type;
  const [items, total] = await Promise.all([
    Deployment.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Deployment.countDocuments(filter),
  ]);
  return { items: items.map(publicDeployment), page, limit, total };
}

export async function getDeployment(deploymentId) {
  await drainPendingSafely({ operation: 'getDeployment', deploymentId: String(deploymentId) });
  const deployment = await Deployment.findById(deploymentId).lean();
  if (!deployment) throw new ApiError(404, 'DEPLOYMENT_NOT_FOUND', 'Deployment was not found');
  return publicDeployment(deployment);
}

export async function recoverInterruptedDeployments() {
  const services = await Service.find({ activeDeploymentId: { $ne: null } })
    .select('+activeDeploymentId')
    .lean();
  let recovered = 0;

  for (const service of services) {
    try {
      const deployment = await Deployment.findById(service.activeDeploymentId)
        .select('+finalizationTarget +versionAppliedAt')
        .lean();
      if (!deployment) {
        await releaseReservation(service._id, service.activeDeploymentId);
        recovered += 1;
        continue;
      }

      if (activeStatuses.includes(deployment.status)) {
        const shouldCompleteSuccess =
          deployment.finalizationTarget === 'succeeded' ||
          deployment.versionAppliedAt != null;
        try {
          if (shouldCompleteSuccess) {
            await finalize(deployment, 'succeeded');
          } else {
            await finalize(deployment, 'failed', 'Interrupted by API restart');
          }
          recovered += 1;
        } catch (error) {
          if (error instanceof ApiError && error.code === 'ACTIVITY_PENDING') {
            recovered += 1;
          } else {
            logDeploymentError(
              'Failed to recover interrupted deployment; keeping reservation intact',
              { serviceId: String(service._id), deploymentId: String(deployment._id) },
              error,
            );
          }
        }
        continue;
      }

      if (deployment.status === 'succeeded') {
        const versionAlreadyApplied =
          service.currentVersion === deployment.version &&
          service.previousVersion === deployment.previousVersion;
        if (!versionAlreadyApplied) {
          const updated = await Service.updateOne(
            { _id: service._id, activeDeploymentId: deployment._id },
            {
              $set: {
                currentVersion: deployment.version,
                previousVersion: deployment.previousVersion,
              },
            },
          );
          if (updated.matchedCount !== 1) {
            throw new ApiError(409, 'RESERVATION_LOST', 'Deployment reservation is no longer held by this deployment');
          }
        }
      }

      if (!transactionsAvailable()) {
        try {
          await publishPendingActivity(Deployment, deployment._id);
        } catch (activityError) {
          logDeploymentError(
            'Pending activity could not be published during recovery; retaining for retry',
            { serviceId: String(service._id), deploymentId: String(deployment._id) },
            activityError,
          );
        }
      }
      await releaseReservation(service._id, deployment._id);
      recovered += 1;
    } catch (error) {
      logDeploymentError(
        'Startup recovery failed for service reservation',
        { serviceId: String(service._id), deploymentId: String(service.activeDeploymentId) },
        error,
      );
    }
  }
  return recovered;
}
