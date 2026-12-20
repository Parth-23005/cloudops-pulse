const isoDatePattern =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:Z|([+-])(\d{2}):(\d{2})))?$/;
const dateOnlyPattern = /^\d{4}-\d{2}-\d{2}$/;
export const UTC_DAY_MS = 24 * 60 * 60 * 1000;

export function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function startOfUtcDayMs(timestamp) {
  const date = new Date(timestamp);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

export function endOfUtcDayMs(timestamp) {
  return startOfUtcDayMs(timestamp) + UTC_DAY_MS - 1;
}

export function validatePaginationQuery(query) {
  const issues = [];
  for (const field of ['page', 'limit']) {
    if (query[field] === undefined) continue;
    if (typeof query[field] !== 'string') {
      issues.push({ field, message: 'Must be a single positive integer string' });
      continue;
    }
    if (!/^\d+$/.test(query[field])) {
      issues.push({ field, message: 'Must be a positive integer' });
      continue;
    }
    const parsed = Number(query[field]);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      issues.push({ field, message: 'Must be a positive integer' });
    } else if (field === 'limit' && parsed > 100) {
      issues.push({ field: 'limit', message: 'Must not exceed 100' });
    }
  }
  return issues;
}

export function parseStrictIsoDate(value) {
  if (typeof value !== 'string') return Number.NaN;
  const match = isoDatePattern.exec(value);
  if (!match) return Number.NaN;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = match[4] !== undefined ? Number(match[4]) : 0;
  const minute = match[5] !== undefined ? Number(match[5]) : 0;
  const second = match[6] !== undefined ? Number(match[6]) : 0;
  const offsetHour = match[9] !== undefined ? Number(match[9]) : 0;
  const offsetMinute = match[10] !== undefined ? Number(match[10]) : 0;

  if (hour > 23 || minute > 59 || second > 59 || offsetHour > 23 || offsetMinute > 59) {
    return Number.NaN;
  }

  // Verify calendar date did not roll over (e.g. 2026-02-31 -> 2026-03-03)
  const checkDate = new Date(Date.UTC(year, month - 1, day));
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    return Number.NaN;
  }

  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? Number.NaN : parsed;
}

/**
 * Parses a date-range bound (`from` or `to`) into a UTC timestamp (ms):
 * - Date-only `from` (YYYY-MM-DD): beginning of that UTC calendar day (00:00:00.000Z).
 * - Date-only `to` (YYYY-MM-DD): end of that UTC calendar day (23:59:59.999Z).
 * - Full ISO-8601 timestamp or Date instance: exact supplied instant preserved.
 */
export function parseDateRangeBound(value, field = 'from') {
  if (value === undefined) return { value: undefined };

  if (value instanceof Date) {
    const time = value.getTime();
    if (Number.isNaN(time)) {
      return { issue: { field, message: 'Must be a valid date' } };
    }
    return { value: time };
  }

  if (typeof value !== 'string') {
    return { issue: { field, message: 'Must be a single ISO-8601 date string' } };
  }

  const parsed = parseStrictIsoDate(value);
  if (Number.isNaN(parsed)) {
    return { issue: { field, message: 'Must be a valid ISO-8601 date' } };
  }

  if (dateOnlyPattern.test(value)) {
    return {
      value: field === 'to' ? endOfUtcDayMs(parsed) : startOfUtcDayMs(parsed),
    };
  }

  return { value: parsed };
}

/**
 * Validates and normalizes optional `{ from, to }` query bounds for list endpoints.
 * Returns `{ issues, from, to }` with `from`/`to` as UTC Date instances (or undefined).
 */
export function normalizeDateRangeQuery({ from, to } = {}) {
  const issues = [];
  const fromParsed = parseDateRangeBound(from, 'from');
  const toParsed = parseDateRangeBound(to, 'to');
  if (fromParsed.issue) issues.push(fromParsed.issue);
  if (toParsed.issue) issues.push(toParsed.issue);

  if (issues.length > 0) {
    return { issues, from: undefined, to: undefined };
  }

  if (
    fromParsed.value !== undefined &&
    toParsed.value !== undefined &&
    fromParsed.value > toParsed.value
  ) {
    issues.push({ field: 'from', message: 'Must not be later than to' });
    return { issues, from: undefined, to: undefined };
  }

  return {
    issues: [],
    from: fromParsed.value !== undefined ? new Date(fromParsed.value) : undefined,
    to: toParsed.value !== undefined ? new Date(toParsed.value) : undefined,
  };
}
