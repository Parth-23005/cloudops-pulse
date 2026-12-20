import { normalizeDateRangeQuery } from '../../utils/queryValidation.js';
import { drainPendingActivity, listActivity } from './activity.service.js';

export async function listActivityController(request, response) {
  try {
    await drainPendingActivity();
  } catch (error) {
    console.error('Pending activity drain failed during activity query', {
      errorName: error?.name ?? 'Error',
      errorCode: error?.code,
      message: typeof error?.message === 'string' ? error.message : String(error),
    });
  }
  const { from, to } = normalizeDateRangeQuery(request.query);
  const result = await listActivity({
    entityType: request.query.entityType,
    entityId: request.query.entityId,
    action: request.query.action,
    from,
    to,
    page: Number(request.query.page ?? 1),
    limit: Number(request.query.limit ?? 20),
  });
  return response.json({ data: result });
}
