import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';

process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/cloudops-pulse-test';

const { createApp } = await import('../src/app.js');
const { Service } = await import('../src/modules/services/service.model.js');
const { Deployment } = await import('../src/modules/deployments/deployment.model.js');
const { Incident } = await import('../src/modules/incidents/incident.model.js');
const { ActivityLog } = await import('../src/modules/activity/activity.model.js');

function matchesActivityFilter(doc, filter) {
  if (!filter) return true;
  if (filter.entityType && doc.entityType !== filter.entityType) return false;
  if (filter.entityId && String(doc.entityId) !== String(filter.entityId)) return false;
  if (filter.action && doc.action !== filter.action) return false;
  if (filter.occurredAt) {
    const time = doc.occurredAt.getTime();
    if (filter.occurredAt.$gte && time < filter.occurredAt.$gte.getTime()) return false;
    if (filter.occurredAt.$lte && time > filter.occurredAt.$lte.getTime()) return false;
  }
  return true;
}

async function setupActivityHttp(t, events) {
  const emptyDrain = () => ({ select() { return this; }, lean: async () => [] });
  t.mock.method(Service, 'find', emptyDrain);
  t.mock.method(Deployment, 'find', emptyDrain);
  t.mock.method(Incident, 'find', emptyDrain);

  t.mock.method(ActivityLog, 'find', (filter) => {
    const matched = events.filter((event) => matchesActivityFilter(event, filter));
    let start = 0;
    let count = matched.length;
    return {
      sort() { return this; },
      skip(n) { start = n; return this; },
      limit(n) { count = n; return this; },
      lean: async () => matched.slice(start, start + count),
    };
  });
  t.mock.method(ActivityLog, 'countDocuments', async (filter) =>
    events.filter((event) => matchesActivityFilter(event, filter)).length,
  );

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

test('GET /api/v1/activity date-only to includes full UTC day, full ISO stays exact, invalid dates return 400', async (t) => {
  const entityId = new mongoose.Types.ObjectId();
  const events = [
    {
      eventId: 'evt-afternoon',
      entityType: 'incident',
      entityId,
      action: 'incident.resolved',
      summary: 'Afternoon event',
      occurredAt: new Date('2026-12-20T13:10:36.350Z'),
    },
    {
      eventId: 'evt-end-of-day',
      entityType: 'incident',
      entityId,
      action: 'incident.updated',
      summary: 'Last ms of day',
      occurredAt: new Date('2026-12-20T23:59:59.999Z'),
    },
    {
      eventId: 'evt-next-day',
      entityType: 'incident',
      entityId,
      action: 'incident.created',
      summary: 'Next day event',
      occurredAt: new Date('2026-12-21T00:00:00.000Z'),
    },
  ];
  const get = await setupActivityHttp(t, events);

  const sameDay = await get('/activity?from=2026-12-20&to=2026-12-20&page=1&limit=10');
  assert.equal(sameDay.status, 200);
  assert.equal(sameDay.payload.data.total, 2);
  assert.deepEqual(
    sameDay.payload.data.items.map((item) => item.eventId),
    ['evt-afternoon', 'evt-end-of-day'],
  );

  // Pagination preserved
  const page2 = await get('/activity?from=2026-12-20&to=2026-12-20&page=2&limit=1');
  assert.equal(page2.status, 200);
  assert.equal(page2.payload.data.total, 2);
  assert.equal(page2.payload.data.page, 2);
  assert.equal(page2.payload.data.limit, 1);
  assert.equal(page2.payload.data.items.length, 1);

  // Full ISO timestamp stays exact
  const exactIso = await get(
    '/activity?from=2026-12-20T00:00:00.000Z&to=2026-12-20T12:00:00.000Z&page=1&limit=10',
  );
  assert.equal(exactIso.status, 200);
  assert.equal(exactIso.payload.data.total, 0);

  // Invalid calendar date returns 400 VALIDATION_ERROR
  const invalidDate = await get('/activity?from=2026-02-31&to=2026-12-20');
  assert.equal(invalidDate.status, 400);
  assert.equal(invalidDate.payload.error.code, 'VALIDATION_ERROR');
});
