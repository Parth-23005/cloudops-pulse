import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';

process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/cloudops-pulse-test';
process.env.SIMULATION_STAGE_DELAY_MS = '0';

const { Service } = await import('../src/modules/services/service.model.js');
const { Deployment } = await import('../src/modules/deployments/deployment.model.js');
const { ActivityLog } = await import('../src/modules/activity/activity.model.js');
const { deleteService } = await import('../src/modules/services/service.service.js');
const {
  createDeployment,
  createRollback,
  getDeployment,
  listDeployments,
  recoverInterruptedDeployments,
  stopActiveSimulations,
} = await import('../src/modules/deployments/deployment.service.js');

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
      const hasAny = (doc.pendingActivity?.length ?? 0) > 0;
      if (expected.$exists && !hasAny) return false;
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

function createMemoryEnv(t, options = {}) {
  const services = [];
  const deployments = [];
  const activities = [];
  let publishCalls = 0;

  const hooks = {
    onActivityWrite: options.onActivityWrite ?? null,
    onServiceUpdate: options.onServiceUpdate ?? null,
    onDeploymentCreate: options.onDeploymentCreate ?? null,
    onDeploymentUpdate: options.onDeploymentUpdate ?? null,
    onFindPending: options.onFindPending ?? null,
  };

  t.mock.method(Service, 'find', (filter) => {
    if (filter?.['pendingActivity.0'] && hooks.onFindPending) hooks.onFindPending('Service');
    return makeChain(services.filter((s) => matchesFilter(s, filter)));
  });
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
    if (hooks.onServiceUpdate) {
      const override = await hooks.onServiceUpdate(filter, update, services);
      if (override !== undefined) return override;
    }
    const doc = services.find((s) => matchesFilter(s, filter));
    if (!doc) return { matchedCount: 0, modifiedCount: 0 };
    applyUpdate(doc, update);
    return { matchedCount: 1, modifiedCount: 1 };
  });

  t.mock.method(Deployment, 'create', async (entries) => {
    if (hooks.onDeploymentCreate) {
      await hooks.onDeploymentCreate(entries);
    }
    const created = entries.map((entry) => {
      const doc = {
        previousVersion: null,
        type: 'standard',
        rollbackOfDeploymentId: null,
        status: 'queued',
        failureReason: null,
        finishedAt: null,
        stageEvents: [],
        finalizationTarget: 'none',
        versionAppliedAt: null,
        pendingActivity: [],
        ...cloneValue(entry),
      };
      deployments.push(doc);
      return cloneValue(doc);
    });
    return created;
  });
  t.mock.method(Deployment, 'find', (filter) => {
    if (filter?.['pendingActivity.0'] && hooks.onFindPending) hooks.onFindPending('Deployment');
    return makeChain(deployments.filter((d) => matchesFilter(d, filter)));
  });
  t.mock.method(Deployment, 'countDocuments', async (filter) =>
    deployments.filter((d) => matchesFilter(d, filter)).length,
  );
  t.mock.method(Deployment, 'findOne', (filter) =>
    makeChain(deployments.find((d) => matchesFilter(d, filter)) ?? null),
  );
  t.mock.method(Deployment, 'findById', (id) =>
    makeChain(deployments.find((d) => String(d._id) === String(id)) ?? null),
  );
  t.mock.method(Deployment, 'exists', async (filter) =>
    deployments.some((d) => matchesFilter(d, filter)) ? { _id: filter.serviceId } : null,
  );
  t.mock.method(Deployment, 'findOneAndUpdate', async (filter, update) => {
    if (hooks.onDeploymentUpdate) {
      await hooks.onDeploymentUpdate('findOneAndUpdate', filter, update);
    }
    const doc = deployments.find((d) => matchesFilter(d, filter));
    if (!doc) return null;
    applyUpdate(doc, update);
    return cloneValue(doc);
  });
  t.mock.method(Deployment, 'updateOne', async (filter, update) => {
    if (hooks.onDeploymentUpdate) {
      const override = await hooks.onDeploymentUpdate('updateOne', filter, update);
      if (override !== undefined) return override;
    }
    const doc = deployments.find((d) => matchesFilter(d, filter));
    if (!doc) return { matchedCount: 0, modifiedCount: 0 };
    applyUpdate(doc, update);
    return { matchedCount: 1, modifiedCount: 1 };
  });

  t.mock.method(ActivityLog, 'updateOne', async (filter, update) => {
    publishCalls += 1;
    if (hooks.onActivityWrite) {
      await hooks.onActivityWrite(filter, update, publishCalls);
    }
    if (!activities.some((a) => a.eventId === filter.eventId) && update.$setOnInsert) {
      activities.push(cloneValue(update.$setOnInsert));
    }
    return { acknowledged: true };
  });

  return {
    services,
    deployments,
    activities,
    hooks,
    getPublishCalls: () => publishCalls,
    seedService(overrides = {}) {
      const doc = {
        _id: new mongoose.Types.ObjectId(),
        name: 'Payments',
        slug: 'payments',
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
    },
    seedDeployment(overrides = {}) {
      const doc = {
        _id: new mongoose.Types.ObjectId(),
        serviceId: services[0]._id,
        version: 'v2',
        previousVersion: 'v1',
        type: 'standard',
        rollbackOfDeploymentId: null,
        status: 'queued',
        requestedOutcome: 'success',
        failureReason: null,
        finishedAt: null,
        stageEvents: [],
        finalizationTarget: 'none',
        versionAppliedAt: null,
        pendingActivity: [],
        ...overrides,
      };
      deployments.push(doc);
      return doc;
    },
  };
}

