import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';

process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/cloudops-pulse-test';

const { connectDatabase } = await import('../src/config/database.js');
const { Service } = await import('../src/modules/services/service.model.js');
const { Incident } = await import('../src/modules/incidents/incident.model.js');
const { ActivityLog } = await import('../src/modules/activity/activity.model.js');
const { deleteService, getService } = await import('../src/modules/services/service.service.js');
const {
  acknowledgeIncident,
  createIncident,
  resolveIncident,
  updateIncident,
} = await import('../src/modules/incidents/incident.service.js');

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
    } else if (key === 'activeDeploymentId') {
      if (expected === null && doc.activeDeploymentId !== null) return false;
    } else if (key === 'deletedAt') {
      if (expected === null && doc.deletedAt !== null) return false;
    } else if (key === 'status') {
      if (expected && typeof expected === 'object' && '$ne' in expected) {
        if (doc.status === expected.$ne) return false;
      } else if (doc.status !== expected) {
        return false;
      }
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

function createMemoryEnv(t, hooks = {}) {
  const services = [];
  const incidents = [];
  const activities = [];
  const updateOptionsSeen = [];
  let txChain = Promise.resolve();

  function activeStore(session) {
    return session?.__tx ?? { services, incidents, activities };
  }

  function makeSession() {
    let txState = null;
    const session = {
      get __tx() { return txState; },
      async withTransaction(fn) {
        // Serialize simulated transactions like WiredTiger write-conflict retry on
        // shared Service documents so snapshot interleavings cannot both commit.
        let release;
        const previous = txChain;
        txChain = new Promise((resolve) => { release = resolve; });
        await previous;
        try {
          txState = {
            services: cloneValue(services),
            incidents: cloneValue(incidents),
            activities: cloneValue(activities),
          };
          const result = await fn();
          for (const [storeArr, nextArr] of [
            [services, txState.services],
            [incidents, txState.incidents],
            [activities, txState.activities],
          ]) {
            for (const nextDoc of nextArr) {
              const idx = storeArr.findIndex((d) =>
                nextDoc._id !== undefined && d._id !== undefined
                  ? String(d._id) === String(nextDoc._id)
                  : nextDoc.eventId !== undefined && d.eventId === nextDoc.eventId,
              );
              if (idx >= 0) {
                Object.assign(storeArr[idx], nextDoc);
              } else {
                storeArr.push(nextDoc);
              }
            }
          }
          txState = null;
          return result;
        } catch (error) {
          txState = null;
          throw error;
        } finally {
          release();
        }
      },
      async endSession() {},
    };
    return session;
  }

  t.mock.method(Service.db, 'startSession', async () => makeSession());

  t.mock.method(Service, 'findOne', (filter) => {
    const store = activeStore(null);
    let sessionUsed = null;
    return {
      select() { return this; },
      session(s) { sessionUsed = s; return this; },
      lean: async () => {
        const s = sessionUsed ? activeStore(sessionUsed) : store;
        const found = s.services.find((doc) => matchesFilter(doc, filter)) ?? null;
        return cloneValue(found);
      },
    };
  });
  t.mock.method(Service, 'exists', (filter) => {
    let sessionUsed = null;
    const promise = Promise.resolve().then(() => {
      const s = activeStore(sessionUsed);
      return s.services.some((doc) => matchesFilter(doc, filter)) ? { _id: filter._id } : null;
    });
    promise.session = (s) => { sessionUsed = s; return promise; };
    return promise;
  });
  t.mock.method(Service, 'updateOne', async (filter, update, options = {}) => {
    updateOptionsSeen.push({ filter: cloneValue(filter), update: cloneValue(update), options: { timestamps: options.timestamps, hasSession: Boolean(options.session) } });
    const s = activeStore(options.session);
    const doc = s.services.find((entry) => matchesFilter(entry, filter));
    if (!doc) return { matchedCount: 0, modifiedCount: 0 };
    applyUpdate(doc, update);
    if (options.timestamps !== false) doc.updatedAt = new Date();
    return { matchedCount: 1, modifiedCount: 1 };
  });
  t.mock.method(Service, 'findOneAndUpdate', async (filter, update, options = {}) => {
    const s = activeStore(options.session);
    const doc = s.services.find((entry) => matchesFilter(entry, filter));
    if (!doc) return null;
    applyUpdate(doc, update);
    if (options.timestamps !== false) doc.updatedAt = new Date();
    return cloneValue(doc);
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
        ...cloneValue(entry),
      };
      s.incidents.push(doc);
      return cloneValue(doc);
    });
  });
  t.mock.method(Incident, 'exists', (filter) => {
    let sessionUsed = null;
    const promise = Promise.resolve().then(() => {
      const s = activeStore(sessionUsed);
      return s.incidents.some((doc) => matchesFilter(doc, filter)) ? { _id: filter.serviceId } : null;
    });
    promise.session = (s) => { sessionUsed = s; return promise; };
    return promise;
  });
  t.mock.method(Incident, 'findById', (id) => {
    let sessionUsed = null;
    return {
      select() { return this; },
      session(s) { sessionUsed = s; return this; },
      lean: async () => {
        const s = activeStore(sessionUsed);
        return cloneValue(s.incidents.find((i) => String(i._id) === String(id)) ?? null);
      },
    };
  });
  t.mock.method(Incident, 'findOneAndUpdate', async (filter, update, options = {}) => {
    if (hooks.beforeIncidentUpdate) {
      await hooks.beforeIncidentUpdate(filter, update, incidents);
    }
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

  return {
    services,
    incidents,
    activities,
    updateOptionsSeen,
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
        incidentRefSeq: 0,
        pendingActivity: [],
        deletedAt: null,
        updatedAt: new Date('2026-12-01T00:00:00Z'),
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
        startedAt: new Date(),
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

// --- Standalone mode tests (MUST run before enableMockTransactions flips module state) ---

test('standalone MongoDB fails closed for service-linked incident mutations while allowing unassigned incidents', async (t) => {
  const env = createMemoryEnv(t);
  const service = env.seedService();

  // Unassigned incident succeeds on standalone MongoDB
  const unassigned = await createIncident({
    title: 'Global blip',
    description: 'No service attached',
    severity: 'low',
  });
  assert.equal(unassigned.status, 'open');
  assert.equal(unassigned.serviceId, null);

  // Service-linked create fails closed with 503 TRANSACTIONS_REQUIRED
  await assert.rejects(
    () =>
      createIncident({
        title: 'Linked incident',
        description: 'Cannot safely guard deleteService without transactions',
        severity: 'high',
        serviceId: String(service._id),
      }),
    (error) => error.status === 503 && error.code === 'TRANSACTIONS_REQUIRED',
  );

  // Linking an existing unassigned incident to a service also fails closed
  await assert.rejects(
    () => updateIncident(String(unassigned._id), { serviceId: String(service._id) }),
    (error) => error.status === 503 && error.code === 'TRANSACTIONS_REQUIRED',
  );

  assert.equal(env.incidents.length, 1);
  assert.equal(env.incidents[0].serviceId, null);
  assert.equal(env.activities.length, 1);
});

test('direct resolveIncident validates resolution note at service layer', async (t) => {
  const env = createMemoryEnv(t);
  const inc = env.seedIncident({ status: 'acknowledged' });

  for (const badNote of [undefined, null, 42, '', '   ', 'x'.repeat(3001)]) {
    await assert.rejects(
      () => resolveIncident(String(inc._id), badNote),
      (error) => error.status === 400 && error.code === 'VALIDATION_ERROR',
    );
  }
  assert.equal(inc.status, 'acknowledged');
  assert.equal(env.activities.length, 0);
});

test('duplicate concurrent acknowledge and resolve allow only one transition', async (t) => {
  const env = createMemoryEnv(t);
  const inc = env.seedIncident({ status: 'open' });

  const ackResults = await Promise.allSettled([
    acknowledgeIncident(String(inc._id)),
    acknowledgeIncident(String(inc._id)),
  ]);
  assert.equal(ackResults.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(
    ackResults.find((r) => r.status === 'rejected').reason.code,
    'INVALID_INCIDENT_TRANSITION',
  );

  const resolveResults = await Promise.allSettled([
    resolveIncident(String(inc._id), 'Fixed once'),
    resolveIncident(String(inc._id), 'Fixed twice'),
  ]);
  assert.equal(resolveResults.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(
    resolveResults.find((r) => r.status === 'rejected').reason.code,
    'INVALID_INCIDENT_TRANSITION',
  );
  assert.deepEqual(
    env.activities.map((a) => a.action),
    ['incident.acknowledged', 'incident.resolved'],
  );
});

test('updateIncident checks existence and resolved state before validating changed serviceId', async (t) => {
  const env = createMemoryEnv(t);
  const nonexistentServiceId = String(new mongoose.Types.ObjectId());
  const missingIncidentId = String(new mongoose.Types.ObjectId());

  await assert.rejects(
    () => updateIncident(missingIncidentId, { serviceId: nonexistentServiceId }),
    (error) => error.status === 404 && error.code === 'INCIDENT_NOT_FOUND',
  );

  const resolved = env.seedIncident({ status: 'resolved', resolution: 'Done' });
  await assert.rejects(
    () => updateIncident(String(resolved._id), { serviceId: nonexistentServiceId }),
    (error) => error.status === 409 && error.code === 'INCIDENT_RESOLVED',
  );
});

test('concurrent resolve winning during updateIncident returns 409 INCIDENT_RESOLVED', async (t) => {
  const env = createMemoryEnv(t, {
    beforeIncidentUpdate: async (_filter, _update, list) => {
      list[0].status = 'resolved';
      list[0].resolution = 'Resolved concurrently';
    },
  });
  const inc = env.seedIncident({ status: 'acknowledged' });

  await assert.rejects(
    () => updateIncident(String(inc._id), { title: 'Stale edit' }),
    (error) => error.status === 409 && error.code === 'INCIDENT_RESOLVED',
  );
  assert.equal(env.activities.length, 0);
});

test('no-op update skips database write and activity event', async (t) => {
  const env = createMemoryEnv(t);
  const service = env.seedService();
  const inc = env.seedIncident({
    title: 'API latency',
    description: 'p99 elevated',
    severity: 'high',
    serviceId: service._id,
  });

  const result = await updateIncident(String(inc._id), {
    title: '  API latency  ',
    description: 'p99 elevated',
    severity: 'high',
    serviceId: String(service._id),
  });
  assert.equal(result.title, 'API latency');
  assert.equal(env.activities.length, 0);
});

test('Incident schema removes redundant field-level indexes and adds startedAt sort index', () => {
  const indexes = Incident.schema.indexes();
  assert.equal(Incident.schema.path('serviceId').options.index, undefined);
  assert.equal(Incident.schema.path('status').options.index, undefined);
  assert.ok(indexes.some(([fields]) => fields.status === 1 && fields.severity === 1 && fields.createdAt === -1));
  assert.ok(indexes.some(([fields]) => fields.serviceId === 1 && fields.createdAt === -1));
  assert.ok(indexes.some(([fields]) => fields.startedAt === -1 && fields._id === -1));
});

test('Service schema keeps incidentRefSeq hidden and excluded from public payload', async (t) => {
  assert.equal(Service.schema.path('incidentRefSeq').options.select, false);
  const env = createMemoryEnv(t);
  const service = env.seedService({ incidentRefSeq: 3 });
  const publicView = await getService(String(service._id));
  assert.equal('incidentRefSeq' in publicView, false);
});

// --- Transaction mode tests (enables supportsTransactions via connectDatabase) ---

test('transactional lifecycle uses incidentRefSeq write conflict with timestamps: false and rejects invalid transitions', async (t) => {
  const restoreDb = await enableMockTransactions(t);
  t.after(restoreDb);
  const env = createMemoryEnv(t);
  const service = env.seedService();
  const originalUpdatedAt = service.updatedAt.getTime();

  const created = await createIncident({
    title: 'Checkout errors',
    description: '5xx spike',
    severity: 'high',
    serviceId: String(service._id),
  });
  assert.equal(created.status, 'open');
  assert.equal('pendingActivity' in created, false);
  assert.equal(service.incidentRefSeq, 1);
  assert.equal(service.updatedAt.getTime(), originalUpdatedAt, 'incidentRefSeq must not bump Service.updatedAt');
  assert.equal(env.updateOptionsSeen[0].options.timestamps, false);
  assert.equal(env.updateOptionsSeen[0].options.hasSession, true);

  await assert.rejects(
    () => resolveIncident(String(created._id), 'Skipping ack'),
    (error) => error.status === 409 && error.code === 'INVALID_INCIDENT_TRANSITION',
  );

  const updated = await updateIncident(String(created._id), {
    title: 'Checkout 502 spike',
    severity: 'critical',
  });
  assert.equal(updated.title, 'Checkout 502 spike');
  assert.equal(updated.severity, 'critical');

  const acked = await acknowledgeIncident(String(created._id));
  assert.equal(acked.status, 'acknowledged');
  assert.ok(acked.acknowledgedAt instanceof Date);

  await assert.rejects(
    () => acknowledgeIncident(String(created._id)),
    (error) => error.status === 409 && error.code === 'INVALID_INCIDENT_TRANSITION',
  );

  const resolved = await resolveIncident(String(created._id), 'Rolled back release.');
  assert.equal(resolved.status, 'resolved');
  assert.equal(resolved.resolution, 'Rolled back release.');
  assert.ok(resolved.resolvedAt instanceof Date);

  await assert.rejects(
    () => acknowledgeIncident(String(created._id)),
    (error) => error.status === 409 && error.code === 'INVALID_INCIDENT_TRANSITION',
  );
  await assert.rejects(
    () => resolveIncident(String(created._id), 'Already resolved'),
    (error) => error.status === 409 && error.code === 'INVALID_INCIDENT_TRANSITION',
  );
  await assert.rejects(
    () => updateIncident(String(created._id), { title: 'Blocked' }),
    (error) => error.status === 409 && error.code === 'INCIDENT_RESOLVED',
  );

  assert.deepEqual(
    env.activities.map((a) => a.action),
    ['incident.created', 'incident.updated', 'incident.acknowledged', 'incident.resolved'],
  );
  assert.match(env.activities[1].summary, /updated to "Checkout 502 spike"/);
  assert.equal(env.activities[1].metadata.previousSeverity, 'high');
  assert.equal(env.activities[1].metadata.severity, 'critical');
  assert.deepEqual(env.activities[1].metadata.fields, ['title', 'severity']);
});

test('transactional createIncident vs deleteService prevents write skew in both commit orders', async (t) => {
  const restoreDb = await enableMockTransactions(t);
  t.after(restoreDb);
  const env = createMemoryEnv(t);

  // Order A: createIncident wins -> deleteService returns 409 SERVICE_IN_USE
  const serviceA = env.seedService({ name: 'A', slug: 'a' });
  const [createA, deleteA] = await Promise.allSettled([
    createIncident({
      title: 'Alert A',
      description: 'Race A',
      severity: 'high',
      serviceId: String(serviceA._id),
    }),
    deleteService(String(serviceA._id)),
  ]);
  assert.equal(createA.status, 'fulfilled');
  assert.equal(deleteA.status, 'rejected');
  assert.equal(deleteA.reason.status, 409);
  assert.equal(deleteA.reason.code, 'SERVICE_IN_USE');
  assert.equal(serviceA.deletedAt, null);

  // Order B: deleteService wins -> createIncident returns 404 SERVICE_NOT_FOUND
  const serviceB = env.seedService({ name: 'B', slug: 'b' });
  const [deleteB, createB] = await Promise.allSettled([
    deleteService(String(serviceB._id)),
    createIncident({
      title: 'Alert B',
      description: 'Race B',
      severity: 'high',
      serviceId: String(serviceB._id),
    }),
  ]);
  assert.equal(deleteB.status, 'fulfilled');
  assert.equal(createB.status, 'rejected');
  assert.equal(createB.reason.status, 404);
  assert.equal(createB.reason.code, 'SERVICE_NOT_FOUND');
  assert.ok(serviceB.deletedAt instanceof Date);
  assert.equal(
    env.incidents.some((i) => String(i.serviceId) === String(serviceB._id)),
    false,
  );
});

test('transactional updateIncident service relink vs deleteService prevents write skew in both commit orders', async (t) => {
  const restoreDb = await enableMockTransactions(t);
  t.after(restoreDb);
  const env = createMemoryEnv(t);

  // Order A: updateIncident starts first and wins -> deleteService returns 409 SERVICE_IN_USE
  const serviceA = env.seedService({ name: 'Relink A', slug: 'relink-a' });
  const incA = env.seedIncident({ title: 'Unassigned A', serviceId: null });
  const updatePromiseA = updateIncident(String(incA._id), { serviceId: String(serviceA._id) });
  await Promise.resolve();
  const deletePromiseA = deleteService(String(serviceA._id));
  const [updateA, deleteA] = await Promise.allSettled([updatePromiseA, deletePromiseA]);
  assert.equal(updateA.status, 'fulfilled');
  assert.equal(deleteA.status, 'rejected');
  assert.equal(deleteA.reason.status, 409);
  assert.equal(deleteA.reason.code, 'SERVICE_IN_USE');
  assert.equal(serviceA.deletedAt, null);
  assert.equal(String(incA.serviceId), String(serviceA._id));

  // Order B: deleteService wins -> updateIncident returns 404 SERVICE_NOT_FOUND
  const serviceB = env.seedService({ name: 'Relink B', slug: 'relink-b' });
  const incB = env.seedIncident({ title: 'Unassigned B', serviceId: null });
  const [deleteB, updateB] = await Promise.allSettled([
    deleteService(String(serviceB._id)),
    updateIncident(String(incB._id), { serviceId: String(serviceB._id) }),
  ]);
  assert.equal(deleteB.status, 'fulfilled');
  assert.equal(updateB.status, 'rejected');
  assert.equal(updateB.reason.status, 404);
  assert.equal(updateB.reason.code, 'SERVICE_NOT_FOUND');
  assert.ok(serviceB.deletedAt instanceof Date);
  assert.equal(incB.serviceId, null);
});
