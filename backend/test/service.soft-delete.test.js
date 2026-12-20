import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';

process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/cloudops-pulse-test';

const { Service } = await import('../src/modules/services/service.model.js');
const { ActivityLog } = await import('../src/modules/activity/activity.model.js');
const {
  createService,
  deleteService,
  updateService,
} = await import('../src/modules/services/service.service.js');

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
  if (filter._id !== undefined && String(doc._id) !== String(filter._id)) return false;
  if ('deletedAt' in filter && filter.deletedAt === null && doc.deletedAt !== null) return false;
  if (filter.slug !== undefined && doc.slug !== filter.slug) return false;
  return true;
}

function makeQuery(result) {
  return {
    select() {
      return this;
    },
    lean: async () => (result ? cloneValue(result) : null),
  };
}

function createInMemoryServiceStore() {
  const docs = [];
  const activity = [];

  const slugIndex = Service.schema
    .indexes()
    .find(([fields]) => fields.slug === 1);
  const partialExpression = slugIndex?.[1]?.partialFilterExpression;
  const isUniquePartialSlug =
    Boolean(slugIndex?.[1]?.unique) &&
    partialExpression?.deletedAt?.$type === 'null';

  function assertUniqueSlug(candidate) {
    if (!isUniquePartialSlug) {
      const duplicate = docs.find((d) => String(d._id) !== String(candidate._id) && d.slug === candidate.slug);
      if (duplicate) {
        const error = new Error(`E11000 duplicate key error on slug: ${candidate.slug}`);
        error.code = 11000;
        throw error;
      }
      return;
    }

    if (candidate.deletedAt === null) {
      const duplicate = docs.find(
        (d) =>
          String(d._id) !== String(candidate._id) &&
          d.deletedAt === null &&
          d.slug === candidate.slug,
      );
      if (duplicate) {
        const error = new Error(`E11000 duplicate key error on active slug: ${candidate.slug}`);
        error.code = 11000;
        throw error;
      }
    }
  }

  return {
    docs,
    activity,
    installMocks(t) {
      t.mock.method(Service, 'create', async (entries) => {
        const created = entries.map((entry) => {
          const doc = {
            description: '',
            repositoryUrl: null,
            currentVersion: null,
            previousVersion: null,
            status: 'healthy',
            activeDeploymentId: null,
            pendingActivity: [],
            deletedAt: null,
            ...cloneValue(entry),
          };
          assertUniqueSlug(doc);
          docs.push(doc);
          return cloneValue(doc);
        });
        return created;
      });

      t.mock.method(Service, 'findOne', (filter) => {
        const doc = docs.find((d) => matchesFilter(d, filter));
        return makeQuery(doc);
      });

      t.mock.method(Service, 'findById', (id) => {
        const doc = docs.find((d) => String(d._id) === String(id));
        return makeQuery(doc);
      });

      t.mock.method(Service, 'findOneAndUpdate', async (filter, update) => {
        const doc = docs.find((d) => matchesFilter(d, filter));
        if (!doc) return null;
        const next = cloneValue(doc);
        if (update.$set) Object.assign(next, cloneValue(update.$set));
        if (update.$push?.pendingActivity) {
          next.pendingActivity = [
            ...(next.pendingActivity ?? []),
            cloneValue(update.$push.pendingActivity),
          ];
        }
        assertUniqueSlug(next);
        Object.assign(doc, next);
        return cloneValue(doc);
      });

      t.mock.method(Service, 'updateOne', async (filter, update) => {
        const doc = docs.find((d) => matchesFilter(d, filter));
        if (!doc) return { matchedCount: 0, modifiedCount: 0 };
        if (update.$pull?.pendingActivity?.eventId) {
          const eventId = update.$pull.pendingActivity.eventId;
          doc.pendingActivity = (doc.pendingActivity ?? []).filter(
            (event) => event.eventId !== eventId,
          );
        }
        return { matchedCount: 1, modifiedCount: 1 };
      });

      t.mock.method(ActivityLog, 'updateOne', async (filter, update) => {
        const exists = activity.some((item) => item.eventId === filter.eventId);
        if (!exists && update.$setOnInsert) {
          activity.push(cloneValue(update.$setOnInsert));
        }
        return { acknowledged: true };
      });
    },
  };
}

test('Service schema defines partial unique slug index for active documents', () => {
  const slugIndex = Service.schema
    .indexes()
    .find(([fields]) => fields.slug === 1);

  assert.ok(slugIndex, 'Expected slug index to be declared');
  assert.equal(slugIndex[1].unique, true);
  assert.deepEqual(slugIndex[1].partialFilterExpression, {
    deletedAt: { $type: 'null' },
  });
});

test('create -> duplicate rejected -> soft delete -> recreate with same slug succeeds', async (t) => {
  const store = createInMemoryServiceStore();
  store.installMocks(t);

  const first = await createService({
    name: 'Payments API',
    description: '   ',
    environment: 'production',
    repositoryUrl: '   ',
  });
  assert.equal(first.slug, 'payments-api');
  assert.equal(first.description, '');
  assert.equal(first.repositoryUrl, null);

  await assert.rejects(
    () =>
      createService({
        name: 'Payments API',
        environment: 'staging',
      }),
    (error) => error?.code === 11000,
  );

  const updated = await updateService(first._id, {
    description: '  \t  ',
    repositoryUrl: '',
  });
  assert.equal(updated.description, '');
  assert.equal(updated.repositoryUrl, null);

  const deleted = await deleteService(first._id);
  assert.equal(deleted.id, String(first._id));
  assert.ok(deleted.deletedAt instanceof Date);

  const recreated = await createService({
    name: 'Payments API',
    description: '',
    environment: 'production',
  });
  assert.equal(recreated.slug, 'payments-api');
  assert.equal(recreated.description, '');
  assert.notEqual(String(recreated._id), String(first._id));

  assert.equal(store.docs.length, 2);
  assert.equal(store.docs.filter((doc) => doc.deletedAt === null).length, 1);
  assert.deepEqual(
    store.activity.map((event) => event.action),
    ['service.created', 'service.updated', 'service.deleted', 'service.created'],
  );
});
