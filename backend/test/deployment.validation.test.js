import assert from 'node:assert/strict';
import test from 'node:test';
import {
  validateCreateDeployment,
  validateDeploymentId,
  validateDeploymentListQuery,
  validateRollback,
} from '../src/modules/deployments/deployment.validation.js';

test('deployment creation accepts only a service, target version, and simulation outcome', () => {
  assert.deepEqual(validateCreateDeployment({
    serviceId: '0123456789abcdef01234567',
    version: 'v2',
    requestedOutcome: 'success',
  }), []);
  assert.ok(validateCreateDeployment({
    serviceId: 'bad',
    version: '  ',
    requestedOutcome: 'unknown',
    status: 'succeeded',
  }).length >= 4);
  assert.ok(
    validateCreateDeployment({
      serviceId: '0123456789abcdef01234567',
      version: `  ${'a'.repeat(99)}  `,
      requestedOutcome: 'success',
    }).some((issue) => issue.field === 'version'),
    'whitespace-padded version over 100 chars must be rejected',
  );
  assert.ok(validateCreateDeployment(null).some((issue) => issue.field === 'body'));
});

test('rollback requires explicit simulated outcome and a valid deployment identifier', () => {
  assert.deepEqual(validateRollback({ requestedOutcome: 'failure' }), []);
  assert.ok(validateRollback({ requestedOutcome: 'success', version: 'v1' }).some(
    (issue) => issue.field === 'version',
  ));
  assert.ok(validateRollback(null).some((issue) => issue.field === 'body'));
  assert.deepEqual(validateDeploymentId({
    deploymentId: '0123456789abcdef01234567',
  }), []);
  assert.equal(validateDeploymentId({ deploymentId: 'invalid' }).length, 1);
  assert.equal(validateDeploymentId(null).length, 1);
});

test('deployment list filters reject repeated, non-string, empty, and malformed params', () => {
  const validId = '0123456789abcdef01234567';
  assert.deepEqual(validateDeploymentListQuery({
    serviceId: validId,
    status: 'deploying',
    type: 'rollback',
    page: '1',
    limit: '50',
  }), []);

  assert.ok(validateDeploymentListQuery(null).some((issue) => issue.field === 'query'));
  assert.ok(validateDeploymentListQuery({ status: 'unknown' }).some((issue) => issue.field === 'status'));
  assert.ok(validateDeploymentListQuery({ status: '' }).some((issue) => issue.field === 'status'));
  assert.ok(validateDeploymentListQuery({ status: ['queued', 'failed'] }).some((issue) => issue.field === 'status'));
  assert.ok(validateDeploymentListQuery({ type: '' }).some((issue) => issue.field === 'type'));
  assert.ok(validateDeploymentListQuery({ type: ['standard'] }).some((issue) => issue.field === 'type'));
  assert.ok(validateDeploymentListQuery({ serviceId: '' }).some((issue) => issue.field === 'serviceId'));
  assert.ok(validateDeploymentListQuery({ serviceId: [validId] }).some((issue) => issue.field === 'serviceId'));
  assert.ok(validateDeploymentListQuery({ limit: '101' }).some((issue) => issue.field === 'limit'));
  assert.ok(validateDeploymentListQuery({ limit: ['10'] }).some((issue) => issue.field === 'limit'));
  assert.ok(validateDeploymentListQuery({ page: '0' }).some((issue) => issue.field === 'page'));
  assert.ok(validateDeploymentListQuery({ page: '1.5' }).some((issue) => issue.field === 'page'));
  assert.ok(validateDeploymentListQuery({ page: ['1', '2'] }).some((issue) => issue.field === 'page'));
  assert.ok(validateDeploymentListQuery({ page: 2 }).some((issue) => issue.field === 'page'));
});
