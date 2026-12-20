import assert from 'node:assert/strict';
import test from 'node:test';

const mongoUri = process.env.MONGODB_TEST_URI;
const databaseName = mongoUri
  ? new URL(mongoUri).pathname.replace(/^\/+/, '').split('/')[0] ?? ''
  : '';

test(
  'incidents and activity date-only UTC filters include full calendar day',
  { skip: !mongoUri },
  async (t) => {
    assert.match(
      databaseName,
      /test/i,
      'MONGODB_TEST_URI must point to a database with "test" in its name',
    );
    process.env.MONGODB_URI = mongoUri;
    const mongoose = (await import('mongoose')).default;
    const { connectDatabase, disconnectDatabase } = await import('../src/config/database.js');
    await connectDatabase();

    const { createApp } = await import('../src/app.js');
    const { Incident } = await import('../src/modules/incidents/incident.model.js');
    const { ActivityLog } = await import('../src/modules/activity/activity.model.js');

    const incidentId = new mongoose.Types.ObjectId();
    const nextDayIncidentId = new mongoose.Types.ObjectId();
    const eventId = `date-only-test-${incidentId}`;
    const nextDayEventId = `date-only-next-${incidentId}`;
    const server = createApp().listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });

    t.after(async () => {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      await Incident.deleteMany({ _id: { $in: [incidentId, nextDayIncidentId] } });
      await ActivityLog.deleteMany({ eventId: { $in: [eventId, nextDayEventId] } });
      await disconnectDatabase();
    });

    await Incident.create([
      {
        _id: incidentId,
        title: 'Same-day afternoon incident',
        description: 'Fixture',
        severity: 'medium',
        status: 'open',
        startedAt: new Date('2026-12-20T13:09:50.237Z'),
      },
      {
        _id: nextDayIncidentId,
        title: 'Next-day midnight incident',
        description: 'Fixture',
        severity: 'low',
        status: 'open',
        startedAt: new Date('2026-12-21T00:00:00.000Z'),
      },
    ]);
    await ActivityLog.create([
      {
        eventId,
        entityType: 'incident',
        entityId: incidentId,
        action: 'incident.resolved',
        summary: 'Same-day afternoon event',
        occurredAt: new Date('2026-12-20T13:10:36.350Z'),
      },
      {
        eventId: nextDayEventId,
        entityType: 'incident',
        entityId: nextDayIncidentId,
        action: 'incident.created',
        summary: 'Next-day midnight event',
        occurredAt: new Date('2026-12-21T00:00:00.000Z'),
      },
    ]);

    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}/api/v1`;

    const incRes = await fetch(`${baseUrl}/incidents?from=2026-12-20&to=2026-12-20&page=1&limit=20`);
    assert.equal(incRes.status, 200);
    const incData = (await incRes.json()).data;
    assert.ok(incData.items.some((item) => item._id === String(incidentId)));
    assert.ok(!incData.items.some((item) => item._id === String(nextDayIncidentId)));

    const incExactRes = await fetch(
      `${baseUrl}/incidents?from=2026-12-20T00:00:00.000Z&to=2026-12-20T12:00:00.000Z`,
    );
    assert.equal(incExactRes.status, 200);
    assert.ok(!(await incExactRes.json()).data.items.some((item) => item._id === String(incidentId)));

    const actRes = await fetch(
      `${baseUrl}/activity?entityId=${incidentId}&from=2026-12-20&to=2026-12-20&page=1&limit=20`,
    );
    assert.equal(actRes.status, 200);
    const actData = (await actRes.json()).data;
    assert.equal(actData.total, 1);
    assert.equal(actData.items[0].eventId, eventId);

    const actExactRes = await fetch(
      `${baseUrl}/activity?entityId=${incidentId}&from=2026-12-20T00:00:00.000Z&to=2026-12-20T12:00:00.000Z`,
    );
    assert.equal(actExactRes.status, 200);
    assert.equal((await actExactRes.json()).data.total, 0);

    const badRes = await fetch(`${baseUrl}/activity?from=2026-02-31&to=2026-12-20`);
    assert.equal(badRes.status, 400);
    assert.equal((await badRes.json()).error.code, 'VALIDATION_ERROR');
  },
);