async function waitForTerminal(deploymentId) {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const deployment = await getDeployment(String(deploymentId));
    if (deployment.status === 'succeeded' || deployment.status === 'failed') {
      return deployment;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`Deployment ${deploymentId} did not finish in time`);
}

test('Deployment schema removes redundant single-field indexes on serviceId and status', () => {
  const indexes = Deployment.schema.indexes();
  assert.ok(indexes.some(([fields]) => fields.serviceId === 1 && fields.createdAt === -1));
  assert.ok(indexes.some(([fields]) => fields.status === 1 && fields.createdAt === -1));
  assert.ok(indexes.some(([fields]) => fields.rollbackOfDeploymentId === 1));
  assert.equal(Deployment.schema.path('serviceId').options.index, undefined);
  assert.equal(Deployment.schema.path('status').options.index, undefined);
});

test('deployment success, failure, concurrent reservation, and metadata consistency', async (t) => {
  const env = createMemoryEnv(t);
  const service = env.seedService({ currentVersion: 'v1', previousVersion: 'v0' });

  const [first, second] = await Promise.allSettled([
    createDeployment({ serviceId: String(service._id), version: 'v2', requestedOutcome: 'success' }),
    createDeployment({ serviceId: String(service._id), version: 'v3', requestedOutcome: 'success' }),
  ]);
  assert.equal([first, second].filter((r) => r.status === 'fulfilled').length, 1);
  const rejected = [first, second].find((r) => r.status === 'rejected');
  assert.equal(rejected.reason.status, 409);
  assert.equal(rejected.reason.code, 'DEPLOYMENT_IN_PROGRESS');

  const winner = [first, second].find((r) => r.status === 'fulfilled').value;
  const terminal = await waitForTerminal(winner._id);
  assert.equal(terminal.status, 'succeeded');
  assert.equal(service.currentVersion, winner.version);
  assert.equal(service.previousVersion, 'v1');
  assert.equal(service.activeDeploymentId, null);
  assert.equal(env.getPublishCalls(), 2, 'queued + terminal only (no redundant publish)');
  assert.ok(env.activities.every((event) => typeof event.metadata.serviceId === 'string'));

  const failing = await createDeployment({
    serviceId: String(service._id),
    version: 'bad-v',
    requestedOutcome: 'failure',
  });
  const failedTerminal = await waitForTerminal(failing._id);
  assert.equal(failedTerminal.status, 'failed');
  assert.equal(service.currentVersion, winner.version);
  assert.equal(service.previousVersion, 'v1');
  assert.equal(service.activeDeploymentId, null);
});

