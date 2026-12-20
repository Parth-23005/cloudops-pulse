import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';

process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/cloudops-pulse-test';
process.env.SIMULATION_STAGE_DELAY_MS = '10000';

const { Service } = await import('../src/modules/services/service.model.js');
const { Deployment } = await import('../src/modules/deployments/deployment.model.js');
const { ActivityLog } = await import('../src/modules/activity/activity.model.js');
const {
  createDeployment,
  stopActiveSimulations,
} = await import('../src/modules/deployments/deployment.service.js');

test('stopActiveSimulations aborts a sleeping 10s simulation promptly without logging errors or altering reservation', async (t) => {
  const logged = [];
  t.mock.method(console, 'error', (...args) => logged.push(args));

  const service = {
    _id: new mongoose.Types.ObjectId(),
    currentVersion: 'v1',
    previousVersion: null,
    activeDeploymentId: null,
    deletedAt: null,
  };
  let createdDeployment = null;
  let stageReached = false;
  let markStageStarted;
  const buildingStarted = new Promise((resolve) => { markStageStarted = resolve; });

  t.mock.method(Service, 'findOneAndUpdate', async (_filter, update) => {
    service.activeDeploymentId = update.$set.activeDeploymentId;
    return { ...service };
  });
  t.mock.method(Deployment, 'create', async (entries) => {
    createdDeployment = { ...entries[0], pendingActivity: [] };
    return [{ ...createdDeployment }];
  });
  t.mock.method(Deployment, 'findById', () => ({
    select() { return this; },
    lean: async () => (createdDeployment ? { ...createdDeployment } : null),
  }));
  t.mock.method(Deployment, 'updateOne', async (_filter, update) => {
    if (update.$set?.status === 'building') {
      createdDeployment.status = 'building';
      stageReached = true;
      markStageStarted();
    }
    return { matchedCount: 1, modifiedCount: 1 };
  });
  t.mock.method(ActivityLog, 'updateOne', async () => ({ acknowledged: true }));

  const dep = await createDeployment({
    serviceId: String(service._id),
    version: 'v2',
    requestedOutcome: 'success',
  });
  await buildingStarted;
  assert.equal(stageReached, true);

  const startedAt = Date.now();
  await stopActiveSimulations();
  const elapsedMs = Date.now() - startedAt;

  // Idempotent second call
  await stopActiveSimulations();

  assert.ok(elapsedMs < 1000, `expected prompt abort (<1000ms), got ${elapsedMs}ms`);
  assert.equal(logged.length, 0, 'intentional abort must not emit error logs');
  assert.equal(createdDeployment.status, 'building', 'aborted simulation must not mark terminal');
  assert.equal(
    String(service.activeDeploymentId),
    String(dep._id),
    'aborted simulation must keep reservation intact for startup recovery',
  );
});
