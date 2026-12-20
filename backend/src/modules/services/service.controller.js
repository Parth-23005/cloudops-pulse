import {
  createService,
  deleteService,
  getService,
  listServices,
  updateService,
} from './service.service.js';
import { listDeployments } from '../deployments/deployment.service.js';

export async function createServiceController(request, response) {
  const service = await createService(request.body);
  return response.status(201).json({ data: service });
}

export async function listServicesController(request, response) {
  const result = await listServices({
    search: request.query.search,
    environment: request.query.environment,
    status: request.query.status,
    page: Number(request.query.page ?? 1),
    limit: Number(request.query.limit ?? 20),
  });
  return response.json({ data: result });
}

export async function getServiceController(request, response) {
  return response.json({ data: await getService(request.params.serviceId) });
}

export async function updateServiceController(request, response) {
  const service = await updateService(request.params.serviceId, request.body);
  return response.json({ data: service });
}

export async function deleteServiceController(request, response) {
  return response.json({ data: await deleteService(request.params.serviceId) });
}

export async function listServiceDeploymentsController(request, response) {
  await getService(request.params.serviceId);
  const result = await listDeployments({
    serviceId: request.params.serviceId,
    status: request.query.status,
    type: request.query.type,
    page: Number(request.query.page ?? 1),
    limit: Number(request.query.limit ?? 20),
  });
  return response.json({ data: result });
}
