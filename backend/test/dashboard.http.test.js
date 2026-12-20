import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';

process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/cloudops-pulse-test';

const { createApp } = await import('../src/app.js');
const { Service } = await import('../src/modules/services/service.model.js');
const { Deployment } = await import('../src/modules/deployments/deployment.model.js');
const { Incident } = await import('../src/modules/incidents/incident.model.js');
const { ActivityLog } = await import('../src/modules/activity/activity.model.js');

async function setupDashboardHttp(t, options = {}) {
  const deployments = options.deployments ?? [];
  const services = options.services ?? [];
  const incidents = options.incidents ?? [];
  const activities = options.activities ?? [];

  t.mock.method(Service, 'find', () => {
    if (options.failDrain) throw new Error('drain outage');
    return { select() { return this; }, lean: async () => [] };
  });
  t.mock.method(Deployment, 'find', () => ({
    select() { return this; },
    lean: async () => [],
  }));
  t.mock.method(Incident, 'find', () => ({
    select() { return this; },
    lean: async () => [],
  }));

  t.mock.method(Service, 'aggregate', async () =>
    services.length > 0 ? [{ _id: 'healthy', count: services.length }] : [],
  );
  t.mock.method(Incident, 'aggregate', async () =>
    incidents.length > 0 ? [{ _id: 'high', count: incidents.length }] : [],
  );
  t.mock.method(Deployment, 'aggregate', async (pipeline) => {
    const match = pipeline[0].$match;
    const filtered = deployments.filter(
      (d) =>
        match.status.$in.includes(d.status) &&
        d.finishedAt instanceof Date &&
        d.finishedAt >= match.finishedAt.$gte &&
        d.finishedAt <= match.finishedAt.$lte,
    );
    const counts = new Map();
    for (const row of filtered) {
      counts.set(row.status, (counts.get(row.status) ?? 0) + 1);
    }
    return Array.from(counts.entries()).map(([id, count]) => ({ _id: id, count }));
  });
  t.mock.method(ActivityLog, 'find', () => ({
    sort() { return this; },
    limit() { return this; },
    lean: async () => activities,
  }));

  const server = createApp().listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  t.after(async () => {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  });

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;

  return async function get(path) {
    const response = await fetch(`${baseUrl}${path}`);
    const payload = await response.json();
    return { status: response.status, payload };
  };
}

test('GET /api/v1/dashboard/summary returns 200 with envelope, default range, and UTC date-only bounds', async (t) => {
  const deployments = [
    { status: 'succeeded', finishedAt: new Date('2026-12-20T18:30:00.000Z') },
    { status: 'failed', finishedAt: new Date('2026-12-20T23:59:59.999Z') },
    { status: 'succeeded', finishedAt: new Date('2026-12-21T00:00:00.000Z') },
  ];
  const get = await setupDashboardHttp(t, {
    services: [{ _id: new mongoose.Types.ObjectId() }],
    incidents: [{ _id: new mongoose.Types.ObjectId() }],
    deployments,
    activities: [{ eventId: 'evt-1', summary: 'Recent' }],
  });

  // Default range works
  const defaultRes = await get('/dashboard/summary');
  assert.equal(defaultRes.status, 200);
  assert.ok(defaultRes.payload.data.range.from);
  assert.ok(defaultRes.payload.data.range.to);
  assert.equal(defaultRes.payload.data.services.byStatus.healthy, 1);
  assert.equal(defaultRes.payload.data.incidents.activeBySeverity.high, 1);

  // Date-only `to` includes the full UTC calendar day (up to 23:59:59.999Z)
  const dateOnlyRes = await get('/dashboard/summary?from=2026-12-01&to=2026-12-20');
  assert.equal(dateOnlyRes.status, 200);
  assert.equal(dateOnlyRes.payload.data.range.from, '2026-12-01T00:00:00.000Z');
  assert.equal(dateOnlyRes.payload.data.range.to, '2026-12-20T23:59:59.999Z');
  assert.equal(dateOnlyRes.payload.data.deployments.total, 2);
  assert.equal(dateOnlyRes.payload.data.deployments.byOutcome.succeeded, 1);
  assert.equal(dateOnlyRes.payload.data.deployments.byOutcome.failed, 1);

  // Full ISO timestamps preserve exact instants
  const isoRes = await get(
    '/dashboard/summary?from=2026-12-20T00:00:00.000Z&to=2026-12-20T20:00:00.000Z',
  );
  assert.equal(isoRes.status, 200);
  assert.equal(isoRes.payload.data.range.from, '2026-12-20T00:00:00.000Z');
  assert.equal(isoRes.payload.data.range.to, '2026-12-20T20:00:00.000Z');
  assert.equal(isoRes.payload.data.deployments.total, 1);
});

test('GET /api/v1/dashboard/summary rejects invalid, empty, repeated, reversed, and >90-day queries with 400', async (t) => {
  const get = await setupDashboardHttp(t);

  for (const query of [
    '?from=not-a-date',
    '?from=',
    '?to=',
    '?from=2026-12-01&from=2026-12-02',
    '?to=2026-12-20&to=2026-12-21',
    '?from=2026-12-20&to=2026-12-01',
    '?from=2026-01-01&to=2026-04-01',
    '?limit=10',
  ]) {
    const res = await get(`/dashboard/summary${query}`);
    assert.equal(res.status, 400, `expected 400 for ${query}`);
    assert.equal(res.payload.error.code, 'VALIDATION_ERROR');
  }
});

test('GET /api/v1/dashboard/summary still returns 200 when pending activity draining fails', async (t) => {
  const logged = [];
  t.mock.method(console, 'error', (...args) => logged.push(args));
  const get = await setupDashboardHttp(t, {
    services: [{ _id: new mongoose.Types.ObjectId() }],
    deployments: [{ status: 'succeeded', finishedAt: new Date('2026-12-10T10:00:00.000Z') }],
    failDrain: true,
  });

  const res = await get('/dashboard/summary?from=2026-12-01&to=2026-12-20');
  assert.equal(res.status, 200);
  assert.equal(res.payload.data.services.total, 1);
  assert.equal(res.payload.data.deployments.total, 1);
  assert.ok(logged.length >= 1);
});
