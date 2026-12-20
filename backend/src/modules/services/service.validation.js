import { isRecord, validatePaginationQuery } from '../../utils/queryValidation.js';

const environments = new Set(['development', 'staging', 'production']);
const healthStatuses = new Set(['healthy', 'degraded', 'down']);
const createFields = new Set([
  'name',
  'description',
  'environment',
  'repositoryUrl',
]);
const updateFields = new Set([
  'name',
  'description',
  'environment',
  'repositoryUrl',
  'status',
]);

function validateAllowedFields(value, allowedFields) {
  if (!isRecord(value)) {
    return [{ field: 'body', message: 'Must be a JSON object' }];
  }
  return Object.keys(value)
    .filter((field) => !allowedFields.has(field))
    .map((field) => ({ field, message: 'Field is not allowed' }));
}

function validateText(value, field, { required = false, allowEmpty = false, max = 500 } = {}) {
  if (value === undefined) {
    return required ? [{ field, message: 'Is required' }] : [];
  }
  if (typeof value !== 'string' || value.length > max) {
    return [{
      field,
      message: allowEmpty
        ? `Must be a string of at most ${max} characters`
        : `Must be a non-empty string of at most ${max} characters`,
    }];
  }
  if (!allowEmpty && value.trim().length === 0) {
    return [{ field, message: `Must be a non-empty string of at most ${max} characters` }];
  }
  return [];
}

function validateRepositoryUrl(value) {
  if (value === undefined || value === null) return [];
  if (typeof value !== 'string') {
    return [{ field: 'repositoryUrl', message: 'Must be a valid HTTP or HTTPS URL' }];
  }
  if (value.trim() === '') return [];
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Unsupported protocol');
    return [];
  } catch {
    return [{ field: 'repositoryUrl', message: 'Must be a valid HTTP or HTTPS URL' }];
  }
}

export function validateCreateService(body) {
  const issues = validateAllowedFields(body, createFields);
  if (issues.length > 0) return issues;

  issues.push(...validateText(body.name, 'name', { required: true, max: 120 }));
  issues.push(...validateText(body.description, 'description', { allowEmpty: true, max: 1000 }));
  if (!environments.has(body.environment)) {
    issues.push({ field: 'environment', message: 'Must be development, staging, or production' });
  }
  issues.push(...validateRepositoryUrl(body.repositoryUrl));
  return issues;
}

export function validateUpdateService(body) {
  const issues = validateAllowedFields(body, updateFields);
  if (issues.length > 0) return issues;
  if (Object.keys(body).length === 0) {
    return [{ field: 'body', message: 'At least one updatable field is required' }];
  }

  if (body.name !== undefined) {
    issues.push(...validateText(body.name, 'name', { max: 120 }));
  }
  if (body.description !== undefined) {
    issues.push(...validateText(body.description, 'description', { allowEmpty: true, max: 1000 }));
  }
  if (body.environment !== undefined && !environments.has(body.environment)) {
    issues.push({ field: 'environment', message: 'Must be development, staging, or production' });
  }
  if (body.status !== undefined && !healthStatuses.has(body.status)) {
    issues.push({ field: 'status', message: 'Must be healthy, degraded, or down' });
  }
  issues.push(...validateRepositoryUrl(body.repositoryUrl));
  return issues;
}

export function validateServiceId(params) {
  return mongooseObjectId(params.serviceId)
    ? []
    : [{ field: 'serviceId', message: 'Must be a valid MongoDB ObjectId' }];
}

function mongooseObjectId(value) {
  return typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);
}

export function validateServiceListQuery(query) {
  if (!isRecord(query)) {
    return [{ field: 'query', message: 'Must be an object' }];
  }
  const allowed = new Set(['search', 'environment', 'status', 'page', 'limit']);
  const issues = Object.keys(query)
    .filter((field) => !allowed.has(field))
    .map((field) => ({ field, message: 'Query parameter is not supported' }));
  if (
    query.environment !== undefined &&
    (typeof query.environment !== 'string' || !environments.has(query.environment))
  ) {
    issues.push({ field: 'environment', message: 'Invalid environment' });
  }
  if (
    query.status !== undefined &&
    (typeof query.status !== 'string' || !healthStatuses.has(query.status))
  ) {
    issues.push({ field: 'status', message: 'Invalid health status' });
  }
  issues.push(...validatePaginationQuery(query));
  if (query.search !== undefined && (typeof query.search !== 'string' || query.search.length > 120)) {
    issues.push({ field: 'search', message: 'Must be at most 120 characters' });
  }
  return issues;
}
