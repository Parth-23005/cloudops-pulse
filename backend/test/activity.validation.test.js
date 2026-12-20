import assert from 'node:assert/strict';
import test from 'node:test';
import { validateActivityQuery } from '../src/modules/activity/activity.validation.js';

const validId = '0123456789abcdef01234567';

test('activity query validator accepts valid filters and ISO 8601 dates', () => {
  assert.deepEqual(validateActivityQuery({}), []);
  assert.deepEqual(validateActivityQuery({
    entityType: 'service',
    entityId: validId,
    action: 'service.created',
    from: '2026-12-01',
    to: '2026-12-19T23:59:59.999Z',
    page: '1',
    limit: '25',
  }), []);
  assert.deepEqual(validateActivityQuery({
    from: '2026-12-19T10:00:00+05:30',
    to: '2026-12-19T05:00:00Z',
  }), []);
});

test('activity query validator rejects unsupported parameters, invalid types, and repeated params', () => {
  assert.ok(validateActivityQuery({ unknown: 'x' }).some((issue) => issue.field === 'unknown'));
  assert.ok(validateActivityQuery(null).some((issue) => issue.field === 'query'));
  assert.ok(validateActivityQuery({ entityType: '' }).some((issue) => issue.field === 'entityType'));
  assert.ok(validateActivityQuery({ entityType: ['service', 'incident'] }).some((issue) => issue.field === 'entityType'));
  assert.ok(validateActivityQuery({ entityId: '' }).some((issue) => issue.field === 'entityId'));
  assert.ok(validateActivityQuery({ entityId: [validId] }).some((issue) => issue.field === 'entityId'));
  assert.ok(validateActivityQuery({ entityId: 'not-an-object-id' }).some((issue) => issue.field === 'entityId'));
  assert.ok(validateActivityQuery({ action: '' }).some((issue) => issue.field === 'action'));
  assert.ok(validateActivityQuery({ action: '   ' }).some((issue) => issue.field === 'action'));
  assert.ok(validateActivityQuery({ action: ['a', 'b'] }).some((issue) => issue.field === 'action'));
  assert.ok(validateActivityQuery({ action: 'a'.repeat(101) }).some((issue) => issue.field === 'action'));
});

test('activity query validator enforces consistent pagination rules', () => {
  assert.ok(validateActivityQuery({ page: '0' }).some((issue) => issue.field === 'page'));
  assert.ok(validateActivityQuery({ page: '-1' }).some((issue) => issue.field === 'page'));
  assert.ok(validateActivityQuery({ page: '1.2' }).some((issue) => issue.field === 'page'));
  assert.ok(validateActivityQuery({ page: ['1'] }).some((issue) => issue.field === 'page'));
  assert.ok(validateActivityQuery({ page: ['1', '2'] }).some((issue) => issue.field === 'page'));
  assert.ok(validateActivityQuery({ page: 1 }).some((issue) => issue.field === 'page'));
  assert.ok(validateActivityQuery({ limit: '0' }).some((issue) => issue.field === 'limit'));
  assert.ok(validateActivityQuery({ limit: '101' }).some((issue) => issue.field === 'limit'));
  assert.ok(validateActivityQuery({ limit: ['20'] }).some((issue) => issue.field === 'limit'));
  assert.ok(validateActivityQuery({ limit: ['20', '50'] }).some((issue) => issue.field === 'limit'));
});

test('activity query validator rejects malformed, non-calendar, and inverted dates', () => {
  assert.ok(validateActivityQuery({ from: 'not-a-date' }).some((issue) => issue.field === 'from'));
  assert.ok(validateActivityQuery({ from: '1' }).some((issue) => issue.field === 'from'));
  assert.ok(validateActivityQuery({ from: '2026/12/19' }).some((issue) => issue.field === 'from'));
  assert.ok(validateActivityQuery({ from: '2026-02-31' }).some((issue) => issue.field === 'from'));
  assert.ok(validateActivityQuery({ to: '2026-12-19T25:00:00Z' }).some((issue) => issue.field === 'to'));
  assert.ok(validateActivityQuery({ from: ['2026-12-01'] }).some((issue) => issue.field === 'from'));
  assert.ok(validateActivityQuery({ to: ['2026-12-01', '2026-12-02'] }).some((issue) => issue.field === 'to'));
  assert.deepEqual(validateActivityQuery({
    from: '2026-12-20T00:00:00Z',
    to: '2026-12-19T00:00:00Z',
  }), [{ field: 'from', message: 'Must not be later than to' }]);
});
