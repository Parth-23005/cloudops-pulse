import {
  createDeployment,
  createRollback,
  getDeployment,
  listDeployments,
} from './deployment.service.js';

export async function createDeploymentController(request, response) {
  const deployment = await createDeployment(request.body);
  return response.status(202).json({ data: deployment });
}

export async function listDeploymentsController(request, response) {
  const result = await listDeployments({
    serviceId: request.query.serviceId,
    status: request.query.status,
    type: request.query.type,
    page: Number(request.query.page ?? 1),
    limit: Number(request.query.limit ?? 20),
  });
  return response.json({ data: result });
}

export async function getDeploymentController(request, response) {
  return response.json({ data: await getDeployment(request.params.deploymentId) });
}

export async function rollbackController(request, response) {
  const deployment = await createRollback(
    request.params.deploymentId,
    request.body.requestedOutcome,
  );
  return response.status(202).json({ data: deployment });
}
