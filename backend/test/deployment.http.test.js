import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';

process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/cloudops-pulse-test';
process.env.SIMULATION_STAGE_DELAY_MS = '0';

const { createApp } = await import('../src/app.js');
const { Service } = await import('../src/modules/services/service.model.js');
const { Deployment } = await import('../src/modules/deployments/deployment.model.js');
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
    else if (key === 'serviceId' && String(doc.serviceId) !== String(expected)) return false;
    else if (key === 'activeDeploymentId') {
      if (expected === null) {
        if (doc.activeDeploymentId !== null) return false;
      } else if (expected && typeof expected === 'object' && '$ne' in expected) {
        if (doc.activeDeploymentId === expected.$ne) return false;
      } else if (String(doc.activeDeploymentId) !== String(expected)) {
        return false;
      }
    } else if (key === 'deletedAt') {
      if (expected === null && doc.deletedAt !== null) return false;
    } else if (key === 'status') {
      if (expected && typeof expected === 'object' && '$in' in expected) {
        if (!expected.$in.includes(doc.status)) return false;
      } else if (doc.status !== expected) {
        return false;
      }
    } else if (key === 'pendingActivity.0') {
      if (expected.$exists && (doc.pendingActivity?.length ?? 0) === 0) return false;
    } else if (key !== '_id' && key !== 'serviceId' && doc[key] !== expected) {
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
    lean: async () => cloneValue(result),
  };
}

