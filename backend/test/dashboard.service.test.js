import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';

process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/cloudops-pulse-test';

const { Service } = await import('../src/modules/services/service.model.js');
const { Deployment } = await import('../src/modules/deployments/deployment.model.js');
const { Incident } = await import('../src/modules/incidents/incident.model.js');
const { ActivityLog } = await import('../src/modules/activity/activity.model.js');
const { getDashboardSummary } = await import('../src/modules/dashboard/dashboard.service.js');

function aggregateFrom(items, pipeline) {
  let rows = items.slice();
  for (const stage of pipeline) {
    if (stage.$match) {
      rows = rows.filter((item) => {
        for (const [key, condition] of Object.entries(stage.$match)) {
          if (condition === null) {
            if (item[key] !== null) return false;
          } else if (condition && typeof condition === 'object') {
            if ('$in' in condition && !condition.$in.includes(item[key])) return false;
            if ('$gte' in condition && (!(item[key] instanceof Date) || item[key] < condition.$gte)) {
              return false;
            }
            if ('$lte' in condition && (!(item[key] instanceof Date) || item[key] > condition.$lte)) {
              return false;
            }
          } else if (item[key] !== condition) {
            return false;
          }
        }
        return true;
      });
    } else if (stage.$group) {
      const field = stage.$group._id.slice(1);
      const counts = new Map();
      for (const row of rows) {
        const key = row[field];
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      rows = Array.from(counts.entries()).map(([id, count]) => ({ _id: id, count }));
    }
  }
  return rows;
}

function makeActivityChain(items, onQuery) {
  let sortSpec = null;
  let limitCount = items.length;
  return {
    select() { return this; },
    sort(spec) { sortSpec = spec; return this; },
    limit(n) { limitCount = n; return this; },
    lean: async () => {
      if (onQuery) onQuery({ sortSpec, limitCount });
      const copy = items.slice();
      if (sortSpec?.occurredAt === -1) {
        copy.sort((a, b) => {
          const timeDiff = b.occurredAt.getTime() - a.occurredAt.getTime();
          if (timeDiff !== 0) return timeDiff;
          return String(b._id).localeCompare(String(a._id));
        });
      }
      return copy.slice(0, limitCount);
    },
  };
}

function createMocks(t, data = {}, hooks = {}) {
  const services = data.services ?? [];
  const deployments = data.deployments ?? [];
  const incidents = data.incidents ?? [];
  const activities = data.activities ?? [];
  const pipelines = {};

  t.mock.method(Service, 'find', () => {
    if (hooks.onPendingDrain) hooks.onPendingDrain('Service');
    return { select() { return this; }, lean: async () => [] };
  });
  t.mock.method(Deployment, 'find', () => {
    if (hooks.onPendingDrain) hooks.onPendingDrain('Deployment');
    return { select() { return this; }, lean: async () => [] };
  });
  t.mock.method(Incident, 'find', () => {
    if (hooks.onPendingDrain) hooks.onPendingDrain('Incident');
    return { select() { return this; }, lean: async () => [] };
  });

  t.mock.method(Service, 'aggregate', async (pipeline) => {
    pipelines.service = pipeline;
    return aggregateFrom(services, pipeline);
  });
  t.mock.method(Incident, 'aggregate', async (pipeline) => {
    pipelines.incident = pipeline;
    return aggregateFrom(incidents, pipeline);
  });
  t.mock.method(Deployment, 'aggregate', async (pipeline) => {
    pipelines.deployment = pipeline;
    return aggregateFrom(deployments, pipeline);
  });
  t.mock.method(ActivityLog, 'find', () =>
    makeActivityChain(activities, hooks.onActivityQuery),
  );

  return { pipelines };
}

test('Deployment model defines compound { status: 1, finishedAt: -1 } index without duplicating createdAt index', () => {
  const indexes = Deployment.schema.indexes();
  assert.ok(indexes.some(([fields]) => fields.status === 1 && fields.createdAt === -1));
  assert.ok(indexes.some(([fields]) => fields.status === 1 && fields.finishedAt === -1));
  assert.equal(
    indexes.filter(([fields]) => fields.status === 1 && fields.finishedAt === -1).length,
    1,
  );
});

test('empty database returns zero-filled buckets and default 30 UTC calendar-day range', async (t) => {
  const now = new Date('2026-12-20T15:00:00.000Z');
  const { pipelines } = createMocks(t);

  const summary = await getDashboardSummary({}, { now });

  assert.equal(summary.range.from.toISOString(), '2026-11-21T00:00:00.000Z');
  assert.equal(summary.range.to.toISOString(), '2026-12-20T23:59:59.999Z');
  assert.deepEqual(summary.services, {
    total: 0,
    byStatus: { healthy: 0, degraded: 0, down: 0 },
  });
  assert.deepEqual(summary.incidents, {
    activeTotal: 0,
    activeBySeverity: { low: 0, medium: 0, high: 0, critical: 0 },
  });
  assert.deepEqual(summary.deployments, {
    total: 0,
    byOutcome: { succeeded: 0, failed: 0 },
  });
  assert.deepEqual(summary.recentActivity, []);
  assert.deepEqual(pipelines.deployment[0].$match, {
    finishedAt: { $gte: summary.range.from, $lte: summary.range.to },
    status: { $in: ['succeeded', 'failed'] },
  });
});

test('dashboard computes accurate counts, excludes soft-deleted/resolved/in-progress, includes rollbacks once, and caps/sorts recentActivity', async (t) => {
  const now = new Date('2026-12-20T15:00:00.000Z');
  let capturedActivityQuery;

  const services = [
    { status: 'healthy', deletedAt: null },
    { status: 'healthy', deletedAt: null },
    { status: 'degraded', deletedAt: null },
    { status: 'down', deletedAt: new Date('2026-12-10T00:00:00Z') }, // excluded
  ];
  const incidents = [
    { status: 'open', severity: 'critical' },
    { status: 'acknowledged', severity: 'high' },
    { status: 'open', severity: 'critical' },
    { status: 'resolved', severity: 'low' }, // excluded
  ];
  const deployments = [
    { status: 'succeeded', type: 'standard', finishedAt: new Date('2026-12-01T00:00:00.000Z') },
    { status: 'succeeded', type: 'rollback', finishedAt: new Date('2026-12-20T23:59:59.999Z') },
    { status: 'failed', type: 'standard', finishedAt: new Date('2026-12-15T12:00:00.000Z') },
    { status: 'queued', type: 'standard', finishedAt: null }, // excluded
    { status: 'building', type: 'standard', finishedAt: null }, // excluded
    { status: 'deploying', type: 'standard', finishedAt: null }, // excluded
    { status: 'succeeded', type: 'standard', finishedAt: new Date('2026-11-30T23:59:59.999Z') }, // before range
    { status: 'failed', type: 'standard', finishedAt: new Date('2026-12-21T00:00:00.000Z') }, // after range
  ];
  const tieTime = new Date('2026-12-20T12:00:00.000Z');
  const activities = Array.from({ length: 12 }, (_, index) => ({
    _id: new mongoose.Types.ObjectId(String(index + 1).padStart(24, '0')),
    eventId: `evt-${index + 1}`,
    occurredAt: index >= 10 ? tieTime : new Date(tieTime.getTime() - (12 - index) * 1000),
  }));

  createMocks(t, { services, incidents, deployments, activities }, {
    onActivityQuery: (info) => { capturedActivityQuery = info; },
  });

  const summary = await getDashboardSummary(
    { from: '2026-12-01', to: '2026-12-20' },
    { now },
  );

  assert.deepEqual(summary.services, {
    total: 3,
    byStatus: { healthy: 2, degraded: 1, down: 0 },
  });
  assert.deepEqual(summary.incidents, {
    activeTotal: 3,
    activeBySeverity: { low: 0, medium: 0, high: 1, critical: 2 },
  });
  assert.deepEqual(summary.deployments, {
    total: 3,
    byOutcome: { succeeded: 2, failed: 1 },
  });
  assert.equal(summary.recentActivity.length, 10);
  assert.deepEqual(capturedActivityQuery.sortSpec, { occurredAt: -1, _id: -1 });
  assert.equal(capturedActivityQuery.limitCount, 10);
  // Deterministic _id descending tie-break for identical timestamps
  assert.equal(summary.recentActivity[0].eventId, 'evt-12');
  assert.equal(summary.recentActivity[1].eventId, 'evt-11');
});

test('direct getDashboardSummary rejects invalid, reversed, and >90-day ranges with 400 VALIDATION_ERROR', async (t) => {
  createMocks(t);
  const now = new Date('2026-12-20T12:00:00.000Z');

  for (const badInput of [
    { from: 'not-a-date' },
    { from: new Date('invalid') },
    { from: '2026-12-20', to: '2026-12-01' },
    { from: '2026-01-01', to: '2026-04-01' },
    { from: ['2026-12-01'] },
    { from: '2026-12-01', to: '' },
  ]) {
    await assert.rejects(
      () => getDashboardSummary(badInput, { now }),
      (error) => error.status === 400 && error.code === 'VALIDATION_ERROR',
    );
  }
});

test('getDashboardSummary continues returning persisted metrics when drainPendingActivity fails', async (t) => {
  const logged = [];
  t.mock.method(console, 'error', (...args) => logged.push(args));
  createMocks(
    t,
    {
      services: [{ status: 'healthy', deletedAt: null }],
      incidents: [{ status: 'open', severity: 'medium' }],
      deployments: [{ status: 'succeeded', finishedAt: new Date('2026-12-10T00:00:00Z') }],
    },
    {
      onPendingDrain: () => {
        throw new Error('pending activity scan temporarily unavailable');
      },
    },
  );

  const summary = await getDashboardSummary(
    { from: '2026-12-01', to: '2026-12-20' },
    { now: new Date('2026-12-20T12:00:00Z') },
  );
  assert.equal(summary.services.total, 1);
  assert.equal(summary.incidents.activeTotal, 1);
  assert.equal(summary.deployments.total, 1);
  assert.ok(logged.length >= 1, 'drain failure must be safely logged');
});
