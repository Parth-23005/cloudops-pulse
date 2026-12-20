import assert from 'node:assert/strict';
import test from 'node:test';
import {
  validateCreateService,
  validateServiceId,
  validateServiceListQuery,
  validateUpdateService,
} from '../src/modules/services/service.validation.js';

test('service creation requires valid name and environment and rejects health overrides', () => {
  assert.deepEqual(validateCreateService({
    name: 'Payments',
    environment: 'production',
    status: 'down',
  }), [{ field: 'status', message: 'Field is not allowed' }]);

  assert.deepEqual(validateCreateService({
    name: 'Payments',
    environment: 'production',
    repositoryUrl: 'javascript:alert(1)',
  }), [{ field: 'repositoryUrl', message: 'Must be a valid HTTP or HTTPS URL' }]);

  assert.deepEqual(validateCreateService({
    name: 'Payments',
    environment: 'production',
    repositoryUrl: 'https://example.com/repo',
  }), []);
});

test('service creation allows empty and whitespace-only descriptions consistently', () => {
  assert.deepEqual(validateCreateService({
    name: 'Payments',
    environment: 'production',
    description: '',
  }), []);

  assert.deepEqual(validateCreateService({
    name: 'Payments',
    environment: 'production',
    description: '   \t\n  ',
  }), []);

  assert.deepEqual(validateCreateService({
    name: 'Payments',
    environment: 'production',
    description: 'a'.repeat(1001),
  }), [{ field: 'description', message: 'Must be a string of at most 1000 characters' }]);

  assert.deepEqual(validateCreateService({
    name: 'Payments',
    environment: 'production',
    description: null,
  }), [{ field: 'description', message: 'Must be a string of at most 1000 characters' }]);

  assert.deepEqual(validateCreateService({
    name: 'Payments',
    environment: 'production',
    repositoryUrl: '   ',
  }), []);
});

test('service updates permit only explicit valid manual health status and safe fields', () => {
  assert.deepEqual(validateUpdateService({ status: 'degraded' }), []);
  assert.deepEqual(validateUpdateService({ status: 'unknown' }), [
    { field: 'status', message: 'Must be healthy, degraded, or down' },
  ]);
  assert.deepEqual(validateUpdateService({ currentVersion: 'v2' }), [
    { field: 'currentVersion', message: 'Field is not allowed' },
  ]);
  assert.ok(validateUpdateService({ name: null }).some((issue) => issue.field === 'name'));
  assert.ok(validateUpdateService({ name: '   ' }).some((issue) => issue.field === 'name'));
});

test('service updates allow clearing description and repositoryUrl consistently', () => {
  assert.deepEqual(validateUpdateService({ description: '' }), []);
  assert.deepEqual(validateUpdateService({ description: '   ' }), []);
  assert.deepEqual(validateUpdateService({ repositoryUrl: '' }), []);
  assert.deepEqual(validateUpdateService({ repositoryUrl: '   ' }), []);
  assert.deepEqual(validateUpdateService({ repositoryUrl: null }), []);
  assert.ok(validateUpdateService({ description: null }).some((issue) => issue.field === 'description'));
  assert.ok(validateUpdateService({ description: 'x'.repeat(1001) }).some((issue) => issue.field === 'description'));
  assert.ok(validateUpdateService({ repositoryUrl: 123 }).some((issue) => issue.field === 'repositoryUrl'));
});

test('service list and id validators constrain filters, types, and identifiers', () => {
  assert.deepEqual(validateServiceListQuery({
    environment: 'staging',
    status: 'healthy',
    search: 'pay',
    page: '2',
    limit: '50',
  }), []);

  assert.ok(validateServiceListQuery({ limit: '101' }).some((issue) => issue.field === 'limit'));
  assert.ok(validateServiceListQuery({ page: '0' }).some((issue) => issue.field === 'page'));
  assert.ok(validateServiceListQuery({ page: '1.5' }).some((issue) => issue.field === 'page'));
  assert.ok(validateServiceListQuery({ page: ['1', '2'] }).some((issue) => issue.field === 'page'));
  assert.ok(validateServiceListQuery({ page: ['2'] }).some((issue) => issue.field === 'page'));
  assert.ok(validateServiceListQuery({ limit: ['10'] }).some((issue) => issue.field === 'limit'));
  assert.ok(validateServiceListQuery({ environment: '' }).some((issue) => issue.field === 'environment'));
  assert.ok(validateServiceListQuery({ environment: ['staging', 'production'] }).some((issue) => issue.field === 'environment'));
  assert.ok(validateServiceListQuery({ status: '' }).some((issue) => issue.field === 'status'));
  assert.ok(validateServiceListQuery({ status: ['healthy'] }).some((issue) => issue.field === 'status'));
  assert.ok(validateServiceListQuery({ search: ['a', 'b'] }).some((issue) => issue.field === 'search'));
  assert.ok(validateServiceListQuery({ search: 'a'.repeat(121) }).some((issue) => issue.field === 'search'));
  assert.ok(validateServiceListQuery({ page: 2 }).some((issue) => issue.field === 'page'));
  assert.ok(validateServiceListQuery(null).some((issue) => issue.field === 'query'));

  assert.deepEqual(validateServiceId({ serviceId: '0123456789abcdef01234567' }), []);
  assert.equal(validateServiceId({ serviceId: 'bad-id' }).length, 1);
});