test('historical rollback, failed rollback invariants, and rollback activity metadata', async (t) => {
  const env = createMemoryEnv(t);
  const service = env.seedService({ currentVersion: 'v1', previousVersion: null });

  const d2 = await createDeployment({
    serviceId: String(service._id),
    version: 'v2',
    requestedOutcome: 'success',
  });
  await waitForTerminal(d2._id);

  const d3 = await createDeployment({
    serviceId: String(service._id),
    version: 'v3',
    requestedOutcome: 'success',
  });
  await waitForTerminal(d3._id);
  assert.equal(service.currentVersion, 'v3');
  assert.equal(service.previousVersion, 'v2');

  const failedRollback = await createRollback(String(d2._id), 'failure');
  const failedRbTerminal = await waitForTerminal(failedRollback._id);
  assert.equal(failedRbTerminal.status, 'failed');
  assert.equal(String(failedRbTerminal.rollbackOfDeploymentId), String(d2._id));
  assert.equal(service.currentVersion, 'v3');
  assert.equal(service.previousVersion, 'v2');

  const rollback = await createRollback(String(d2._id), 'success');
  const rbTerminal = await waitForTerminal(rollback._id);
  assert.equal(rbTerminal.status, 'succeeded');
  assert.equal(rbTerminal.version, 'v1');
  assert.equal(String(rbTerminal.rollbackOfDeploymentId), String(d2._id));
  assert.equal(service.currentVersion, 'v1');
  assert.equal(service.previousVersion, 'v3');

  const originalD2 = env.deployments.find((d) => String(d._id) === String(d2._id));
  assert.equal(originalD2.status, 'succeeded');
  assert.equal(originalD2.version, 'v2');

  const rbQueuedEvent = env.activities.find(
    (e) => e.action === 'deployment.queued' && String(e.entityId) === String(rollback._id),
  );
  assert.equal(rbQueuedEvent.metadata.rollbackOfDeploymentId, String(d2._id));
  assert.equal(rbQueuedEvent.metadata.serviceId, String(service._id));
  assert.match(rbQueuedEvent.summary, /^Rollback to version v1 queued$/);

  const rbDoneEvent = env.activities.find(
    (e) => e.action === 'deployment.succeeded' && String(e.entityId) === String(rollback._id),
  );
  assert.equal(rbDoneEvent.metadata.rollbackOfDeploymentId, String(d2._id));
  assert.match(rbDoneEvent.summary, /^Rollback to version v1 succeeded$/);

  const ineligible = env.seedDeployment({ status: 'succeeded', previousVersion: null });
  await assert.rejects(
    () => createRollback(String(ineligible._id), 'success'),
    (error) => error.status === 409 && error.code === 'ROLLBACK_NOT_AVAILABLE',
  );
  await assert.rejects(
    () => createRollback(String(failedRollback._id), 'success'),
    (error) => error.status === 409 && error.code === 'ROLLBACK_NOT_AVAILABLE',
  );
});

test('failed deployment creation cleans up terminal state and releases reservation safely', async (t) => {
  t.mock.method(console, 'error', () => {});
  const env = createMemoryEnv(t, {
    onActivityWrite: async () => { throw new Error('activity store offline'); },
  });
  const service = env.seedService({ currentVersion: 'v1' });

  await assert.rejects(
    () => createDeployment({ serviceId: String(service._id), version: 'v2', requestedOutcome: 'success' }),
    (error) => error.status === 503 && error.code === 'ACTIVITY_PENDING',
  );
  assert.equal(service.activeDeploymentId, null);
  assert.equal(env.deployments.length, 1);
  assert.equal(env.deployments[0].status, 'failed');
  assert.equal(env.deployments[0].pendingActivity.length, 2);
});

