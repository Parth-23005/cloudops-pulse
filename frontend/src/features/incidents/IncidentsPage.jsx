import { useMemo, useState } from 'react';
import { incidentsApi, servicesApi } from '../../api/endpoints.js';
import { useAsync } from '../../hooks/useAsync.js';
import { EmptyState, ErrorState, LoadingState } from '../../components/feedback/AsyncState.jsx';
import { StatusBadge } from '../../components/common/StatusBadge.jsx';
import { Pagination } from '../../components/common/Pagination.jsx';
import { Modal } from '../../components/common/Modal.jsx';
import {
  buildQueryString,
  formatLocalTimestamp,
  shortId,
} from '../../utils/format.js';

const PAGE_LIMIT = 10;

const emptyForm = {
  title: '',
  description: '',
  severity: 'medium',
  serviceId: '',
};

const emptyFilters = {
  status: '',
  severity: '',
  serviceId: '',
  from: '',
  to: '',
};

export function IncidentsPage() {
  const [form, setForm] = useState(emptyForm);
  const [formError, setFormError] = useState(null);
  const [saving, setSaving] = useState(false);

  const [draftFilters, setDraftFilters] = useState(emptyFilters);
  const [filters, setFilters] = useState(emptyFilters);
  const [page, setPage] = useState(1);

  const [mutationError, setMutationError] = useState(null);
  const [pendingById, setPendingById] = useState({});

  const [editingIncident, setEditingIncident] = useState(null);
  const [editForm, setEditForm] = useState(emptyForm);
  const [editError, setEditError] = useState(null);
  const [editSaving, setEditSaving] = useState(false);

  const [resolvingIncident, setResolvingIncident] = useState(null);
  const [resolutionNote, setResolutionNote] = useState('');
  const [resolveError, setResolveError] = useState(null);
  const [resolveSaving, setResolveSaving] = useState(false);

  const services = useAsync(
    ({ signal }) => servicesApi.list('?page=1&limit=100', { signal }),
    [],
  );

  // Preserve intentional backend contract: `?serviceId=` filters unassigned incidents (serviceId: null)
  const query = useMemo(() => {
    const base = buildQueryString({
      status: filters.status,
      severity: filters.severity,
      serviceId: filters.serviceId && filters.serviceId !== 'unassigned' ? filters.serviceId : '',
      from: filters.from,
      to: filters.to,
      page,
      limit: PAGE_LIMIT,
    });
    if (filters.serviceId === 'unassigned') {
      return base ? `${base}&serviceId=` : '?serviceId=';
    }
    return base;
  }, [filters, page]);

  const incidents = useAsync(
    ({ signal }) => incidentsApi.list(query, { signal }),
    [query],
  );

  const serviceNameMap = useMemo(() => {
    const map = new Map();
    for (const service of services.data?.items ?? []) {
      map.set(String(service._id), service.name);
    }
    return map;
  }, [services.data]);

  function resolveServiceLabel(serviceId) {
    if (!serviceId) return 'Unassigned';
    return serviceNameMap.get(String(serviceId)) ?? `Service ${shortId(serviceId)}`;
  }

  function setRowPending(id, isPending) {
    setPendingById((prev) => {
      if (isPending) return { ...prev, [id]: true };
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }

  function applyFilters(event) {
    event.preventDefault();
    setPage(1);
    setFilters({ ...draftFilters });
  }

  function resetFilters() {
    setDraftFilters(emptyFilters);
    setFilters(emptyFilters);
    setPage(1);
  }

  async function createIncident(event) {
    event.preventDefault();
    setFormError(null);
    setMutationError(null);

    if (!form.title.trim() || !form.description.trim()) {
      setFormError(new Error('Title and description are required.'));
      return;
    }

    setSaving(true);
    try {
      await incidentsApi.create({
        title: form.title.trim(),
        description: form.description.trim(),
        severity: form.severity,
        serviceId: form.serviceId || null,
      });
      setForm(emptyForm);
      setPage(1);
      await incidents.reload({ silent: true });
    } catch (caught) {
      setFormError(caught);
    } finally {
      setSaving(false);
    }
  }

  function openEdit(incident) {
    setEditingIncident(incident);
    setEditForm({
      title: incident.title ?? '',
      description: incident.description ?? '',
      severity: incident.severity ?? 'medium',
      serviceId: incident.serviceId ? String(incident.serviceId) : '',
    });
    setEditError(null);
  }

  async function submitEdit(event) {
    event.preventDefault();
    if (!editingIncident) return;
    setEditError(null);

    if (!editForm.title.trim() || !editForm.description.trim()) {
      setEditError(new Error('Title and description are required.'));
      return;
    }

    setEditSaving(true);
    setRowPending(editingIncident._id, true);
    try {
      await incidentsApi.update(editingIncident._id, {
        title: editForm.title.trim(),
        description: editForm.description.trim(),
        severity: editForm.severity,
        serviceId: editForm.serviceId || null,
      });
      setEditingIncident(null);
      await incidents.reload({ silent: true });
    } catch (caught) {
      setEditError(caught);
    } finally {
      setEditSaving(false);
      setRowPending(editingIncident._id, false);
    }
  }

  async function acknowledge(incident) {
    setMutationError(null);
    setRowPending(incident._id, true);
    try {
      await incidentsApi.acknowledge(incident._id);
      await incidents.reload({ silent: true });
    } catch (caught) {
      setMutationError(caught);
    } finally {
      setRowPending(incident._id, false);
    }
  }

  function openResolve(incident) {
    setResolvingIncident(incident);
    setResolutionNote('');
    setResolveError(null);
  }

  async function submitResolve(event) {
    event.preventDefault();
    if (!resolvingIncident) return;
    setResolveError(null);

    if (!resolutionNote.trim()) {
      setResolveError(new Error('A non-empty resolution note is required.'));
      return;
    }

    setResolveSaving(true);
    setRowPending(resolvingIncident._id, true);
    try {
      await incidentsApi.resolve(resolvingIncident._id, {
        resolution: resolutionNote.trim(),
      });
      setResolvingIncident(null);
      setResolutionNote('');
      await incidents.reload({ silent: true });
    } catch (caught) {
      setResolveError(caught);
    } finally {
      setResolveSaving(false);
      setRowPending(resolvingIncident._id, false);
    }
  }

  if (incidents.loading && !incidents.data) return <LoadingState label="Loading incidents" />;
  if (services.loading && !services.data) return <LoadingState label="Loading incidents" />;
  if (incidents.error && !incidents.data) {
    return <ErrorState error={incidents.error} onRetry={() => incidents.reload({ silent: false })} />;
  }
  if (services.error && !services.data) {
    return <ErrorState error={services.error} onRetry={() => services.reload({ silent: false })} />;
  }

  return (
    <section>
      <div className="page-heading">
        <div>
          <p className="eyebrow">Incident management</p>
          <h1>Incidents</h1>
        </div>
        <div className="row-actions">
          {incidents.refreshing ? <span className="refresh-indicator" role="status">Refreshing…</span> : null}
          <button
            type="button"
            className="secondary-button"
            disabled={incidents.refreshing}
            onClick={() => {
              incidents.reload({ silent: true });
              services.reload({ silent: true });
            }}
          >
            Refresh
          </button>
        </div>
      </div>

      {incidents.error ? (
        <ErrorState error={incidents.error} onRetry={() => incidents.reload({ silent: true })} />
      ) : null}
      {mutationError ? <ErrorState error={mutationError} /> : null}

      <div className="feature-layout">
        <article className="panel">
          <h2>Create incident</h2>
          {formError ? (
            <>
              <ErrorState error={formError} />
              {formError.code === 'TRANSACTIONS_REQUIRED' ? (
                <p className="inline-notice warning">
                  Linking an incident to a service requires a MongoDB replica set or Atlas cluster with
                  transaction support. Unassigned incidents remain available.
                </p>
              ) : null}
            </>
          ) : null}
          <form className="form-stack" onSubmit={createIncident}>
            <label>
              Title
              <input
                required
                maxLength={160}
                value={form.title}
                onChange={(event) => setForm({ ...form, title: event.target.value })}
                placeholder="Elevated API errors"
              />
            </label>
            <label>
              Description
              <textarea
                required
                maxLength={3000}
                value={form.description}
                onChange={(event) => setForm({ ...form, description: event.target.value })}
                placeholder="Describe impact and observations"
              />
            </label>
            <label>
              Severity
              <select
                value={form.severity}
                onChange={(event) => setForm({ ...form, severity: event.target.value })}
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
            </label>
            <label>
              Related service (optional)
              <select
                value={form.serviceId}
                onChange={(event) => setForm({ ...form, serviceId: event.target.value })}
              >
                <option value="">Unassigned</option>
                {services.data?.items?.map((service) => (
                  <option key={service._id} value={service._id}>
                    {service.name} ({service.environment})
                  </option>
                ))}
              </select>
            </label>
            <button className="primary-button" type="submit" disabled={saving}>
              {saving ? 'Creating…' : 'Create incident'}
            </button>
          </form>
        </article>

        <article className="panel">
          <h2>Incident queue</h2>
          <p className="muted">Lifecycle: open → acknowledged → resolved (resolved incidents are read-only)</p>
          <form className="filter-bar" onSubmit={applyFilters}>
            <label>
              Status
              <select
                value={draftFilters.status}
                onChange={(event) => setDraftFilters({ ...draftFilters, status: event.target.value })}
              >
                <option value="">All</option>
                <option value="open">Open</option>
                <option value="acknowledged">Acknowledged</option>
                <option value="resolved">Resolved</option>
              </select>
            </label>
            <label>
              Severity
              <select
                value={draftFilters.severity}
                onChange={(event) => setDraftFilters({ ...draftFilters, severity: event.target.value })}
              >
                <option value="">All</option>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
            </label>
            <label>
              Service
              <select
                value={draftFilters.serviceId}
                onChange={(event) => setDraftFilters({ ...draftFilters, serviceId: event.target.value })}
              >
                <option value="">All services</option>
                <option value="unassigned">Unassigned only</option>
                {services.data?.items?.map((service) => (
                  <option key={service._id} value={service._id}>
                    {service.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              From date
              <input
                type="date"
                value={draftFilters.from}
                onChange={(event) => setDraftFilters({ ...draftFilters, from: event.target.value })}
              />
            </label>
            <label>
              To date
              <input
                type="date"
                value={draftFilters.to}
                onChange={(event) => setDraftFilters({ ...draftFilters, to: event.target.value })}
              />
            </label>
            <div className="filter-actions">
              <button type="submit" className="primary-button">Apply</button>
              <button type="button" className="secondary-button" onClick={resetFilters}>Reset</button>
            </div>
          </form>

          {incidents.data?.items?.length ? (
            <div className="table-list">
              {incidents.data.items.map((incident) => {
                const rowBusy = Boolean(pendingById[incident._id]);
                return (
                  <div className="table-row" key={incident._id}>
                    <div className="row-main">
                      <div className="row-title-line">
                        <strong>{incident.title}</strong>
                        <StatusBadge value={incident.status} />
                        <StatusBadge value={incident.severity} />
                      </div>
                      <p>
                        Service: {resolveServiceLabel(incident.serviceId)}
                      </p>
                      <small>{incident.description}</small>
                      <small>
                        Started: {formatLocalTimestamp(incident.startedAt)}
                        {incident.acknowledgedAt
                          ? ` · Acknowledged: ${formatLocalTimestamp(incident.acknowledgedAt)}`
                          : ''}
                        {incident.resolvedAt
                          ? ` · Resolved: ${formatLocalTimestamp(incident.resolvedAt)}`
                          : ''}
                      </small>
                      {incident.resolution ? <small>Resolution: {incident.resolution}</small> : null}
                    </div>
                    <div className="row-actions">
                      {incident.status !== 'resolved' ? (
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={rowBusy}
                          onClick={() => openEdit(incident)}
                        >
                          Edit
                        </button>
                      ) : null}
                      {incident.status === 'open' ? (
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={rowBusy}
                          onClick={() => acknowledge(incident)}
                        >
                          {rowBusy ? 'Working…' : 'Acknowledge'}
                        </button>
                      ) : null}
                      {incident.status === 'acknowledged' ? (
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={rowBusy}
                          onClick={() => openResolve(incident)}
                        >
                          Resolve
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <EmptyState
              title="No matching incidents"
              message="Create an incident or adjust your filters."
            />
          )}

          {incidents.data ? (
            <Pagination
              page={incidents.data.page}
              limit={incidents.data.limit}
              total={incidents.data.total}
              disabled={incidents.refreshing}
              onPageChange={setPage}
            />
          ) : null}
        </article>
      </div>

      {editingIncident ? (
        <Modal
          title={`Edit incident: ${editingIncident.title}`}
          onClose={() => !editSaving && setEditingIncident(null)}
        >
          {editError ? (
            <>
              <ErrorState error={editError} />
              {editError.code === 'TRANSACTIONS_REQUIRED' ? (
                <p className="inline-notice warning">
                  Linking an incident to a service requires MongoDB transaction support. You can still
                  edit other fields or leave the incident unassigned.
                </p>
              ) : null}
            </>
          ) : null}
          <form className="form-stack" onSubmit={submitEdit}>
            <label>
              Title
              <input
                required
                maxLength={160}
                value={editForm.title}
                onChange={(event) => setEditForm({ ...editForm, title: event.target.value })}
              />
            </label>
            <label>
              Description
              <textarea
                required
                maxLength={3000}
                value={editForm.description}
                onChange={(event) => setEditForm({ ...editForm, description: event.target.value })}
              />
            </label>
            <label>
              Severity
              <select
                value={editForm.severity}
                onChange={(event) => setEditForm({ ...editForm, severity: event.target.value })}
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
            </label>
            <label>
              Related service (optional)
              <select
                value={editForm.serviceId}
                onChange={(event) => setEditForm({ ...editForm, serviceId: event.target.value })}
              >
                <option value="">Unassigned</option>
                {services.data?.items?.map((service) => (
                  <option key={service._id} value={service._id}>
                    {service.name} ({service.environment})
                  </option>
                ))}
              </select>
            </label>
            <div className="form-actions">
              <button
                type="button"
                className="secondary-button"
                disabled={editSaving}
                onClick={() => setEditingIncident(null)}
              >
                Cancel
              </button>
              <button type="submit" className="primary-button" disabled={editSaving}>
                {editSaving ? 'Saving…' : 'Save changes'}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}

      {resolvingIncident ? (
        <Modal
          title={`Resolve: ${resolvingIncident.title}`}
          onClose={() => !resolveSaving && setResolvingIncident(null)}
        >
          <p className="muted">
            Provide a resolution note explaining how the incident was mitigated. Resolved incidents
            cannot be edited or reopened.
          </p>
          {resolveError ? <ErrorState error={resolveError} /> : null}
          <form className="form-stack" onSubmit={submitResolve}>
            <label>
              Resolution note (required, max 3000 characters)
              <textarea
                required
                maxLength={3000}
                value={resolutionNote}
                onChange={(event) => setResolutionNote(event.target.value)}
                placeholder="Describe root cause or mitigation steps taken"
              />
            </label>
            <div className="form-actions">
              <button
                type="button"
                className="secondary-button"
                disabled={resolveSaving}
                onClick={() => setResolvingIncident(null)}
              >
                Cancel
              </button>
              <button type="submit" className="primary-button" disabled={resolveSaving}>
                {resolveSaving ? 'Resolving…' : 'Confirm resolve'}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}
    </section>
  );
}
