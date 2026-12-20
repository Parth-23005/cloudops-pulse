import assert from 'node:assert/strict';
import test from 'node:test';

process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/cloudops-pulse-test';

const { ActivityLog } = await import('../src/modules/activity/activity.model.js');
const { Service } = await import('../src/modules/services/service.model.js');
const {
  createWithActivity,
  drainPendingActivity,
  mutateWithActivity,
} = await import('../src/modules/activity/activity.service.js');
const { listActivityController } = await import('../src/modules/activity/activity.controller.js');

function makeLeanChain(value) {
  return {
    select() {
      return this;
    },
    sort() {
      return this;
    },
    skip() {
      return this;
    },
    limit() {
      return this;
    },
    lean: async () => value,
  };
}

test('createWithActivity logs error safely, preserves ACTIVITY_PENDING, and keeps event recoverable', async (t) => {
  const logged = [];
  t.mock.method(console, 'error', (...args) => logged.push(args));

  const stored = [];
  const fakeModel = {
    modelName: 'FakeCreateModel',
    create: async (entries) => {
      const doc = { _id: 'doc-1', ...structuredClone(entries[0]) };
      stored.push(doc);
      return [doc];
    },
    findById: (id) => makeLeanChain(stored.find((doc) => doc._id === id) ?? null),
    updateOne: async () => ({ matchedCount: 1, modifiedCount: 1 }),
  };

  t.mock.method(ActivityLog, 'updateOne', async () => {
    const error = new Error('temporary write failure');
    error.code = 50;
    throw error;
  });

  await assert.rejects(
    () =>
      createWithActivity({
        model: fakeModel,
        data: { name: 'Auth' },
        event: {
          eventId: 'evt-create-1',
          entityType: 'service',
          entityId: '0123456789abcdef01234567',
          action: 'service.created',
          summary: 'Created',
        },
      }),
    (error) =>
      error.status === 503 &&
      error.code === 'ACTIVITY_PENDING' &&
      error.details?.eventId === 'evt-create-1',
  );

  assert.equal(stored.length, 1);
  assert.equal(stored[0].pendingActivity.length, 1);
  assert.equal(stored[0].pendingActivity[0].eventId, 'evt-create-1');
  assert.equal(logged.length, 1);
  assert.equal(logged[0][1].eventId, 'evt-create-1');
  assert.equal(logged[0][1].errorCode, 50);
  assert.equal(logged[0][1].message, 'temporary write failure');
});

test('mutateWithActivity logs error safely, preserves ACTIVITY_PENDING, and keeps event recoverable', async (t) => {
  const logged = [];
  t.mock.method(console, 'error', (...args) => logged.push(args));

  const doc = { _id: 'doc-2', status: 'healthy', pendingActivity: [] };
  const fakeModel = {
    modelName: 'FakeMutateModel',
    findOneAndUpdate: async (_filter, update) => {
      Object.assign(doc, update.$set);
      doc.pendingActivity.push(update.$push.pendingActivity);
      return doc;
    },
    findById: () => makeLeanChain(doc),
    updateOne: async () => ({ matchedCount: 1, modifiedCount: 1 }),
  };

  t.mock.method(ActivityLog, 'updateOne', async () => {
    throw new Error('network timeout');
  });

  await assert.rejects(
    () =>
      mutateWithActivity({
        model: fakeModel,
        filter: { _id: 'doc-2' },
        update: { $set: { status: 'degraded' } },
        event: {
          eventId: 'evt-mutate-1',
          entityType: 'service',
          entityId: '0123456789abcdef01234567',
          action: 'service.health_status_changed',
          summary: 'Degraded',
        },
      }),
    (error) =>
      error.status === 503 &&
      error.code === 'ACTIVITY_PENDING' &&
      error.details?.eventId === 'evt-mutate-1',
  );

  assert.equal(doc.status, 'degraded');
  assert.equal(doc.pendingActivity.length, 1);
  assert.equal(logged.length, 1);
  assert.equal(logged[0][1].eventId, 'evt-mutate-1');
  assert.equal(logged[0][1].message, 'network timeout');
});

test('drainPendingActivity logs failures and continues draining other pending documents', async (t) => {
  const logged = [];
  t.mock.method(console, 'error', (...args) => logged.push(args));

  const docs = [
    { _id: 'bad-doc', pendingActivity: [{ eventId: 'evt-bad' }] },
    { _id: 'good-doc', pendingActivity: [{ eventId: 'evt-good' }] },
  ];
  const persisted = [];

  t.mock.method(Service, 'find', () =>
    makeLeanChain(docs.filter((doc) => doc.pendingActivity.length > 0).map((doc) => ({ _id: doc._id }))),
  );
  t.mock.method(Service, 'findById', (id) =>
    makeLeanChain(docs.find((doc) => doc._id === id) ?? null),
  );
  t.mock.method(Service, 'updateOne', async (filter, update) => {
    const doc = docs.find((entry) => entry._id === filter._id);
    doc.pendingActivity = doc.pendingActivity.filter(
      (event) => event.eventId !== update.$pull.pendingActivity.eventId,
    );
    return { matchedCount: 1, modifiedCount: 1 };
  });
  t.mock.method(ActivityLog, 'updateOne', async (filter, update) => {
    if (filter.eventId === 'evt-bad') {
      throw new Error('poison event failure');
    }
    persisted.push(update.$setOnInsert);
    return { acknowledged: true };
  });

  const summary = await drainPendingActivity();
  assert.deepEqual(summary, { drained: 1, failed: 1 });
  assert.equal(docs[0].pendingActivity.length, 1);
  assert.equal(docs[1].pendingActivity.length, 0);
  assert.deepEqual(persisted.map((event) => event.eventId), ['evt-good']);
  assert.equal(logged.length, 1);
  assert.equal(logged[0][1].documentId, 'bad-doc');
  assert.equal(logged[0][1].message, 'poison event failure');
});

test('listActivityController returns activity logs even when draining a pending event fails', async (t) => {
  const logged = [];
  t.mock.method(console, 'error', (...args) => logged.push(args));

  t.mock.method(Service, 'find', () => {
    throw new Error('pending scan unavailable');
  });
  t.mock.method(ActivityLog, 'find', () =>
    makeLeanChain([{ eventId: 'evt-existing', action: 'service.created' }]),
  );
  t.mock.method(ActivityLog, 'countDocuments', async () => 1);

  let payload;
  await listActivityController(
    { query: { page: '1', limit: '20' } },
    { json: (body) => { payload = body; return body; } },
  );

  assert.deepEqual(payload, {
    data: {
      items: [{ eventId: 'evt-existing', action: 'service.created' }],
      page: 1,
      limit: 20,
      total: 1,
    },
  });
  assert.equal(logged.length, 1);
  assert.equal(logged[0][1].message, 'pending scan unavailable');
});