test('standalone finalization failure handling preserves invariants and lock safety', async (t) => {
  t.mock.method(console, 'error', () => {});
  const env = createMemoryEnv(t, {
    onServiceUpdate: async (_filter, update) => {
      if (update.$set?.currentVersion !== undefined) {
        return { matchedCount: 0, modifiedCount: 0 };
      }
      return undefined;
    },
  });
  const service = env.seedService({ currentVersion: 'v1' });
  const dep = env.seedDeployment({
    status: 'deploying',
    version: 'v2',
    previousVersion: 'v1',
    finalizationTarget: 'succeeded',
  });
  service.activeDeploymentId = dep._id;

  const recovered = await recoverInterruptedDeployments();
  assert.equal(recovered, 0);
  assert.equal(dep.status, 'deploying', 'must not mark succeeded when version update fails');
  assert.equal(service.activeDeploymentId, dep._id, 'reservation must remain held on unresolved error');
});

test('standalone ACTIVITY_PENDING on finalization keeps version update, pending event, and unlocks service', async (t) => {
  t.mock.method(console, 'error', () => {});
  const env = createMemoryEnv(t, {
    onActivityWrite: async () => { throw new Error('temp activity outage'); },
  });
  const service = env.seedService({ currentVersion: 'v1', previousVersion: null });
  const dep = env.seedDeployment({
    status: 'deploying',
    version: 'v2',
    previousVersion: 'v1',
    finalizationTarget: 'succeeded',
  });
  service.activeDeploymentId = dep._id;

  const recovered = await recoverInterruptedDeployments();
  assert.equal(recovered, 1);
  assert.equal(dep.status, 'succeeded');
  assert.equal(service.currentVersion, 'v2');
  assert.equal(service.previousVersion, 'v1');
  assert.equal(service.activeDeploymentId, null);
  assert.equal(dep.pendingActivity.length, 1);
});

test('recovery isolates failures per service and never fails an already-applied success', async (t) => {
  t.mock.method(console, 'error', () => {});
  const env = createMemoryEnv(t);
  const serviceA = env.seedService({ name: 'A', slug: 'a', currentVersion: 'v1' });
  const serviceB = env.seedService({ name: 'B', slug: 'b', currentVersion: 'v1' });

  const depA = env.seedDeployment({
    serviceId: serviceA._id,
    status: 'deploying',
    version: 'v2',
    previousVersion: 'v1',
  });
  const depB = env.seedDeployment({
    serviceId: serviceB._id,
    status: 'deploying',
    version: 'v2',
    previousVersion: 'v1',
    finalizationTarget: 'succeeded',
  });
  serviceA.activeDeploymentId = depA._id;
  serviceB.activeDeploymentId = depB._id;

  env.hooks.onDeploymentUpdate = async (_op, filter) => {
    if (String(filter._id) === String(depA._id)) {
      throw new Error('transient DB error for A');
    }
    return undefined;
  };

  const recovered = await recoverInterruptedDeployments();
  assert.equal(recovered, 1);
  assert.equal(depA.status, 'deploying');
  assert.equal(serviceA.activeDeploymentId, depA._id);
  assert.equal(depB.status, 'succeeded');
  assert.equal(serviceB.currentVersion, 'v2');
  assert.equal(serviceB.activeDeploymentId, null);
});

test('deployment GET endpoints remain available when pending activity drain fails', async (t) => {
  t.mock.method(console, 'error', () => {});
  const env = createMemoryEnv(t, {
    onFindPending: () => { throw new Error('drain scan failed'); },
  });
  const service = env.seedService();
  const dep = env.seedDeployment({ serviceId: service._id, status: 'succeeded' });

  const list = await listDeployments({ page: 1, limit: 20 });
  assert.equal(list.total, 1);
  assert.equal(String(list.items[0]._id), String(dep._id));

  const detail = await getDeployment(String(dep._id));
  assert.equal(String(detail._id), String(dep._id));
});

test('deleteService rejects deletion while activeDeploymentId is non-null or reserved concurrently', async (t) => {
  const env = createMemoryEnv(t);
  const service = env.seedService({ activeDeploymentId: new mongoose.Types.ObjectId() });

  await assert.rejects(
    () => deleteService(String(service._id)),
    (error) => error.status === 409 && error.code === 'DEPLOYMENT_IN_PROGRESS',
  );
  assert.equal(service.deletedAt, null);

  const raceService = env.seedService({ name: 'Race', slug: 'race', activeDeploymentId: null });
  const originalFindOneAndUpdate = Service.findOneAndUpdate;
  t.mock.method(Service, 'findOneAndUpdate', async (filter, update) => {
    raceService.activeDeploymentId = new mongoose.Types.ObjectId();
    return originalFindOneAndUpdate(filter, update);
  });

  await assert.rejects(
    () => deleteService(String(raceService._id)),
    (error) => error.status === 409 && error.code === 'DEPLOYMENT_IN_PROGRESS',
  );
  assert.equal(raceService.deletedAt, null);
});

