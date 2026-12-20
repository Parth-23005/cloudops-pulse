import { drainPendingActivity } from '../activity/activity.service.js';
import { ActivityLog } from '../activity/activity.model.js';
import { Deployment } from '../deployments/deployment.model.js';
import { Incident } from '../incidents/incident.model.js';
import { Service } from '../services/service.model.js';
import { ApiError } from '../../utils/ApiError.js';
import { normalizeDashboardRange } from './dashboard.validation.js';

const serviceStatuses = ['healthy', 'degraded', 'down'];
const incidentSeverities = ['low', 'medium', 'high', 'critical'];
const deploymentStatuses = ['succeeded', 'failed'];
const recentActivityLimit = 10;

function countsByKey(rows, values) {
  return Object.fromEntries(
    values.map((value) => [
      value,
      rows.find((row) => row._id === value)?.count ?? 0,
    ]),
  );
}

async function drainPendingSafely() {
  try {
    await drainPendingActivity();
  } catch (error) {
    console.error('Pending activity drain failed during dashboard query', {
      errorName: error?.name ?? 'Error',
      errorCode: error?.code,
      message: typeof error?.message === 'string' ? error.message : String(error),
    });
  }
}

/**
 * Returns dashboard summary metrics:
 * - `services`: current snapshot of non-deleted services by health status.
 * - `incidents`: current snapshot of active (open/acknowledged) incidents by severity.
 * - `deployments`: completed outcomes (succeeded/failed, standard + rollback) within `range` by `finishedAt`.
 * - `recentActivity`: latest 10 global ActivityLog entries sorted by { occurredAt: -1, _id: -1 }.
 */
export async function getDashboardSummary(input = {}, options = {}) {
  const { issues, range } = normalizeDashboardRange(input, options.now);
  if (issues.length > 0) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'Request validation failed',
      issues.map((issue) => ({ part: 'query', ...issue })),
    );
  }

  await drainPendingSafely();

  const { from: rangeStart, to: rangeEnd } = range;
  const deploymentRange = {
    finishedAt: { $gte: rangeStart, $lte: rangeEnd },
    status: { $in: deploymentStatuses },
  };

  const [serviceRows, incidentRows, deploymentRows, recentActivity] = await Promise.all([
    Service.aggregate([
      { $match: { deletedAt: null } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    Incident.aggregate([
      { $match: { status: { $in: ['open', 'acknowledged'] } } },
      { $group: { _id: '$severity', count: { $sum: 1 } } },
    ]),
    Deployment.aggregate([
      { $match: deploymentRange },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    ActivityLog.find()
      .sort({ occurredAt: -1, _id: -1 })
      .limit(recentActivityLimit)
      .lean(),
  ]);

  return {
    range: { from: rangeStart, to: rangeEnd },
    services: {
      total: serviceRows.reduce((total, row) => total + row.count, 0),
      byStatus: countsByKey(serviceRows, serviceStatuses),
    },
    incidents: {
      activeTotal: incidentRows.reduce((total, row) => total + row.count, 0),
      activeBySeverity: countsByKey(incidentRows, incidentSeverities),
    },
    deployments: {
      total: deploymentRows.reduce((total, row) => total + row.count, 0),
      byOutcome: countsByKey(deploymentRows, deploymentStatuses),
    },
    recentActivity,
  };
}
