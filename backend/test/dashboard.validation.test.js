import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeDashboardRange,
  validateDashboardQuery,
} from '../src/modules/dashboard/dashboard.validation.js';

const fixedNow = new Date('2026-12-20T14:30:00.000Z');

test('dashboard accepts empty query, ordered ranges, and date-only UTC calendar bounds', () => {
  assert.deepEqual(validateDashboardQuery({}), []);
  assert.deepEqual(validateDashboardQuery({
    from: '2026-12-01',
    to: '2026-12-20T23:59:59Z',
  }), []);
  assert.deepEqual(validateDashboardQuery({ to: '2026-12-20' }), []);

  // Exact 90 calendar days (Jan 1..Mar 31, 2026 non-leap year)
  assert.deepEqual(validateDashboardQuery({
    from: '2026-01-01',
    to: '2026-03-31',
  }), []);

  // Exact 90 * 24h timestamp span
  assert.deepEqual(validateDashboardQuery({
    from: '2026-01-01T00:00:00.000Z',
    to: '2026-04-01T00:00:00.000Z',
  }), []);

  const dateOnly = normalizeDashboardRange({ from: '2026-12-01', to: '2026-12-20' }, fixedNow);
  assert.deepEqual(dateOnly.issues, []);
  assert.equal(dateOnly.range.from.toISOString(), '2026-12-01T00:00:00.000Z');
  assert.equal(dateOnly.range.to.toISOString(), '2026-12-20T23:59:59.999Z');

  const fullIso = normalizeDashboardRange({
    from: '2026-12-01T08:15:30.250Z',
    to: '2026-12-20T12:45:00.500Z',
  }, fixedNow);
  assert.deepEqual(fullIso.issues, []);
  assert.equal(fullIso.range.from.toISOString(), '2026-12-01T08:15:30.250Z');
  assert.equal(fullIso.range.to.toISOString(), '2026-12-20T12:45:00.500Z');

  // Default 30 UTC calendar days ending on current UTC calendar day
  const defaulted = normalizeDashboardRange({}, fixedNow);
  assert.deepEqual(defaulted.issues, []);
  assert.equal(defaulted.range.from.toISOString(), '2026-11-21T00:00:00.000Z');
  assert.equal(defaulted.range.to.toISOString(), '2026-12-20T23:59:59.999Z');

  // Only `to` supplied defaults to 30 UTC calendar days ending on `to`'s UTC day
  const toOnly = normalizeDashboardRange({ to: '2026-06-15' }, fixedNow);
  assert.deepEqual(toOnly.issues, []);
  assert.equal(toOnly.range.from.toISOString(), '2026-05-17T00:00:00.000Z');
  assert.equal(toOnly.range.to.toISOString(), '2026-06-15T23:59:59.999Z');
});

test('dashboard rejects invalid, repeated, empty, non-calendar, reversed, excessive and unknown params', () => {
  assert.ok(validateDashboardQuery(null).some((issue) => issue.field === 'query'));
  assert.ok(validateDashboardQuery([]).some((issue) => issue.field === 'query'));
  assert.ok(validateDashboardQuery({ from: 'not-a-date' }).some((issue) => issue.field === 'from'));
  assert.ok(validateDashboardQuery({ from: '' }).some((issue) => issue.field === 'from'));
  assert.ok(validateDashboardQuery({ to: '' }).some((issue) => issue.field === 'to'));
  assert.ok(validateDashboardQuery({ from: '2026-02-31' }).some((issue) => issue.field === 'from'));
  assert.ok(validateDashboardQuery({ from: ['2026-12-01', '2026-12-02'] }).some((issue) => issue.field === 'from'));
  assert.ok(validateDashboardQuery({ to: ['2026-12-20'] }).some((issue) => issue.field === 'to'));
  assert.ok(validateDashboardQuery({ from: 12345 }).some((issue) => issue.field === 'from'));
  assert.ok(validateDashboardQuery({
    from: '2026-12-20',
    to: '2026-12-01',
  }).some((issue) => issue.field === 'from'));
  assert.ok(validateDashboardQuery({
    from: '2026-01-01',
    to: '2026-04-01',
  }).some((issue) => issue.field === 'from'));
  assert.ok(validateDashboardQuery({
    from: '2026-01-01T00:00:00.000Z',
    to: '2026-04-01T00:00:00.001Z',
  }).some((issue) => issue.field === 'from'));
  assert.ok(validateDashboardQuery({
    from: '2026-01-01',
  }).some((issue) => issue.field === 'from'));
  assert.ok(validateDashboardQuery({ limit: '100' }).some((issue) => issue.field === 'limit'));

  // Future `from` when `to` is omitted
  const futureFrom = normalizeDashboardRange({ from: '2026-12-21' }, fixedNow);
  assert.ok(futureFrom.issues.some((issue) => issue.field === 'from'));

  // Invalid Date instance
  const invalidDateObj = normalizeDashboardRange({ from: new Date('invalid') }, fixedNow);
  assert.ok(invalidDateObj.issues.some((issue) => issue.field === 'from'));
});