test('concurrent v2/v3 race where v3 wins updates versions and rolls back against winning deployment', async (t) => {
  const env = createMemoryEnv(t);
  const service = env.seedService({ currentVersion: 'v1', previousVersion: null });

  const originalFindOneAndUpdate = Service.findOneAndUpdate;
  let releaseV2;
  const v2Started = new Promise((resolve) => {
    let seen = false;
    t.mock.method(Service, 'findOneAndUpdate', async (filter, update) => {
      if (!seen) {
        seen = true;
        resolve();
        await new Promise((r) => { releaseV2 = r; });
      }
      return originalFindOneAndUpdate(filter, update);
    });
  });

  const v2Promise = createDeployment({
    serviceId: String(service._id),
    version: 'v2',
    requestedOutcome: 'success',
  });
  await v2Started;

  const v3Promise = createDeployment({
    serviceId: String(service._id),
    version: 'v3',
    requestedOutcome: 'success',
  });
  const v3Winner = await v3Promise;
  releaseV2();

  const results = await Promise.allSettled([v2Promise, v3Promise]);
  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.status, 409);
  assert.equal(rejected[0].reason.code, 'DEPLOYMENT_IN_PROGRESS');
  assert.equal(fulfilled[0].value.version, 'v3');

  const winnerTerminal = await waitForTerminal(v3Winner._id);
  assert.equal(winnerTerminal.status, 'succeeded');
  assert.equal(service.currentVersion, 'v3');
  assert.equal(service.previousVersion, 'v1');

  const rollback = await createRollback(String(v3Winner._id), 'success');
  assert.equal(rollback.version, 'v1');
  assert.equal(String(rollback.rollbackOfDeploymentId), String(v3Winner._id));
  const rollbackTerminal = await waitForTerminal(rollback._id);
  assert.equal(rollbackTerminal.status, 'succeeded');
  assert.equal(service.currentVersion, 'v1');
  assert.equal(service.previousVersion, 'v3');

  const original = env.deployments.find((d) => String(d._id) === String(v3Winner._id));
  assert.equal(original.status, 'succeeded');
  assert.equal(original.version, 'v3');
  assert.equal(original.previousVersion, 'v1');

  const failedRollback = await createRollback(String(v3Winner._id), 'failure');
  const failedTerminal = await waitForTerminal(failedRollback._id);
  assert.equal(failedTerminal.status, 'failed');
  assert.equal(service.currentVersion, 'v1');
  assert.equal(service.previousVersion, 'v3');
});

test('stopActiveSimulations cancels active simulations promptly without error logs and is idempotent', async (t) => {
  const logged = [];
  t.mock.method(console, 'error', (...args) => logged.push(args));
  const env = createMemoryEnv(t);
  const service = env.seedService({ currentVersion: 'v1' });
  const terminalDep = env.seedDeployment({
    serviceId: service._id,
    status: 'succeeded',
    version: 'v1',
    previousVersion: null,
  });

  const active = await createDeployment({
    serviceId: String(service._id),
    version: 'v2',
    requestedOutcome: 'success',
  });
  await recoverInterruptedDeployments();

  await stopActiveSimulations();
  await stopActiveSimulations();

  assert.equal(logged.length, 0, 'intentional abort must not log simulation failure');
  assert.equal(terminalDep.status, 'succeeded');
  const stopped = env.deployments.find((d) => String(d._id) === String(active._id));
  assert.equal(stopped.status, 'failed');
  assert.equal(stopped.failureReason, 'Interrupted by API restart');
  assert.equal(service.activeDeploymentId, null);
});
