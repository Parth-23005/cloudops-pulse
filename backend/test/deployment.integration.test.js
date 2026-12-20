import assert from 'node:assert/strict';
import test from 'node:test';

const mongoUri = process.env.MONGODB_TEST_URI;
const parsedMongoUri = mongoUri ? new URL(mongoUri) : null;
const databaseName = parsedMongoUri?.pathname.replace(/^\/+/, '').split('/')[0] ?? '';

test(
  'deployment claims, outcomes, rollback versions, restart recovery, and activity history',
  { skip: !mongoUri },
  async (t) => {
    assert.match(
      databaseName,
      /test/i,
      'MONGODB_TEST_URI must point to a database with "test" in its name',
    );

    process.env.MONGODB_URI = mongoUri;
    process.env.SIMULATION_STAGE_DELAY_MS = '250';
    const mongoose = (await import('mongoose')).default;
    const { connectDatabase, disconnectDatabase } = await import('../src/config/database.js');
    await connectDatabase();

    const { Service } = await import('../src/modules/services/service.model.js');
    const { Deployment } = await import('../src/modules/deployments/deployment.model.js');
    const { ActivityLog } = await import('../src/modules/activity/activity.model.js');
    const {
      createDeployment,
      createRollback,
      getDeployment,
      recoverInterruptedDeployments,
      stopActiveSimulations,
    } = await import('../src/modules/deployments/deployment.service.js');

    const serviceIds = [];
    const deploymentIds = [];
    t.after(async () => {
      await stopActiveSimulations();
      await ActivityLog.deleteMany({
        $or: [
          { entityId: { $in: [...serviceIds, ...deploymentIds] } },
          { 'metadata.serviceId': { $in: serviceIds.map(String) } },
        ],
      });
      await Deployment.deleteMany({ serviceId: { $in: serviceIds } });
      await Service.deleteMany({ _id: { $in: serviceIds } });
      await disconnectDatabase();
    });

    async function createTestService(currentVersion, previousVersion = null) {
      const suffix = new mongoose.Types.ObjectId().toString();
      const service = await Service.create({
        name: `Test Service ${suffix}`,
        slug: `test-service-${suffix}`,
        environment: 'development',
        currentVersion,
        previousVersion,
      });
      serviceIds.push(service._id);
      return service;
    }

    async function waitForTerminal(deploymentId) {
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        const deployment = await getDeployment(String(deploymentId));
        if (deployment.status === 'succeeded' || deployment.status === 'failed') {
          return deployment;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.fail(`Deployment ${deploymentId} did not reach a terminal state`);
    }

    const service = await createTestService('v1');
    const concurrentRequests = await Promise.allSettled([
      createDeployment({
        serviceId: String(service._id),
        version: 'v2',
        requestedOutcome: 'success',
      }),
      createDeployment({
        serviceId: String(service._id),
        version: 'v3',
        requestedOutcome: 'success',
      }),
    ]);
    const fulfilled = concurrentRequests.filter((result) => result.status === 'fulfilled');
    const rejected = concurrentRequests.filter((result) => result.status === 'rejected');
    assert.equal(fulfilled.length, 1, 'only one concurrent request reserves a service');
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.status, 409);

    const successfulDeployment = fulfilled[0].value;
    const winningVersion = successfulDeployment.version;
    assert.ok(
      winningVersion === 'v2' || winningVersion === 'v3',
      `expected winning deployment version to be v2 or v3, got ${winningVersion}`,
    );
    assert.equal(rejected[0].reason.code, 'DEPLOYMENT_IN_PROGRESS');
    deploymentIds.push(successfulDeployment._id);
    assert.equal((await waitForTerminal(successfulDeployment._id)).status, 'succeeded');
    let updatedService = await Service.findById(service._id).lean();
    assert.equal(updatedService.currentVersion, winningVersion);
    assert.equal(updatedService.previousVersion, 'v1');

    const successfulRollback = await createRollback(
      String(successfulDeployment._id),
      'success',
    );
    deploymentIds.push(successfulRollback._id);
    assert.equal(successfulRollback.version, 'v1');
    assert.equal((await waitForTerminal(successfulRollback._id)).status, 'succeeded');
    updatedService = await Service.findById(service._id).lean();
    assert.equal(updatedService.currentVersion, 'v1');
    assert.equal(updatedService.previousVersion, winningVersion);

    const failedRollback = await createRollback(
      String(successfulDeployment._id),
      'failure',
    );
    deploymentIds.push(failedRollback._id);
    assert.equal((await waitForTerminal(failedRollback._id)).status, 'failed');
    updatedService = await Service.findById(service._id).lean();
    assert.equal(updatedService.currentVersion, 'v1');
    assert.equal(updatedService.previousVersion, winningVersion);

    const serviceForFailure = await createTestService('stable', 'older');
    const failedDeployment = await createDeployment({
      serviceId: String(serviceForFailure._id),
      version: 'bad-build',
      requestedOutcome: 'failure',
    });
    deploymentIds.push(failedDeployment._id);
    assert.equal((await waitForTerminal(failedDeployment._id)).status, 'failed');
    updatedService = await Service.findById(serviceForFailure._id).lean();
    assert.equal(updatedService.currentVersion, 'stable');
    assert.equal(updatedService.previousVersion, 'older');

    const interruptedService = await createTestService('unchanged');
    const interrupted = await createDeployment({
      serviceId: String(interruptedService._id),
      version: 'never-applied',
      requestedOutcome: 'success',
    });
    deploymentIds.push(interrupted._id);
    assert.equal(await recoverInterruptedDeployments() >= 1, true);
    const interruptedResult = await waitForTerminal(interrupted._id);
    assert.equal(interruptedResult.status, 'failed');
    assert.equal(interruptedResult.failureReason, 'Interrupted by API restart');
    updatedService = await Service.findById(interruptedService._id)
      .select('+activeDeploymentId')
      .lean();
    assert.equal(updatedService.currentVersion, 'unchanged');
    assert.equal(updatedService.activeDeploymentId, null);

    const activities = await ActivityLog.find({
      entityId: { $in: deploymentIds },
    }).lean();
    assert.ok(activities.some((event) => event.action === 'deployment.queued'));
    assert.ok(activities.some((event) => event.action === 'deployment.succeeded'));
    assert.ok(activities.some((event) => event.action === 'deployment.failed'));
    assert.ok(
      activities.every((event) => typeof event.metadata?.serviceId === 'string'),
      'activity metadata.serviceId must always be a string',
    );
    assert.equal(
      String(successfulRollback.rollbackOfDeploymentId),
      String(successfulDeployment._id),
    );
    assert.equal(
      String(failedRollback.rollbackOfDeploymentId),
      String(successfulDeployment._id),
    );
    const rollbackQueued = activities.find(
      (event) =>
        event.action === 'deployment.queued' &&
        String(event.entityId) === String(successfulRollback._id),
    );
    assert.equal(
      rollbackQueued?.metadata?.rollbackOfDeploymentId,
      String(successfulDeployment._id),
    );
  },
);
