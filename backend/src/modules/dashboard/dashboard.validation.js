import {
  UTC_DAY_MS,
  endOfUtcDayMs,
  isRecord,
  parseDateRangeBound,
  startOfUtcDayMs,
} from '../../utils/queryValidation.js';

const allowedFields = new Set(['from', 'to']);
export const defaultDashboardRangeDays = 30;
export const maximumDashboardRangeDays = 90;
const maximumRangeMs = maximumDashboardRangeDays * UTC_DAY_MS;

/**
 * Date-range contract for dashboard deployment outcome analytics:
 * - Date-only `from` (YYYY-MM-DD): beginning of that UTC calendar day (00:00:00.000Z).
 * - Date-only `to` (YYYY-MM-DD): end of that UTC calendar day (23:59:59.999Z).
 * - Full ISO-8601 timestamp or Date instance: exact supplied instant preserved.
 * - Default range (when omitted): 30 UTC calendar days ending on the current UTC day
 *   (or ending on `to`'s UTC calendar day when only `to` is supplied).
 * - Maximum range: 90 calendar days (90 * 24h in milliseconds).
 *
 * Note: `range` scopes completed deployment outcomes only. Service health counts
 * and active incident counts are current snapshots; recentActivity is the latest
 * global ActivityLog entries (up to 10).
 */
export function normalizeDashboardRange(input = {}, now = new Date()) {
  const issues = [];
  const rawFrom = input?.from;
  const rawTo = input?.to;
  const nowMs = now instanceof Date ? now.getTime() : Number(now);

  if (!Number.isFinite(nowMs)) {
    throw new Error('Reference clock for dashboard range must be a valid date');
  }

  const fromParsed = parseDateRangeBound(rawFrom, 'from');
  const toParsed = parseDateRangeBound(rawTo, 'to');
  if (fromParsed.issue) issues.push(fromParsed.issue);
  if (toParsed.issue) issues.push(toParsed.issue);

  if (issues.length > 0) {
    return { issues, range: null };
  }

  const effectiveTo = toParsed.value ?? endOfUtcDayMs(nowMs);
  const effectiveFrom =
    fromParsed.value ?? startOfUtcDayMs(effectiveTo) - (defaultDashboardRangeDays - 1) * UTC_DAY_MS;

  if (effectiveFrom > effectiveTo) {
    issues.push({ field: 'from', message: 'Must not be later than to' });
    return { issues, range: null };
  }

  if (effectiveTo - effectiveFrom > maximumRangeMs) {
    issues.push({
      field: 'from',
      message: `Date range must not exceed ${maximumDashboardRangeDays} days`,
    });
    return { issues, range: null };
  }

  return {
    issues: [],
    range: {
      from: new Date(effectiveFrom),
      to: new Date(effectiveTo),
    },
  };
}

export function validateDashboardQuery(query) {
  if (!isRecord(query)) return [{ field: 'query', message: 'Must be an object' }];
  const issues = Object.keys(query)
    .filter((field) => !allowedFields.has(field))
    .map((field) => ({ field, message: 'Query parameter is not supported' }));

  const { issues: rangeIssues } = normalizeDashboardRange(query);
  issues.push(...rangeIssues);
  return issues;
}
