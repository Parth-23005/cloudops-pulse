import { normalizeDateRangeQuery } from '../../utils/queryValidation.js';
import {
  acknowledgeIncident,
  createIncident,
  getIncident,
  listIncidents,
  resolveIncident,
  updateIncident,
} from './incident.service.js';

export async function createIncidentController(request, response) {
  const incident = await createIncident(request.body);
  return response.status(201).json({ data: incident });
}

export async function listIncidentsController(request, response) {
  const { from, to } = normalizeDateRangeQuery(request.query);
  const result = await listIncidents({
    status: request.query.status,
    severity: request.query.severity,
    serviceId: request.query.serviceId,
    from,
    to,
    page: Number(request.query.page ?? 1),
    limit: Number(request.query.limit ?? 20),
  });
  return response.json({ data: result });
}

export async function getIncidentController(request, response) {
  return response.json({ data: await getIncident(request.params.incidentId) });
}

export async function updateIncidentController(request, response) {
  const incident = await updateIncident(request.params.incidentId, request.body);
  return response.json({ data: incident });
}

export async function acknowledgeIncidentController(request, response) {
  const incident = await acknowledgeIncident(request.params.incidentId);
  return response.json({ data: incident });
}

export async function resolveIncidentController(request, response) {
  const incident = await resolveIncident(
    request.params.incidentId,
    request.body.resolution,
  );
  return response.json({ data: incident });
}
