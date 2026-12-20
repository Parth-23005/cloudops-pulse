import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';

process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/cloudops-pulse-test';

const { connectDatabase } = await import('../src/config/database.js');
const { createApp } = await import('../src/app.js');
const { Service } = await import('../src/modules/services/service.model.js');
const { Incident } = await import('../src/modules/incidents/incident.model.js');
const { ActivityLog } = await import('../src/modules/activity/activity.model.js');

function cloneValue(value) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof mongoose.Types.ObjectId) return new mongoose.Types.ObjectId(value);
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(cloneValue);
  const copy = {};
  for (const [key, entry] of Object.entries(value)) {
    copy[key] = cloneValue(entry);
  }
  return copy;
}

function matchesFilter(doc, filter) {
  if (!filter) return true;
  for (const [key, expected] of Object.entries(filter)) {
    if (key === '_id' && String(doc._id) !== String(expected)) return false;
    else if (key === 'serviceId') {
      if (expected === null && doc.serviceId !== null) return false;
      if (expected !== null && String(doc.serviceId) !== String(expected)) return false;
    } else if (key === 'deletedAt') {
      if (expected === null && doc.deletedAt !== null) return false;
    } else if (key === 'status') {
      if (expected && typeof expected === 'object' && '$ne' in expected) {
        if (doc.status === expected.$ne) return false;
      } else if (doc.status !== expected) {
        return false;
      }
    } else if (key === 'startedAt' && expected && typeof expected === 'object') {
      const value = new Date(doc.startedAt).getTime();
      if (expected.$gte && value < new Date(expected.$gte).getTime()) return false;
      if (expected.$lte && value > new Date(expected.$lte).getTime()) return false;
    } else if (key !== '_id' && doc[key] !== expected) {
      return false;
    }
  }
  return true;
}

function makeChain(result) {
  return {
    select() { return this; },
    sort() { return this; },
    skip() { return this; },
    limit() { return this; },
    session() { return this; },
    lean: async () => cloneValue(result),
  };
}

function applyUpdate(doc, update) {
  if (update.$set) Object.assign(doc, cloneValue(update.$set));
  if (update.$inc) {
    for (const [key, delta] of Object.entries(update.$inc)) {
      doc[key] = (doc[key] ?? 0) + delta;
    }
  }
  if (update.$push) {
    for (const [key, value] of Object.entries(update.$push)) {
      doc[key] = [...(doc[key] ?? []), cloneValue(value)];
    }
  }
  if (update.$pull?.pendingActivity?.eventId) {
    const targetId = update.$pull.pendingActivity.eventId;
    doc.pendingActivity = (doc.pendingActivity ?? []).filter((e) => e.eventId !== targetId);
  }
}

async function enableMockTransactions(t) {
  t.mock.method(mongoose, 'connect', async () => mongoose);
  const originalDb = mongoose.connection.db;
  Object.defineProperty(mongoose.connection, 'db', {
    configurable: true,
    value: { admin: () => ({ command: async () => ({ setName: 'rs0' }) }) },
  });
  await connectDatabase();
  return () => {
    Object.defineProperty(mongoose.connection, 'db', {
      configurable: true,
      value: originalDb,
    });
  };
}

