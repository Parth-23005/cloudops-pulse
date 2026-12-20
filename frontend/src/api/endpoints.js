import { apiDelete, apiGet, apiPatch, apiPost } from './client.js';

export const dashboardApi = {
  summary: (params = '', options) => apiGet(`/dashboard/summary${params}`, options),
};

export const servicesApi = {
  list: (params = '', options) => apiGet(`/services${params}`, options),
  get: (id, options) => apiGet(`/services/${id}`, options),
  create: (body, options) => apiPost('/services', body, options),
  update: (id, body, options) => apiPatch(`/services/${id}`, body, options),
  remove: (id, options) => apiDelete(`/services/${id}`, options),
};

export const deploymentsApi = {
  list: (params = '', options) => apiGet(`/deployments${params}`, options),
  get: (id, options) => apiGet(`/deployments/${id}`, options),
  create: (body, options) => apiPost('/deployments', body, options),
  rollback: (id, body, options) => apiPost(`/deployments/${id}/rollback`, body, options),
};

export const incidentsApi = {
  list: (params = '', options) => apiGet(`/incidents${params}`, options),
  get: (id, options) => apiGet(`/incidents/${id}`, options),
  create: (body, options) => apiPost('/incidents', body, options),
  update: (id, body, options) => apiPatch(`/incidents/${id}`, body, options),
  acknowledge: (id, options) => apiPost(`/incidents/${id}/acknowledge`, undefined, options),
  resolve: (id, body, options) => apiPost(`/incidents/${id}/resolve`, body, options),
};

export const activityApi = {
  list: (params = '', options) => apiGet(`/activity${params}`, options),
};
