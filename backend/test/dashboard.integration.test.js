import assert from 'node:assert/strict';
import test from 'node:test';

const mongoUri = process.env.MONGODB_TEST_URI;
const databaseName = mongoUri
  ? new URL(mongoUri).pathname.replace(/^\/+/, '').split('/')[0] ?? ''
  : '';

test(
  'dashboard summarizes service health, active incidents, deployment outcomes and recent activity',
  { skip: !mongoUri },
  async (t) => {
    assert.match(
      databaseName,
      /test/i,
      'MONGODB_TEST_URI must point to a database with "test" in its name',
    );
    process.env.MONGODB_URI = mongoUri;
    const { connectDatabase, disconnectDatabase } = await import('../src/config/database.js');
    await connectDatabase();

    const mongoose = (await import('mongoose')).default;
    const { Service } = await import('../src/modules/services/service.model.js');
    const { Deployment } = await import('../src/modules/deployments/deployment.model.js');
    const { Incident } = await import('../src/modules/incidents/incident.model.js');
    const { ActivityLog } = await import('../src/modules/activity/activity.model.js');
    const { getDashboardSummary } = await import('../src/modules/dashboard/dashboard.service.js');

    const now = new Date();
    const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000 - 1);
    const since = new Date(dayStart.getTime());
    const until = new Date(dayEnd.getTime());
    const baseline = await getDashboardSummary({ from: since, to: until });

    const serviceIds = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
    const suffix = serviceIds[0].toString();
    const deploymentIds = [
      new mongoose.Types.ObjectId(), // succeeded standard (in range)
      new mongoose.Types.ObjectId(), // failed standard (in range)
      new mongoose.Types.ObjectId(), // succeeded rollback (in range)
      new mongoose.Types.ObjectId(), // queued (excluded)
      new mongoose.Types.ObjectId(), // building (excluded)
      new mongoose.Types.ObjectId(), // succeeded out of range (before since)
      new mongoose.Types.ObjectId(), // failed out of range (after until)
    ];
    const incidentIds = [
      new mongoose.Types.ObjectId(),
      new mongoose.Types.ObjectId(),
      new mongoose.Types.ObjectId(),
    ];
    const eventIds = Array.from({ length: 12 }, (_, idx) => `dashboard-test-${suffix}-${idx}`);

    t.after(async () => {
      await Promise.all([
        Service.deleteMany({ _id: { $in: serviceIds } }),
        Deployment.deleteMany({ _id: { $in: deploymentIds } }),
        Incident.deleteMany({ _id: { $in: incidentIds } }),
        ActivityLog.deleteMany({ eventId: { $in: eventIds } }),
      ]);
      await disconnectDatabase();
    });

    await Service.create([
      {
        _id: serviceIds[0],
        name: `Dashboard fixture ${suffix}`,
        slug: `dashboard-fixture-${suffix}`,
        environment: 'development',
        status: 'degraded',
      },
      {
        _id: serviceIds[1],
        name: `Dashboard deleted fixture ${suffix}`,
        slug: `dashboard-deleted-fixture-${suffix}`,
        environment: 'development',
        status: 'down',
        deletedAt: now,
      },
    ]);
    await Deployment.create([
      {
        _id: deploymentIds[0],
        serviceId: serviceIds[0],
        version: 'v2',
        status: 'succeeded',
        requestedOutcome: 'success',
        finishedAt: new Date(dayStart.getTime() + 1000),
      },
      {
        _id: deploymentIds[1],
        serviceId: serviceIds[0],
        version: 'v3',
        status: 'failed',
        requestedOutcome: 'failure',
        finishedAt: dayEnd,
      },
      {
        _id: deploymentIds[2],
        serviceId: serviceIds[0],
        version: 'v1',
        type: 'rollback',
        rollbackOfDeploymentId: deploymentIds[0],
        status: 'succeeded',
        requestedOutcome: 'success',
        finishedAt: new Date(dayStart.getTime() + 2000),
      },
      {
        _id: deploymentIds[3],
        serviceId: serviceIds[0],
        version: 'v4',
        status: 'queued',
        requestedOutcome: 'success',
        finishedAt: null,
      },
      {
        _id: deploymentIds[4],
        serviceId: serviceIds[0],
        version: 'v5',
        status: 'building',
        requestedOutcome: 'success',
        finishedAt: null,
      },
      {
        _id: deploymentIds[5],
        serviceId: serviceIds[0],
        version: 'v0',
        status: 'succeeded',
        requestedOutcome: 'success',
        finishedAt: new Date(dayStart.getTime() - 1000),
      },
      {
        _id: deploymentIds[6],
        serviceId: serviceIds[0],
        version: 'v6',
        status: 'failed',
        requestedOutcome: 'failure',
        finishedAt: new Date(dayEnd.getTime() + 1000),
      },
    ]);
    await Incident.create([
      {
        _id: incidentIds[0],
        title: 'Open critical',
        description: 'fixture',
        severity: 'critical',
        status: 'open',
      },
      {
        _id: incidentIds[1],
        title: 'Acknowledged critical',
        description: 'fixture',
        severity: 'critical',
        status: 'acknowledged',
      },
      {
        _id: incidentIds[2],
        title: 'Resolved low',
        description: 'fixture',
        severity: 'low',
        status: 'resolved',
      },
    ]);
    const latestTs = new Date(now.getTime() + 60_000);
    await ActivityLog.create(eventIds.map((eventId, index) => ({
      eventId,
      entityType: 'deployment',
      entityId: deploymentIds[0],
      action: index % 2 === 0 ? 'deployment.succeeded' : 'deployment.failed',
      summary: `dashboard fixture event ${index}`,
      occurredAt: index >= 10 ? latestTs : new Date(latestTs.getTime() - (12 - index) * 1000),
    })));

    const dateOnlyDay = dayStart.toISOString().slice(0, 10);
    const summary = await getDashboardSummary({ from: dateOnlyDay, to: dateOnlyDay });
    assert.equal(summary.range.from.toISOString(), dayStart.toISOString());
    assert.equal(summary.range.to.toISOString(), dayEnd.toISOString());

    // Soft-deleted `down` service excluded
    assert.equal(summary.services.byStatus.degraded, baseline.services.byStatus.degraded + 1);
    assert.equal(summary.services.byStatus.down, baseline.services.byStatus.down);
    assert.equal(summary.services.total, baseline.services.total + 1);

    // Resolved `low` incident excluded
    assert.equal(summary.incidents.activeTotal, baseline.incidents.activeTotal + 2);
    assert.equal(
      summary.incidents.activeBySeverity.critical,
      baseline.incidents.activeBySeverity.critical + 2,
    );
    assert.equal(
      summary.incidents.activeBySeverity.low,
      baseline.incidents.activeBySeverity.low,
    );

    // Only completed in-range deployments counted (standard + rollback once each)
    assert.equal(summary.deployments.total, baseline.deployments.total + 3);
    assert.equal(
      summary.deployments.byOutcome.succeeded,
      baseline.deployments.byOutcome.succeeded + 2,
    );
    assert.equal(
      summary.deployments.byOutcome.failed,
      baseline.deployments.byOutcome.failed + 1,
    );

    // Recent activity capped at 10 with deterministic { occurredAt: -1, _id: -1 } ordering
    assert.ok(summary.recentActivity.length <= 10);
    assert.equal(summary.recentActivity[0].eventId, eventIds[11]);
    assert.equal(summary.recentActivity[1].eventId, eventIds[10]);

    // Default 30 UTC calendar-day range
    const defaultSummary = await getDashboardSummary({}, { now });
    assert.equal(
      defaultSummary.range.to.toISOString(),
      dayEnd.toISOString(),
    );
    assert.equal(
      defaultSummary.range.from.toISOString(),
      new Date(dayStart.getTime() - 29 * 24 * 60 * 60 * 1000).toISOString(),
    );
  },
);
