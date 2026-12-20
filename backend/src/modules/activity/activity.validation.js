import {
  isRecord,
  normalizeDateRangeQuery,
  validatePaginationQuery,
} from '../../utils/queryValidation.js';

const entityTypes = new Set(['service', 'deployment', 'incident']);
const allowedFields = new Set([
  'entityType',
  'entityId',
  'action',
  'from',
  'to',
  'page',
  'limit',
]);

export function validateActivityQuery(query) {
  if (!isRecord(query)) {
    return [{ field: 'query', message: 'Must be an object' }];
  }
  const issues = Object.keys(query)
    .filter((field) => !allowedFields.has(field))
    .map((field) => ({ field, message: 'Query parameter is not supported' }));

  if (
    query.entityType !== undefined &&
    (typeof query.entityType !== 'string' || !entityTypes.has(query.entityType))
  ) {
    issues.push({ field: 'entityType', message: 'Invalid entity type' });
  }
  if (
    query.entityId !== undefined &&
    (typeof query.entityId !== 'string' || !/^[a-f\d]{24}$/i.test(query.entityId))
  ) {
    issues.push({ field: 'entityId', message: 'Must be a valid MongoDB ObjectId' });
  }
  if (
    query.action !== undefined &&
    (typeof query.action !== 'string' || query.action.trim().length === 0 || query.action.length > 100)
  ) {
    issues.push({ field: 'action', message: 'Must be a non-empty string of at most 100 characters' });
  }
  issues.push(...validatePaginationQuery(query));
  issues.push(...normalizeDateRangeQuery(query).issues);
  return issues;
}
