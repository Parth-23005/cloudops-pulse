import assert from 'node:assert/strict';
import test from 'node:test';

const mongoUri = process.env.MONGODB_TEST_URI;
const databaseName = mongoUri
  ? new URL(mongoUri).pathname.replace(/^\/+/, '').split('/')[0] ?? ''
  : '';

test(
  'incident lifecycle persists the corresponding activity events',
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

    const { Service } = await import('../src/modules/services/service.model.js');
    const { Incident } = await import('../src/modules/incidents/incident.model.js');
    const { ActivityLog } = await import('../src/modules/activity/activity.model.js');
    const { deleteService } = await import('../src/modules/services/service.service.js');
    const {
      acknowledgeIncident,
      createIncident,
      listIncidents,
      resolveIncident,
      updateIncident,
    } = await import('../src/modules/incidents/incident.service.js');

    const incidentIds = [];
    const serviceIds = [];
    t.after(async () => {
      await ActivityLog.deleteMany({
        $or: [
          { entityId: { $in: [...incidentIds, ...serviceIds] } },
          { 'metadata.serviceId': { $in: serviceIds.map(String) } },
        ],
      });
      await Incident.deleteMany({ _id: { $in: incidentIds } });
      await Service.deleteMany({ _id: { $in: serviceIds } });
      await disconnectDatabase();
    });

    const suffix = new mongoose.Types.ObjectId().toString();
    const linkedService = await Service.create({
      name: `Incident Service ${suffix}`,
      slug: `incident-service-${suffix}`,
      environment: 'production',
    });
    const linkedServiceUpdatedAt = linkedService.updatedAt.getTime();
    serviceIds.push(linkedService._id);

    const deletedService = await Service.create({
      name: `Deleted Incident Service ${suffix}`,
      slug: `deleted-incident-service-${suffix}`,
      environment: 'staging',
      deletedAt: new Date(),
    });
    serviceIds.push(deletedService._id);

    await assert.rejects(
      createIncident({
        title: 'Bad ref',
        description: 'Missing service',
        severity: 'low',
        serviceId: String(new mongoose.Types.ObjectId()),
      }),
      (error) => error.status === 404 && error.code === 'SERVICE_NOT_FOUND',
    );
    await assert.rejects(
      createIncident({
        title: 'Deleted ref',
        description: 'Soft-deleted service',
        severity: 'low',
        serviceId: String(deletedService._id),
      }),
      (error) => error.status === 404 && error.code === 'SERVICE_NOT_FOUND',
    );

    const created = await createIncident({
      title: 'Elevated API errors',
      description: 'Error rates increased after a simulated deployment.',
      severity: 'high',
      startedAt: '2026-12-20T01:00:00Z',
    });
    const incidentId = created._id;
    incidentIds.push(incidentId);
    assert.equal(created.status, 'open');
    assert.equal(created.serviceId, null);

    // Reject direct open -> resolved transition
    await assert.rejects(
      resolveIncident(String(incidentId), 'Should not skip acknowledge'),
      (error) => error.status === 409 && error.code === 'INVALID_INCIDENT_TRANSITION',
    );

    const edited = await updateIncident(String(incidentId), {
      severity: 'critical',
      title: 'Critical API errors',
      serviceId: String(linkedService._id),
    });
    assert.equal(edited.severity, 'critical');
    assert.equal(String(edited.serviceId), String(linkedService._id));

    const reloadedLinkedService = await Service.findById(linkedService._id).lean();
    assert.equal(
      reloadedLinkedService.updatedAt.getTime(),
      linkedServiceUpdatedAt,
      'linking an incident must not bump Service.updatedAt',
    );

    // Referenced incident must block deleting the service
    await assert.rejects(
      deleteService(String(linkedService._id)),
      (error) => error.status === 409 && error.code === 'SERVICE_IN_USE',
    );

    const acknowledged = await acknowledgeIncident(String(incidentId));
    assert.equal(acknowledged.status, 'acknowledged');
    assert.ok(acknowledged.acknowledgedAt);

    await assert.rejects(
      acknowledgeIncident(String(incidentId)),
      (error) => error.status === 409 && error.code === 'INVALID_INCIDENT_TRANSITION',
    );

    const resolved = await resolveIncident(String(incidentId), 'Reverted the simulated release.');
    assert.equal(resolved.status, 'resolved');
    assert.equal(resolved.resolution, 'Reverted the simulated release.');
    assert.ok(resolved.resolvedAt);

    await assert.rejects(
      acknowledgeIncident(String(incidentId)),
      (error) => error.status === 409 && error.code === 'INVALID_INCIDENT_TRANSITION',
    );
    await assert.rejects(
      resolveIncident(String(incidentId), 'Cannot resolve twice'),
      (error) => error.status === 409 && error.code === 'INVALID_INCIDENT_TRANSITION',
    );
    await assert.rejects(
      updateIncident(String(incidentId), { title: 'Cannot edit after resolution' }),
      (error) => error.status === 409 && error.code === 'INCIDENT_RESOLVED',
    );

    const unassigned = await createIncident({
      title: 'Network blip',
      description: 'Unassigned incident for filter test.',
      severity: 'low',
      serviceId: null,
      startedAt: '2026-12-19T12:00:00Z',
    });
    incidentIds.push(unassigned._id);

    const listing = await listIncidents({
      status: 'resolved',
      severity: 'critical',
      serviceId: String(linkedService._id),
      from: new Date('2026-12-20T00:00:00Z'),
      to: new Date('2026-12-20T23:59:59Z'),
      page: 1,
      limit: 20,
    });
    assert.ok(listing.items.some((incident) => String(incident._id) === String(incidentId)));
    assert.ok(!listing.items.some((incident) => String(incident._id) === String(unassigned._id)));

    const unassignedList = await listIncidents({ serviceId: '', page: 1, limit: 20 });
    assert.ok(unassignedList.items.some((incident) => String(incident._id) === String(unassigned._id)));
    assert.ok(!unassignedList.items.some((incident) => String(incident._id) === String(incidentId)));

    const events = await ActivityLog.find({ entityId: incidentId })
      .sort({ occurredAt: 1, _id: 1 })
      .lean();
    assert.deepEqual(
      events.map((event) => event.action),
      ['incident.created', 'incident.updated', 'incident.acknowledged', 'incident.resolved'],
    );
    assert.equal(events[0].metadata.severity, 'high');
    assert.equal(events[0].metadata.serviceId, null);
    assert.equal(events[1].metadata.previousSeverity, 'high');
    assert.equal(events[1].metadata.severity, 'critical');
    assert.equal(events[1].metadata.serviceId, String(linkedService._id));
    assert.equal(events[2].metadata.previousStatus, 'open');
    assert.equal(events[2].metadata.status, 'acknowledged');
    assert.equal(events[3].metadata.previousStatus, 'acknowledged');
    assert.equal(events[3].metadata.status, 'resolved');

    // Concurrent race 1: createIncident(serviceId) vs deleteService(serviceId)
    const raceServiceCreate = await Service.create({
      name: `Race Create Service ${suffix}`,
      slug: `race-create-service-${suffix}`,
      environment: 'production',
    });
    serviceIds.push(raceServiceCreate._id);
    const raceCreateResults = await Promise.allSettled([
      createIncident({
        title: 'Concurrent create race',
        description: 'Must serialize with deleteService',
        severity: 'high',
        serviceId: String(raceServiceCreate._id),
      }),
      deleteService(String(raceServiceCreate._id)),
    ]);
    const [raceCreateIncident, raceDeleteCreate] = raceCreateResults;
    if (raceCreateIncident.status === 'fulfilled') {
      incidentIds.push(raceCreateIncident.value._id);
      assert.equal(raceDeleteCreate.status, 'rejected');
      assert.equal(raceDeleteCreate.reason.status, 409);
      assert.equal(raceDeleteCreate.reason.code, 'SERVICE_IN_USE');
      const reloaded = await Service.findById(raceServiceCreate._id).select('+deletedAt').lean();
      assert.equal(reloaded.deletedAt, null);
    } else {
      assert.equal(raceDeleteCreate.status, 'fulfilled');
      assert.equal(raceCreateIncident.reason.status, 404);
      assert.equal(raceCreateIncident.reason.code, 'SERVICE_NOT_FOUND');
      const reloaded = await Service.findById(raceServiceCreate._id).select('+deletedAt').lean();
      assert.ok(reloaded.deletedAt instanceof Date);
      assert.equal(await Incident.exists({ serviceId: raceServiceCreate._id }), null);
    }

    // Concurrent race 2: updateIncident(incidentId, { serviceId }) vs deleteService(serviceId)
    const raceServiceUpdate = await Service.create({
      name: `Race Update Service ${suffix}`,
      slug: `race-update-service-${suffix}`,
      environment: 'staging',
    });
    serviceIds.push(raceServiceUpdate._id);
    const raceTargetIncident = await createIncident({
      title: 'Concurrent relink race',
      description: 'Starts unassigned',
      severity: 'medium',
      serviceId: null,
    });
    incidentIds.push(raceTargetIncident._id);
    const raceUpdateResults = await Promise.allSettled([
      updateIncident(String(raceTargetIncident._id), {
        serviceId: String(raceServiceUpdate._id),
      }),
      deleteService(String(raceServiceUpdate._id)),
    ]);
    const [raceUpdateIncident, raceDeleteUpdate] = raceUpdateResults;
    if (raceUpdateIncident.status === 'fulfilled') {
      assert.equal(raceDeleteUpdate.status, 'rejected');
      assert.equal(raceDeleteUpdate.reason.status, 409);
      assert.equal(raceDeleteUpdate.reason.code, 'SERVICE_IN_USE');
      const reloaded = await Service.findById(raceServiceUpdate._id).select('+deletedAt').lean();
      assert.equal(reloaded.deletedAt, null);
    } else {
      assert.equal(raceDeleteUpdate.status, 'fulfilled');
      assert.equal(raceUpdateIncident.reason.status, 404);
      assert.equal(raceUpdateIncident.reason.code, 'SERVICE_NOT_FOUND');
      const reloaded = await Service.findById(raceServiceUpdate._id).select('+deletedAt').lean();
      assert.ok(reloaded.deletedAt instanceof Date);
      assert.equal(await Incident.exists({ serviceId: raceServiceUpdate._id }), null);
    }
  },
);
