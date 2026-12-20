import assert from 'node:assert/strict';
import test from 'node:test';
import {
  validateAcknowledgeIncident,
  validateCreateIncident,
  validateIncidentId,
  validateIncidentListQuery,
  validateResolveIncident,
  validateUpdateIncident,
} from '../src/modules/incidents/incident.validation.js';

const validId = '0123456789abcdef01234567';

test('incident creation validates required fields, severity, optional service and start time', () => {
  assert.deepEqual(validateCreateIncident({
    title: 'API errors',
    description: 'Elevated error rate',
    severity: 'high',
    serviceId: null,
    startedAt: '2026-12-20T01:00:00Z',
  }), []);
  assert.ok(validateCreateIncident(null).some((issue) => issue.field === 'body'));
  assert.ok(validateCreateIncident([]).some((issue) => issue.field === 'body'));
  assert.ok(validateCreateIncident({
    title: '',
    description: 'Failure',
    severity: 'blocker',
    status: 'resolved',
  }).some((issue) => issue.field === 'status'));
  assert.ok(validateCreateIncident({
    title: '   ',
    description: '   ',
    severity: 'high',
  }).filter((issue) => issue.field === 'title' || issue.field === 'description').length === 2);
  assert.ok(validateCreateIncident({
    title: 'a'.repeat(161),
    description: 'b'.repeat(3001),
    severity: 'low',
  }).filter((issue) => issue.field === 'title' || issue.field === 'description').length === 2);
  assert.ok(validateCreateIncident({
    title: 'API errors',
    description: 'Failure',
    severity: 'critical',
    serviceId: 'invalid',
  }).some((issue) => issue.field === 'serviceId'));
  assert.ok(validateCreateIncident({
    title: 'API errors',
    description: 'Failure',
    severity: 'critical',
    serviceId: '',
  }).some((issue) => issue.field === 'serviceId'));
  assert.ok(validateCreateIncident({
    title: 'API errors',
    description: 'Failure',
    severity: 'critical',
    startedAt: '2026-02-31',
  }).some((issue) => issue.field === 'startedAt'));
});

test('incident updates, acknowledge, and resolution enforce strict payloads and bounds', () => {
  assert.deepEqual(validateUpdateIncident({ title: 'Corrected summary' }), []);
  assert.deepEqual(validateUpdateIncident({ serviceId: null }), []);
  assert.ok(validateUpdateIncident(null).some((issue) => issue.field === 'body'));
  assert.ok(validateUpdateIncident([]).some((issue) => issue.field === 'body'));
  assert.ok(validateUpdateIncident({}).some((issue) => issue.field === 'body'));
  assert.ok(validateUpdateIncident({ status: 'resolved' }).some(
    (issue) => issue.field === 'status',
  ));
  assert.ok(validateUpdateIncident({ serviceId: '' }).some(
    (issue) => issue.field === 'serviceId',
  ));
  assert.ok(validateUpdateIncident({ title: '   ' }).some((issue) => issue.field === 'title'));
  assert.ok(validateUpdateIncident({ description: '   ' }).some((issue) => issue.field === 'description'));
  assert.ok(validateUpdateIncident({ title: 'x'.repeat(161) }).some((issue) => issue.field === 'title'));
  assert.ok(validateUpdateIncident({ description: 'x'.repeat(3001) }).some((issue) => issue.field === 'description'));

  assert.deepEqual(validateAcknowledgeIncident(undefined), []);
  assert.deepEqual(validateAcknowledgeIncident({}), []);
  assert.ok(validateAcknowledgeIncident(null).some((issue) => issue.field === 'body'));
  assert.ok(validateAcknowledgeIncident([]).some((issue) => issue.field === 'body'));
  assert.ok(validateAcknowledgeIncident({ status: 'acknowledged' }).some(
    (issue) => issue.field === 'status',
  ));

  assert.ok(validateResolveIncident(null).some((issue) => issue.field === 'body'));
  assert.ok(validateResolveIncident([]).some((issue) => issue.field === 'body'));
  assert.ok(validateResolveIncident({ resolution: '   ' }).some(
    (issue) => issue.field === 'resolution',
  ));
  assert.ok(validateResolveIncident({ resolution: 'r'.repeat(3001) }).some(
    (issue) => issue.field === 'resolution',
  ));
  assert.ok(validateResolveIncident({ resolution: 'Fixed', status: 'resolved' }).some(
    (issue) => issue.field === 'status',
  ));
  assert.deepEqual(validateResolveIncident({ resolution: 'Restarted service' }), []);
});

test('incident list query validates filters, unassigned serviceId, repeated params, dates, pagination and IDs', () => {
  assert.deepEqual(validateIncidentListQuery({
    status: 'open',
    severity: 'critical',
    serviceId: validId,
    from: '2026-12-01',
    to: '2026-12-20T23:59:59Z',
    page: '1',
    limit: '50',
  }), []);

  // Intentional: empty string serviceId filters unassigned incidents (serviceId: null)
  assert.deepEqual(validateIncidentListQuery({ serviceId: '' }), []);

  assert.ok(validateIncidentListQuery(null).some((issue) => issue.field === 'query'));
  assert.ok(validateIncidentListQuery([]).some((issue) => issue.field === 'query'));
  assert.ok(validateIncidentListQuery({ status: ['open', 'resolved'] }).some((issue) => issue.field === 'status'));
  assert.ok(validateIncidentListQuery({ severity: ['high', 'low'] }).some((issue) => issue.field === 'severity'));
  assert.ok(validateIncidentListQuery({ serviceId: [validId] }).some((issue) => issue.field === 'serviceId'));
  assert.ok(validateIncidentListQuery({ from: ['2026-12-01'] }).some((issue) => issue.field === 'from'));
  assert.ok(validateIncidentListQuery({ to: ['2026-12-01', '2026-12-02'] }).some((issue) => issue.field === 'to'));
  assert.ok(validateIncidentListQuery({ page: ['1', '2'] }).some((issue) => issue.field === 'page'));
  assert.ok(validateIncidentListQuery({ limit: ['10'] }).some((issue) => issue.field === 'limit'));
  assert.ok(validateIncidentListQuery({ from: '2026-12-20', to: '2026-12-01' }).some(
    (issue) => issue.field === 'from',
  ));
  assert.ok(validateIncidentListQuery({ status: 'unknown' }).some(
    (issue) => issue.field === 'status',
  ));

  assert.deepEqual(validateIncidentId({ incidentId: validId }), []);
  assert.ok(validateIncidentId({ incidentId: 'bad-id' }).some((issue) => issue.field === 'incidentId'));
  assert.ok(validateIncidentId(null).some((issue) => issue.field === 'incidentId'));
  assert.ok(validateIncidentId([]).some((issue) => issue.field === 'incidentId'));
});