function applyUpdate(doc, update) {
  if (update.$set) Object.assign(doc, cloneValue(update.$set));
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

async function setupHttpTestEnv(t) {
  const services = [];
  const deployments = [];
  const activities = [];

  t.mock.method(Service, 'find', (filter) =>
    makeChain(services.filter((s) => matchesFilter(s, filter))),
  );
  t.mock.method(Service, 'findOne', (filter) =>
    makeChain(services.find((s) => matchesFilter(s, filter)) ?? null),
  );
  t.mock.method(Service, 'findById', (id) =>
    makeChain(services.find((s) => String(s._id) === String(id)) ?? null),
  );
  t.mock.method(Service, 'exists', async (filter) =>
    services.some((s) => matchesFilter(s, filter)) ? { _id: filter._id } : null,
  );
  t.mock.method(Service, 'findOneAndUpdate', async (filter, update) => {
    const doc = services.find((s) => matchesFilter(s, filter));
    if (!doc) return null;
    applyUpdate(doc, update);
    return cloneValue(doc);
  });
  t.mock.method(Service, 'updateOne', async (filter, update) => {
    const doc = services.find((s) => matchesFilter(s, filter));
    if (!doc) return { matchedCount: 0, modifiedCount: 0 };
    applyUpdate(doc, update);
    return { matchedCount: 1, modifiedCount: 1 };
  });

  t.mock.method(Deployment, 'create', async (entries) =>
    entries.map((entry) => {
      const doc = {
        previousVersion: null,
        type: 'standard',
        rollbackOfDeploymentId: null,
        status: 'queued',
        failureReason: null,
        startedAt: new Date(),
        finishedAt: null,
        stageEvents: [],
        finalizationTarget: 'none',
        versionAppliedAt: null,
        pendingActivity: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        ...cloneValue(entry),
      };
      deployments.push(doc);
      return cloneValue(doc);
    }),
  );
  t.mock.method(Deployment, 'find', (filter) =>
    makeChain(deployments.filter((d) => matchesFilter(d, filter))),
  );
  t.mock.method(Deployment, 'countDocuments', async (filter) =>
    deployments.filter((d) => matchesFilter(d, filter)).length,
  );
  t.mock.method(Deployment, 'findOne', (filter) =>
    makeChain(deployments.find((d) => matchesFilter(d, filter)) ?? null),
  );
  t.mock.method(Deployment, 'findById', (id) =>
    makeChain(deployments.find((d) => String(d._id) === String(id)) ?? null),
  );
  t.mock.method(Deployment, 'findOneAndUpdate', async (filter, update) => {
    const doc = deployments.find((d) => matchesFilter(d, filter));
    if (!doc) return null;
    applyUpdate(doc, update);
    return cloneValue(doc);
  });
  t.mock.method(Deployment, 'updateOne', async (filter, update) => {
    const doc = deployments.find((d) => matchesFilter(d, filter));
    if (!doc) return { matchedCount: 0, modifiedCount: 0 };
    applyUpdate(doc, update);
    return { matchedCount: 1, modifiedCount: 1 };
  });

  t.mock.method(ActivityLog, 'updateOne', async (filter, update) => {
    if (!activities.some((a) => a.eventId === filter.eventId) && update.$setOnInsert) {
      activities.push(cloneValue(update.$setOnInsert));
    }
    return { acknowledged: true };
  });
  // createApp() registers Incident as an activity owner model; stub its pending scan.
  t.mock.method(Incident, 'find', () => makeChain([]));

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

  async function waitForTerminal(deploymentId) {
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      const { status, payload } = await request(`/deployments/${deploymentId}`);
      assert.equal(status, 200);
      if (payload.data.status === 'succeeded' || payload.data.status === 'failed') {
        return payload.data;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail(`Deployment ${deploymentId} did not reach terminal state`);
  }

  function seedService(overrides = {}) {
    const doc = {
      _id: new mongoose.Types.ObjectId(),
      name: 'Billing API',
      slug: 'billing-api',
      description: '',
      environment: 'production',
      repositoryUrl: null,
      currentVersion: 'v1',
      previousVersion: null,
      status: 'healthy',
      activeDeploymentId: null,
      pendingActivity: [],
      deletedAt: null,
      ...overrides,
    };
    services.push(doc);
    return doc;
  }

  function seedDeployment(overrides = {}) {
    const doc = {
      _id: new mongoose.Types.ObjectId(),
      serviceId: services[0]._id,
      version: 'v2',
      previousVersion: 'v1',
      type: 'standard',
      rollbackOfDeploymentId: null,
      status: 'succeeded',
      requestedOutcome: 'success',
      failureReason: null,
      startedAt: new Date(),
      finishedAt: new Date(),
      stageEvents: [],
      finalizationTarget: 'succeeded',
      versionAppliedAt: new Date(),
      pendingActivity: [],
      createdAt: new Date(),
      updatedAt: new Date(),
      ...overrides,
    };
    deployments.push(doc);
    return doc;
  }

  return { services, deployments, activities, request, waitForTerminal, seedService, seedDeployment };
}

test('POST /api/v1/deployments returns 202 and strips internal fields', async (t) => {
  const env = await setupHttpTestEnv(t);
  const service = env.seedService({ currentVersion: 'v1' });

  const { status, payload } = await env.request('/deployments', {
    method: 'POST',
    body: {
      serviceId: String(service._id),
      version: 'v2',
      requestedOutcome: 'success',
    },
  });

  assert.equal(status, 202);
  assert.equal(payload.data.serviceId, String(service._id));
  assert.equal(payload.data.version, 'v2');
  assert.equal(payload.data.previousVersion, 'v1');
  assert.equal(payload.data.type, 'standard');
  assert.equal(payload.data.status, 'queued');
  assert.equal('pendingActivity' in payload.data, false);
  assert.equal('finalizationTarget' in payload.data, false);
  assert.equal('versionAppliedAt' in payload.data, false);

  const terminal = await env.waitForTerminal(payload.data._id);
  assert.equal(terminal.status, 'succeeded');
  assert.equal(service.currentVersion, 'v2');
  assert.equal(service.previousVersion, 'v1');
  assert.equal(service.activeDeploymentId, null);
});

test('GET /api/v1/deployments and GET /api/v1/deployments/:id return persisted records', async (t) => {
  const env = await setupHttpTestEnv(t);
  const service = env.seedService();
  const otherService = env.seedService({ name: 'Auth', slug: 'auth' });
  const dep = env.seedDeployment({
    serviceId: service._id,
    version: 'v2',
    previousVersion: 'v1',
    type: 'standard',
    status: 'succeeded',
  });
  env.seedDeployment({
    serviceId: otherService._id,
    version: 'v9',
    previousVersion: 'v8',
    type: 'rollback',
    status: 'failed',
  });

  const list = await env.request(
    `/deployments?serviceId=${service._id}&status=succeeded&type=standard&page=1&limit=10`,
  );
  assert.equal(list.status, 200);
  assert.equal(list.payload.data.page, 1);
  assert.equal(list.payload.data.limit, 10);
  assert.equal(list.payload.data.total, 1);
  assert.equal(list.payload.data.items.length, 1);
  assert.equal(list.payload.data.items[0]._id, String(dep._id));
  assert.equal('pendingActivity' in list.payload.data.items[0], false);

  const detail = await env.request(`/deployments/${dep._id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.payload.data._id, String(dep._id));
  assert.equal(detail.payload.data.version, 'v2');
  assert.equal(detail.payload.data.status, 'succeeded');
  assert.equal('finalizationTarget' in detail.payload.data, false);
});

test('POST /api/v1/deployments/:id/rollback returns 202 and completes rollback', async (t) => {
  const env = await setupHttpTestEnv(t);
  const service = env.seedService({ currentVersion: 'v2', previousVersion: 'v1' });
  const original = env.seedDeployment({
    serviceId: service._id,
    version: 'v2',
    previousVersion: 'v1',
    status: 'succeeded',
  });

  const { status, payload } = await env.request(`/deployments/${original._id}/rollback`, {
    method: 'POST',
    body: { requestedOutcome: 'success' },
  });

  assert.equal(status, 202);
  assert.equal(payload.data.type, 'rollback');
  assert.equal(payload.data.rollbackOfDeploymentId, String(original._id));
  assert.equal(payload.data.version, 'v1');
  assert.equal(payload.data.previousVersion, 'v2');
  assert.equal(payload.data.status, 'queued');

  const terminal = await env.waitForTerminal(payload.data._id);
  assert.equal(terminal.status, 'succeeded');
  assert.equal(service.currentVersion, 'v1');
  assert.equal(service.previousVersion, 'v2');
  assert.equal(original.status, 'succeeded');
});

test('invalid payloads, query parameters, and malformed JSON return 400', async (t) => {
  const env = await setupHttpTestEnv(t);

  const badCreate = await env.request('/deployments', {
    method: 'POST',
    body: {
      serviceId: 'invalid-id',
      version: ` ${'x'.repeat(100)} `,
      requestedOutcome: 'maybe',
      status: 'succeeded',
    },
  });
  assert.equal(badCreate.status, 400);
  assert.equal(badCreate.payload.error.code, 'VALIDATION_ERROR');
  assert.ok(Array.isArray(badCreate.payload.error.details));
  assert.ok(badCreate.payload.error.details.some((d) => d.field === 'serviceId'));
  assert.ok(badCreate.payload.error.details.some((d) => d.field === 'version'));
  assert.ok(badCreate.payload.error.details.some((d) => d.field === 'requestedOutcome'));
  assert.ok(badCreate.payload.error.details.some((d) => d.field === 'status'));

  const arrayBody = await env.request('/deployments', {
    method: 'POST',
    body: [],
  });
  assert.equal(arrayBody.status, 400);
  assert.equal(arrayBody.payload.error.code, 'VALIDATION_ERROR');

  const badJson = await env.request('/deployments', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{invalid-json',
  });
  assert.equal(badJson.status, 400);
  assert.equal(badJson.payload.error.code, 'MALFORMED_JSON');

  const badRollbackBody = await env.request(
    `/deployments/${new mongoose.Types.ObjectId()}/rollback`,
    {
      method: 'POST',
      body: { requestedOutcome: 'invalid', version: 'v1' },
    },
  );
  assert.equal(badRollbackBody.status, 400);
  assert.equal(badRollbackBody.payload.error.code, 'VALIDATION_ERROR');
  assert.ok(badRollbackBody.payload.error.details.some((d) => d.field === 'version'));
  assert.ok(badRollbackBody.payload.error.details.some((d) => d.field === 'requestedOutcome'));

  const repeatedQuery = await env.request('/deployments?status=queued&status=failed');
  assert.equal(repeatedQuery.status, 400);
  assert.equal(repeatedQuery.payload.error.code, 'VALIDATION_ERROR');
  assert.ok(repeatedQuery.payload.error.details.some((d) => d.field === 'status'));

  const emptyFilter = await env.request('/deployments?type=');
  assert.equal(emptyFilter.status, 400);
  assert.equal(emptyFilter.payload.error.code, 'VALIDATION_ERROR');

  const badPagination = await env.request('/deployments?page=0&limit=101');
  assert.equal(badPagination.status, 400);
  assert.equal(badPagination.payload.error.code, 'VALIDATION_ERROR');
  assert.ok(badPagination.payload.error.details.some((d) => d.field === 'page'));
  assert.ok(badPagination.payload.error.details.some((d) => d.field === 'limit'));
});

test('invalid and nonexistent deployment IDs and ineligible rollbacks return proper status codes', async (t) => {
  const env = await setupHttpTestEnv(t);
  env.seedService();
  const missingId = new mongoose.Types.ObjectId();

  const invalidGet = await env.request('/deployments/not-an-id');
  assert.equal(invalidGet.status, 400);
  assert.equal(invalidGet.payload.error.code, 'VALIDATION_ERROR');

  const invalidRollback = await env.request('/deployments/not-an-id/rollback', {
    method: 'POST',
    body: { requestedOutcome: 'success' },
  });
  assert.equal(invalidRollback.status, 400);
  assert.equal(invalidRollback.payload.error.code, 'VALIDATION_ERROR');

  const missingGet = await env.request(`/deployments/${missingId}`);
  assert.equal(missingGet.status, 404);
  assert.equal(missingGet.payload.error.code, 'DEPLOYMENT_NOT_FOUND');

  const missingRollback = await env.request(`/deployments/${missingId}/rollback`, {
    method: 'POST',
    body: { requestedOutcome: 'success' },
  });
  assert.equal(missingRollback.status, 404);
  assert.equal(missingRollback.payload.error.code, 'DEPLOYMENT_NOT_FOUND');

  const failedDep = env.seedDeployment({ status: 'failed', previousVersion: 'v1' });
  const rollbackFailed = await env.request(`/deployments/${failedDep._id}/rollback`, {
    method: 'POST',
    body: { requestedOutcome: 'success' },
  });
  assert.equal(rollbackFailed.status, 409);
  assert.equal(rollbackFailed.payload.error.code, 'ROLLBACK_NOT_AVAILABLE');

  const noPrevDep = env.seedDeployment({ status: 'succeeded', previousVersion: null });
  const rollbackNoPrev = await env.request(`/deployments/${noPrevDep._id}/rollback`, {
    method: 'POST',
    body: { requestedOutcome: 'success' },
  });
  assert.equal(rollbackNoPrev.status, 409);
  assert.equal(rollbackNoPrev.payload.error.code, 'ROLLBACK_NOT_AVAILABLE');
});

test('concurrent deployment requests return one 202 and one 409 DEPLOYMENT_IN_PROGRESS', async (t) => {
  const env = await setupHttpTestEnv(t);
  const service = env.seedService({ currentVersion: 'v1' });

  const responses = await Promise.all([
    env.request('/deployments', {
      method: 'POST',
      body: { serviceId: String(service._id), version: 'v2', requestedOutcome: 'success' },
    }),
    env.request('/deployments', {
      method: 'POST',
      body: { serviceId: String(service._id), version: 'v3', requestedOutcome: 'success' },
    }),
  ]);

  const accepted = responses.filter((r) => r.status === 202);
  const conflicted = responses.filter((r) => r.status === 409);
  assert.equal(accepted.length, 1);
  assert.equal(conflicted.length, 1);
  assert.equal(conflicted[0].payload.error.code, 'DEPLOYMENT_IN_PROGRESS');

  const winningVersion = accepted[0].payload.data.version;
  assert.ok(winningVersion === 'v2' || winningVersion === 'v3');
  const terminal = await env.waitForTerminal(accepted[0].payload.data._id);
  assert.equal(terminal.status, 'succeeded');
  assert.equal(service.currentVersion, winningVersion);
  assert.equal(service.previousVersion, 'v1');
});

test('missing or soft-deleted service references return 404 SERVICE_NOT_FOUND', async (t) => {
  const env = await setupHttpTestEnv(t);
  const missingServiceId = new mongoose.Types.ObjectId();
  const deletedService = env.seedService({ deletedAt: new Date() });

  const missingResponse = await env.request('/deployments', {
    method: 'POST',
    body: {
      serviceId: String(missingServiceId),
      version: 'v1',
      requestedOutcome: 'success',
    },
  });
  assert.equal(missingResponse.status, 404);
  assert.equal(missingResponse.payload.error.code, 'SERVICE_NOT_FOUND');

  const deletedResponse = await env.request('/deployments', {
    method: 'POST',
    body: {
      serviceId: String(deletedService._id),
      version: 'v1',
      requestedOutcome: 'success',
    },
  });
  assert.equal(deletedResponse.status, 404);
  assert.equal(deletedResponse.payload.error.code, 'SERVICE_NOT_FOUND');
});
