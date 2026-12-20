import {
  isRecord,
  normalizeDateRangeQuery,
  parseStrictIsoDate,
  validatePaginationQuery,
} from '../../utils/queryValidation.js';

const severities = new Set(['low', 'medium', 'high', 'critical']);
const statuses = new Set(['open', 'acknowledged', 'resolved']);
const createFields = new Set(['title', 'description', 'serviceId', 'severity', 'startedAt']);
const updateFields = new Set(['title', 'description', 'serviceId', 'severity']);
const listFields = new Set(['status', 'severity', 'serviceId', 'from', 'to', 'page', 'limit']);

function validateText(value, field, max, required = false) {
  if (value === undefined) {
    return required ? [{ field, message: 'Is required' }] : [];
  }
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > max) {
    return [{ field, message: `Must be a non-empty string of at most ${max} characters` }];
  }
  return [];
}

function validateObjectId(value, field, nullable = false) {
  if (nullable && value === null) return [];
  return typeof value === 'string' && /^[a-f\d]{24}$/i.test(value)
    ? []
    : [{ field, message: 'Must be a valid MongoDB ObjectId' }];
}

export function validateCreateIncident(body) {
  if (!isRecord(body)) return [{ field: 'body', message: 'Must be a JSON object' }];
  const issues = Object.keys(body)
    .filter((field) => !createFields.has(field))
    .map((field) => ({ field, message: 'Field is not allowed' }));
  issues.push(...validateText(body.title, 'title', 160, true));
  issues.push(...validateText(body.description, 'description', 3000, true));
  if (!severities.has(body.severity)) {
    issues.push({ field: 'severity', message: 'Must be low, medium, high, or critical' });
  }
  if (body.serviceId !== undefined && body.serviceId !== null) {
    issues.push(...validateObjectId(body.serviceId, 'serviceId'));
  }
  if (body.startedAt !== undefined && Number.isNaN(parseStrictIsoDate(body.startedAt))) {
    issues.push({ field: 'startedAt', message: 'Must be a valid ISO-8601 date' });
  }
  return issues;
}

export function validateUpdateIncident(body) {
  if (!isRecord(body)) return [{ field: 'body', message: 'Must be a JSON object' }];
  const issues = Object.keys(body)
    .filter((field) => !updateFields.has(field))
    .map((field) => ({ field, message: 'Field is not allowed' }));
  if (Object.keys(body).length === 0) {
    issues.push({ field: 'body', message: 'At least one editable field is required' });
  }
  if (body.title !== undefined) issues.push(...validateText(body.title, 'title', 160, true));
  if (body.description !== undefined) {
    issues.push(...validateText(body.description, 'description', 3000, true));
  }
  if (body.severity !== undefined && !severities.has(body.severity)) {
    issues.push({ field: 'severity', message: 'Must be low, medium, high, or critical' });
  }
  if (body.serviceId !== undefined && body.serviceId !== null) {
    issues.push(...validateObjectId(body.serviceId, 'serviceId'));
  }
  return issues;
}

export function validateResolveIncident(body) {
  if (!isRecord(body)) return [{ field: 'body', message: 'Must be a JSON object' }];
  const issues = Object.keys(body)
    .filter((field) => field !== 'resolution')
    .map((field) => ({ field, message: 'Field is not allowed' }));
  issues.push(...validateText(body.resolution, 'resolution', 3000, true));
  return issues;
}

export function validateAcknowledgeIncident(body) {
  if (body === undefined) return [];
  if (!isRecord(body)) return [{ field: 'body', message: 'Must be a JSON object' }];
  return Object.keys(body).map((field) => ({ field, message: 'Field is not allowed' }));
}

export function validateIncidentId(params) {
  if (!isRecord(params)) {
    return [{ field: 'incidentId', message: 'Must be a valid MongoDB ObjectId' }];
  }
  return validateObjectId(params.incidentId, 'incidentId');
}

export function validateIncidentListQuery(query) {
  if (!isRecord(query)) return [{ field: 'query', message: 'Must be an object' }];
  const issues = Object.keys(query)
    .filter((field) => !listFields.has(field))
    .map((field) => ({ field, message: 'Query parameter is not supported' }));
  if (query.status !== undefined && !statuses.has(query.status)) {
    issues.push({ field: 'status', message: 'Invalid incident status' });
  }
  if (query.severity !== undefined && !severities.has(query.severity)) {
    issues.push({ field: 'severity', message: 'Invalid incident severity' });
  }
  // Intentional: ?serviceId= (empty string) filters unassigned incidents (serviceId: null).
  if (query.serviceId !== undefined && query.serviceId !== '') {
    issues.push(...validateObjectId(query.serviceId, 'serviceId'));
  }
  issues.push(...validatePaginationQuery(query));
  issues.push(...normalizeDateRangeQuery(query).issues);
  return issues;
}
