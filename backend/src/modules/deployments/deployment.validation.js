import { isRecord, validatePaginationQuery } from '../../utils/queryValidation.js';

const outcomes = new Set(['success', 'failure']);
const listFields = new Set(['serviceId', 'status', 'type', 'page', 'limit']);
const statuses = new Set(['queued', 'building', 'deploying', 'succeeded', 'failed']);
const types = new Set(['standard', 'rollback']);

function validateObjectId(value, field) {
  return typeof value === 'string' && /^[a-f\d]{24}$/i.test(value)
    ? []
    : [{ field, message: 'Must be a valid MongoDB ObjectId' }];
}

export function validateCreateDeployment(body) {
  if (!isRecord(body)) return [{ field: 'body', message: 'Must be a JSON object' }];
  const allowed = new Set(['serviceId', 'version', 'requestedOutcome']);
  const issues = Object.keys(body)
    .filter((field) => !allowed.has(field))
    .map((field) => ({ field, message: 'Field is not allowed' }));
  issues.push(...validateObjectId(body.serviceId, 'serviceId'));

  if (
    typeof body.version !== 'string' ||
    body.version.length > 100 ||
    body.version.trim().length === 0
  ) {
    issues.push({ field: 'version', message: 'Must be a non-empty string of at most 100 characters' });
  }
  if (!outcomes.has(body.requestedOutcome)) {
    issues.push({ field: 'requestedOutcome', message: 'Must be success or failure' });
  }
  return issues;
}

export function validateRollback(body) {
  if (!isRecord(body)) return [{ field: 'body', message: 'Must be a JSON object' }];
  const issues = Object.keys(body)
    .filter((field) => field !== 'requestedOutcome')
    .map((field) => ({ field, message: 'Field is not allowed' }));
  if (!outcomes.has(body.requestedOutcome)) {
    issues.push({ field: 'requestedOutcome', message: 'Must be success or failure' });
  }
  return issues;
}

export function validateDeploymentId(params) {
  if (!isRecord(params)) return [{ field: 'deploymentId', message: 'Must be a valid MongoDB ObjectId' }];
  return validateObjectId(params.deploymentId, 'deploymentId');
}

export function validateDeploymentListQuery(query) {
  if (!isRecord(query)) {
    return [{ field: 'query', message: 'Must be an object' }];
  }
  const issues = Object.keys(query)
    .filter((field) => !listFields.has(field))
    .map((field) => ({ field, message: 'Query parameter is not supported' }));
  if (query.serviceId !== undefined) {
    issues.push(...validateObjectId(query.serviceId, 'serviceId'));
  }
  if (
    query.status !== undefined &&
    (typeof query.status !== 'string' || !statuses.has(query.status))
  ) {
    issues.push({ field: 'status', message: 'Invalid deployment status' });
  }
  if (
    query.type !== undefined &&
    (typeof query.type !== 'string' || !types.has(query.type))
  ) {
    issues.push({ field: 'type', message: 'Must be standard or rollback' });
  }
  issues.push(...validatePaginationQuery(query));
  return issues;
}