async function setupHttpEnv(t) {
  const services = [];
  const incidents = [];
  const activities = [];

  function activeStore(session) {
    return session?.__tx ?? { services, incidents, activities };
  }

  t.mock.method(Service.db, 'startSession', async () => {
    let txState = null;
    return {
      get __tx() { return txState; },
      async withTransaction(fn) {
        txState = {
          services: cloneValue(services),
          incidents: cloneValue(incidents),
          activities: cloneValue(activities),
        };
        try {
          const result = await fn();
          services.splice(0, services.length, ...txState.services);
          incidents.splice(0, incidents.length, ...txState.incidents);
          activities.splice(0, activities.length, ...txState.activities);
          txState = null;
          return result;
        } catch (error) {
          txState = null;
          throw error;
        }
      },
      async endSession() {},
    };
  });

  t.mock.method(Service, 'updateOne', async (filter, update, options = {}) => {
    const s = activeStore(options.session);
    const doc = s.services.find((entry) => matchesFilter(entry, filter));
    if (!doc) return { matchedCount: 0, modifiedCount: 0 };
    applyUpdate(doc, update);
    return { matchedCount: 1, modifiedCount: 1 };
  });

  t.mock.method(Incident, 'create', async (entries, options = {}) => {
    const s = activeStore(options.session);
    return entries.map((entry) => {
      const doc = {
        serviceId: null,
        status: 'open',
        startedAt: new Date(),
        acknowledgedAt: null,
        resolvedAt: null,
        resolution: null,
        pendingActivity: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        ...cloneValue(entry),
      };
      s.incidents.push(doc);
      return cloneValue(doc);
    });
  });
  t.mock.method(Incident, 'find', (filter) =>
    makeChain(incidents.filter((i) => matchesFilter(i, filter))),
  );
  t.mock.method(Incident, 'countDocuments', async (filter) =>
    incidents.filter((i) => matchesFilter(i, filter)).length,
  );
  t.mock.method(Incident, 'findById', (id) =>
    makeChain(incidents.find((i) => String(i._id) === String(id)) ?? null),
  );
  t.mock.method(Incident, 'findOneAndUpdate', async (filter, update, options = {}) => {
    const s = activeStore(options.session);
    const doc = s.incidents.find((i) => matchesFilter(i, filter));
    if (!doc) return null;
    applyUpdate(doc, update);
    return cloneValue(doc);
  });
  t.mock.method(Incident, 'updateOne', async (filter, update, options = {}) => {
    const s = activeStore(options.session);
    const doc = s.incidents.find((i) => matchesFilter(i, filter));
    if (!doc) return { matchedCount: 0, modifiedCount: 0 };
    applyUpdate(doc, update);
    return { matchedCount: 1, modifiedCount: 1 };
  });

  t.mock.method(ActivityLog, 'create', async (entries, options = {}) => {
    const s = activeStore(options.session);
    for (const entry of entries) {
      s.activities.push(cloneValue(entry));
    }
    return cloneValue(entries);
  });
  t.mock.method(ActivityLog, 'updateOne', async (filter, update) => {
    if (!activities.some((a) => a.eventId === filter.eventId) && update.$setOnInsert) {
      activities.push(cloneValue(update.$setOnInsert));
    }
    return { acknowledged: true };
  });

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

  async function request(path, options = {}) {
    const headers = { ...(options.headers ?? {}) };
    let body = options.body;
    if (body !== undefined && typeof body !== 'string') {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(body);
    }
    const response = await fetch(`${baseUrl}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body,
    });
    const payload = await response.json();
    return { status: response.status, payload };
  }

  return {
    services,
    incidents,
    activities,
    request,
    seedService(overrides = {}) {
      const doc = {
        _id: new mongoose.Types.ObjectId(),
        name: 'Payments',
        slug: 'payments',
        incidentRefSeq: 0,
        deletedAt: null,
        ...overrides,
      };
      services.push(doc);
      return doc;
    },
    seedIncident(overrides = {}) {
      const doc = {
        _id: new mongoose.Types.ObjectId(),
        title: 'API latency',
        description: 'p99 elevated',
        serviceId: null,
        severity: 'high',
        status: 'open',
        startedAt: new Date('2026-12-20T01:00:00Z'),
        acknowledgedAt: null,
        resolvedAt: null,
        resolution: null,
        pendingActivity: [],
        ...overrides,
      };
      incidents.push(doc);
      return doc;
    },
  };
}

// Standalone fail-closed HTTP test runs BEFORE mock transactions are enabled.
test('POST /api/v1/incidents returns 503 TRANSACTIONS_REQUIRED for service-linked incident on standalone MongoDB', async (t) => {
  const env = await setupHttpEnv(t);
  const service = env.seedService();

  const linked = await env.request('/incidents', {
    method: 'POST',
    body: {
      title: 'Linked outage',
      description: 'Needs transactions',
      severity: 'high',
      serviceId: String(service._id),
    },
  });
  assert.equal(linked.status, 503);
  assert.equal(linked.payload.error.code, 'TRANSACTIONS_REQUIRED');

  const unassigned = await env.request('/incidents', {
    method: 'POST',
    body: {
      title: 'Unassigned outage',
      description: 'Allowed standalone',
      severity: 'low',
    },
  });
  assert.equal(unassigned.status, 201);
});

test('full incident HTTP lifecycle: create, get, patch, acknowledge, resolve, and conflict guards', async (t) => {
  const restoreDb = await enableMockTransactions(t);
  t.after(restoreDb);
  const env = await setupHttpEnv(t);
  const service = env.seedService();

  const created = await env.request('/incidents', {
    method: 'POST',
    body: {
      title: 'Outage',
      description: 'Gateway 502',
      severity: 'high',
      serviceId: String(service._id),
      startedAt: '2026-12-20T01:00:00Z',
    },
  });
  assert.equal(created.status, 201);
  assert.equal(created.payload.data.status, 'open');
  assert.equal('pendingActivity' in created.payload.data, false);
  const id = created.payload.data._id;

  const detail = await env.request(`/incidents/${id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.payload.data._id, id);

  const directResolve = await env.request(`/incidents/${id}/resolve`, {
    method: 'POST',
    body: { resolution: 'Too early' },
  });
  assert.equal(directResolve.status, 409);
  assert.equal(directResolve.payload.error.code, 'INVALID_INCIDENT_TRANSITION');

  const patched = await env.request(`/incidents/${id}`, {
    method: 'PATCH',
    body: { severity: 'critical', title: 'Major outage' },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.payload.data.severity, 'critical');
  assert.equal(patched.payload.data.title, 'Major outage');

  const acked = await env.request(`/incidents/${id}/acknowledge`, { method: 'POST' });
  assert.equal(acked.status, 200);
  assert.equal(acked.payload.data.status, 'acknowledged');

  const resolved = await env.request(`/incidents/${id}/resolve`, {
    method: 'POST',
    body: { resolution: 'Rolled back deployment.' },
  });
  assert.equal(resolved.status, 200);
  assert.equal(resolved.payload.data.status, 'resolved');
  assert.equal(resolved.payload.data.resolution, 'Rolled back deployment.');

  const editAfterResolve = await env.request(`/incidents/${id}`, {
    method: 'PATCH',
    body: { title: 'Blocked' },
  });
  assert.equal(editAfterResolve.status, 409);
  assert.equal(editAfterResolve.payload.error.code, 'INCIDENT_RESOLVED');

  assert.deepEqual(
    env.activities.map((a) => a.action),
    ['incident.created', 'incident.updated', 'incident.acknowledged', 'incident.resolved'],
  );
});

test('GET /api/v1/incidents supports filtering including unassigned (?serviceId=)', async (t) => {
  const env = await setupHttpEnv(t);
  const service = env.seedService();
  const linked = env.seedIncident({
    serviceId: service._id,
    status: 'open',
    severity: 'critical',
    startedAt: new Date('2026-12-20T05:00:00Z'),
  });
  const unassigned = env.seedIncident({
    serviceId: null,
    status: 'open',
    severity: 'low',
    startedAt: new Date('2026-12-19T05:00:00Z'),
  });

  const unassignedRes = await env.request('/incidents?serviceId=');
  assert.equal(unassignedRes.status, 200);
  assert.equal(unassignedRes.payload.data.total, 1);
  assert.equal(unassignedRes.payload.data.items[0]._id, String(unassigned._id));

  const filteredRes = await env.request(
    `/incidents?serviceId=${service._id}&status=open&severity=critical&from=2026-12-20T00:00:00Z&to=2026-12-20T23:59:59Z&page=1&limit=10`,
  );
  assert.equal(filteredRes.status, 200);
  assert.equal(filteredRes.payload.data.total, 1);
  assert.equal(filteredRes.payload.data.items[0]._id, String(linked._id));
});

test('GET /api/v1/incidents date-only to includes full UTC day while full ISO to stays exact', async (t) => {
  const env = await setupHttpEnv(t);
  const afternoon = env.seedIncident({
    title: 'Afternoon incident',
    startedAt: new Date('2026-12-20T13:09:50.237Z'),
  });
  env.seedIncident({
    title: 'Next day incident',
    startedAt: new Date('2026-12-21T00:00:00.000Z'),
  });

  const sameDay = await env.request('/incidents?from=2026-12-20&to=2026-12-20&page=1&limit=10');
  assert.equal(sameDay.status, 200);
  assert.equal(sameDay.payload.data.total, 1);
  assert.equal(sameDay.payload.data.items[0]._id, String(afternoon._id));

  const exactIso = await env.request(
    '/incidents?from=2026-12-20T00:00:00.000Z&to=2026-12-20T12:00:00.000Z&page=1&limit=10',
  );
  assert.equal(exactIso.status, 200);
  assert.equal(exactIso.payload.data.total, 0);

  const invalidDate = await env.request('/incidents?from=2026-02-31&to=2026-12-20');
  assert.equal(invalidDate.status, 400);
  assert.equal(invalidDate.payload.error.code, 'VALIDATION_ERROR');
});

test('incident HTTP validation and 404 handling reject bad payloads, unexpected fields, and missing refs', async (t) => {
  const restoreDb = await enableMockTransactions(t);
  t.after(restoreDb);
  const env = await setupHttpEnv(t);
  const inc = env.seedIncident({ status: 'acknowledged' });
  const missingId = new mongoose.Types.ObjectId();

  const badCreate = await env.request('/incidents', {
    method: 'POST',
    body: { title: ' ', description: '', severity: 'blocker', serviceId: '' },
  });
  assert.equal(badCreate.status, 400);
  assert.equal(badCreate.payload.error.code, 'VALIDATION_ERROR');

  const repeatedQuery = await env.request('/incidents?status=open&status=resolved');
  assert.equal(repeatedQuery.status, 400);
  assert.equal(repeatedQuery.payload.error.code, 'VALIDATION_ERROR');

  const badAckBody = await env.request(`/incidents/${inc._id}/acknowledge`, {
    method: 'POST',
    body: { extra: true },
  });
  assert.equal(badAckBody.status, 400);
  assert.equal(badAckBody.payload.error.code, 'VALIDATION_ERROR');

  const emptyResolution = await env.request(`/incidents/${inc._id}/resolve`, {
    method: 'POST',
    body: { resolution: '   ' },
  });
  assert.equal(emptyResolution.status, 400);
  assert.equal(emptyResolution.payload.error.code, 'VALIDATION_ERROR');

  const extraResolveField = await env.request(`/incidents/${inc._id}/resolve`, {
    method: 'POST',
    body: { resolution: 'Fixed', status: 'resolved' },
  });
  assert.equal(extraResolveField.status, 400);
  assert.equal(extraResolveField.payload.error.code, 'VALIDATION_ERROR');

  const badId = await env.request('/incidents/not-an-id');
  assert.equal(badId.status, 400);
  assert.equal(badId.payload.error.code, 'VALIDATION_ERROR');

  const missingIncident = await env.request(`/incidents/${missingId}`);
  assert.equal(missingIncident.status, 404);
  assert.equal(missingIncident.payload.error.code, 'INCIDENT_NOT_FOUND');

  const missingServiceCreate = await env.request('/incidents', {
    method: 'POST',
    body: {
      title: 'Missing svc',
      description: 'Details',
      severity: 'low',
      serviceId: String(missingId),
    },
  });
  assert.equal(missingServiceCreate.status, 404);
  assert.equal(missingServiceCreate.payload.error.code, 'SERVICE_NOT_FOUND');
});
