import { useState } from 'react';
import { servicesApi } from '../../api/endpoints.js';
import { useAsync } from '../../hooks/useAsync.js';
import { EmptyState, ErrorState, LoadingState } from '../../components/feedback/AsyncState.jsx';
import { StatusBadge } from '../../components/common/StatusBadge.jsx';
import { Pagination } from '../../components/common/Pagination.jsx';
import { Modal } from '../../components/common/Modal.jsx';
import {
  buildQueryString,
  formatLocalTimestamp,
  isValidHttpUrl,
} from '../../utils/format.js';

const PAGE_LIMIT = 10;

const emptyForm = {
  name: '',
  description: '',
  environment: 'development',
  repositoryUrl: '',
};

export function ServicesPage() {
  const [form, setForm] = useState(emptyForm);
  const [formError, setFormError] = useState(null);
  const [saving, setSaving] = useState(false);

  const [draftFilters, setDraftFilters] = useState({ search: '', environment: '', status: '' });
  const [filters, setFilters] = useState({ search: '', environment: '', status: '' });
  const [page, setPage] = useState(1);

  const [mutationError, setMutationError] = useState(null);
  const [pendingById, setPendingById] = useState({});

  const [detailService, setDetailService] = useState(null);
  const [editingService, setEditingService] = useState(null);
  const [editForm, setEditForm] = useState(emptyForm);
  const [editError, setEditError] = useState(null);
  const [editSaving, setEditSaving] = useState(false);
  const [deletingService, setDeletingService] = useState(null);
  const [deleteError, setDeleteError] = useState(null);

  const query = buildQueryString({
    search: filters.search.trim(),
    environment: filters.environment,
    status: filters.status,
    page,
    limit: PAGE_LIMIT,
  });

  const { data, error, loading, refreshing, reload } = useAsync(
    ({ signal }) => servicesApi.list(query, { signal }),
    [query],
  );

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
    setDraftFilters({ search: '', environment: '', status: '' });
    setFilters({ search: '', environment: '', status: '' });
    setPage(1);
  }

  async function createService(event) {
    event.preventDefault();
    setFormError(null);
    setMutationError(null);

    if (!form.name.trim()) {
      setFormError(new Error('Service name is required.'));
      return;
    }
    if (!isValidHttpUrl(form.repositoryUrl)) {
      setFormError(new Error('Repository URL must be a valid HTTP or HTTPS URL.'));
      return;
    }

    setSaving(true);
    try {
      await servicesApi.create({
        name: form.name.trim(),
        description: form.description.trim(),
        environment: form.environment,
        repositoryUrl: form.repositoryUrl.trim() || undefined,
      });
      setForm(emptyForm);
      setPage(1);
      await reload({ silent: true });
    } catch (caught) {
      setFormError(caught);
    } finally {
      setSaving(false);
    }
  }

  async function updateHealth(service, status) {
    setMutationError(null);
    setRowPending(service._id, true);
    try {
      await servicesApi.update(service._id, { status });
      await reload({ silent: true });
    } catch (caught) {
      setMutationError(caught);
    } finally {
      setRowPending(service._id, false);
    }
  }

  function openEdit(service) {
    setEditingService(service);
    setEditForm({
      name: service.name ?? '',
      description: service.description ?? '',
      environment: service.environment ?? 'development',
      repositoryUrl: service.repositoryUrl ?? '',
    });
    setEditError(null);
  }

  async function submitEdit(event) {
    event.preventDefault();
    if (!editingService) return;
    setEditError(null);

    if (!editForm.name.trim()) {
      setEditError(new Error('Service name is required.'));
      return;
    }
    if (!isValidHttpUrl(editForm.repositoryUrl)) {
      setEditError(new Error('Repository URL must be a valid HTTP or HTTPS URL.'));
      return;
    }

    setEditSaving(true);
    setRowPending(editingService._id, true);
    try {
      await servicesApi.update(editingService._id, {
        name: editForm.name.trim(),
        description: editForm.description.trim(),
        environment: editForm.environment,
        repositoryUrl: editForm.repositoryUrl.trim() || null,
      });
      setEditingService(null);
      await reload({ silent: true });
    } catch (caught) {
      setEditError(caught);
    } finally {
      setEditSaving(false);
      setRowPending(editingService._id, false);
    }
  }

  async function confirmDelete() {
    if (!deletingService) return;
    setDeleteError(null);
    setRowPending(deletingService._id, true);
    try {
      await servicesApi.remove(deletingService._id);
      setDeletingService(null);
      await reload({ silent: true });
    } catch (caught) {
      setDeleteError(caught);
    } finally {
      setRowPending(deletingService._id, false);
    }
  }

  if (loading && !data) return <LoadingState label="Loading services" />;
  if (error && !data) return <ErrorState error={error} onRetry={() => reload({ silent: false })} />;

  return (
    <section>
      <div className="page-heading">
        <div>
          <p className="eyebrow">Service catalog</p>
          <h1>Services</h1>
        </div>
        <div className="row-actions">
          {refreshing ? <span className="refresh-indicator" role="status">Refreshing…</span> : null}
          <button
            type="button"
            className="secondary-button"
            disabled={refreshing}
            onClick={() => reload({ silent: true })}
          >
            Refresh
          </button>
        </div>
      </div>

      {error ? <ErrorState error={error} onRetry={() => reload({ silent: true })} /> : null}
      {mutationError ? <ErrorState error={mutationError} /> : null}

      <div className="feature-layout">
        <article className="panel">
          <h2>Add service</h2>
          {formError ? <ErrorState error={formError} /> : null}
          <form className="form-stack" onSubmit={createService}>
            <label htmlFor="service-create-name">
              Name
              <input
                id="service-create-name"
                name="name"
                required
                maxLength={120}
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                placeholder="Payments API"
              />
            </label>
            <label htmlFor="service-create-description">
              Description
              <textarea
                id="service-create-description"
                name="description"
                maxLength={1000}
                value={form.description}
                onChange={(event) => setForm({ ...form, description: event.target.value })}
                placeholder="Optional service summary"
              />
            </label>
            <label htmlFor="service-create-environment">
              Environment
              <select
                id="service-create-environment"
                name="environment"
                value={form.environment}
                onChange={(event) => setForm({ ...form, environment: event.target.value })}
              >
                <option value="development">Development</option>
                <option value="staging">Staging</option>
                <option value="production">Production</option>
              </select>
            </label>
            <label htmlFor="service-create-repository-url">
              Repository URL (HTTP/HTTPS, optional)
              <input
                id="service-create-repository-url"
                name="repositoryUrl"
                type="url"
                value={form.repositoryUrl}
                onChange={(event) => setForm({ ...form, repositoryUrl: event.target.value })}
                placeholder="https://github.com/org/repo"
              />
            </label>
            <button className="primary-button" type="submit" disabled={saving}>
              {saving ? 'Saving…' : 'Create service'}
            </button>
          </form>
        </article>

        <article className="panel">
          <h2>Registered services</h2>
          <form className="filter-bar" onSubmit={applyFilters}>
            <label htmlFor="service-filter-search">
              Search
              <input
                id="service-filter-search"
                name="search"
                maxLength={120}
                value={draftFilters.search}
                onChange={(event) => setDraftFilters({ ...draftFilters, search: event.target.value })}
                placeholder="Name, slug, description"
              />
            </label>
            <label htmlFor="service-filter-environment">
              Environment
              <select
                id="service-filter-environment"
                name="environment"
                value={draftFilters.environment}
                onChange={(event) => setDraftFilters({ ...draftFilters, environment: event.target.value })}
              >
                <option value="">All</option>
                <option value="development">Development</option>
                <option value="staging">Staging</option>
                <option value="production">Production</option>
              </select>
            </label>
            <label htmlFor="service-filter-status">
              Health status
              <select
                id="service-filter-status"
                name="status"
                value={draftFilters.status}
                onChange={(event) => setDraftFilters({ ...draftFilters, status: event.target.value })}
              >
                <option value="">All</option>
                <option value="healthy">Healthy</option>
                <option value="degraded">Degraded</option>
                <option value="down">Down</option>
              </select>
            </label>
            <div className="filter-actions">
              <button type="submit" className="primary-button">Apply</button>
              <button type="button" className="secondary-button" onClick={resetFilters}>Reset</button>
            </div>
          </form>

          {data?.items?.length ? (
            <div className="table-list">
              {data.items.map((service) => {
                const rowBusy = Boolean(pendingById[service._id]);
                return (
                  <div className="table-row" key={service._id}>
                    <div className="row-main">
                      <div className="row-title-line">
                        <strong>{service.name}</strong>
                        <StatusBadge value={service.status} />
                      </div>
                      <p>
                        {service.environment} · Current: {service.currentVersion ?? 'None'} · Previous: {service.previousVersion ?? 'None'}
                      </p>
                      {service.description ? <small>{service.description}</small> : null}
                      {service.repositoryUrl ? (
                        <small>
                          <a
                            className="text-link"
                            href={service.repositoryUrl}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {service.repositoryUrl}
                          </a>
                        </small>
                      ) : null}
                    </div>
                    <div className="row-actions">
                      <select
                        id={`service-health-${service._id}`}
                        name={`health-${service._id}`}
                        aria-label={`Manual health status for ${service.name}`}
                        value={service.status}
                        disabled={rowBusy}
                        onChange={(event) => updateHealth(service, event.target.value)}
                      >
                        <option value="healthy">Healthy</option>
                        <option value="degraded">Degraded</option>
                        <option value="down">Down</option>
                      </select>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={rowBusy}
                        onClick={() => setDetailService(service)}
                      >
                        Details
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={rowBusy}
                        onClick={() => openEdit(service)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={rowBusy}
                        onClick={() => {
                          setDeleteError(null);
                          setDeletingService(service);
                        }}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <EmptyState
              title="No matching services"
              message="Create a service or adjust your filters."
            />
          )}

          {data ? (
            <Pagination
              page={data.page}
              limit={data.limit}
              total={data.total}
              disabled={refreshing}
              onPageChange={setPage}
            />
          ) : null}
        </article>
      </div>

      {detailService ? (
        <Modal title={`Service: ${detailService.name}`} onClose={() => setDetailService(null)}>
          <dl className="detail-grid">
            <div><dt>Slug</dt><dd className="mono">{detailService.slug}</dd></div>
            <div><dt>Environment</dt><dd>{detailService.environment}</dd></div>
            <div><dt>Health status</dt><dd><StatusBadge value={detailService.status} /></dd></div>
            <div><dt>Current version</dt><dd>{detailService.currentVersion ?? 'None'}</dd></div>
            <div><dt>Previous version</dt><dd>{detailService.previousVersion ?? 'None'}</dd></div>
            <div><dt>Updated</dt><dd>{formatLocalTimestamp(detailService.updatedAt)}</dd></div>
            <div style={{ gridColumn: '1 / -1' }}>
              <dt>Description</dt>
              <dd>{detailService.description || '—'}</dd>
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <dt>Repository URL</dt>
              <dd>
                {detailService.repositoryUrl ? (
                  <a
                    className="text-link"
                    href={detailService.repositoryUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {detailService.repositoryUrl}
                  </a>
                ) : '—'}
              </dd>
            </div>
          </dl>
        </Modal>
      ) : null}

      {editingService ? (
        <Modal title={`Edit ${editingService.name}`} onClose={() => !editSaving && setEditingService(null)}>
          {editError ? <ErrorState error={editError} /> : null}
          <form className="form-stack" onSubmit={submitEdit}>
            <label htmlFor="service-edit-name">
              Name
              <input
                id="service-edit-name"
                name="name"
                required
                maxLength={120}
                value={editForm.name}
                onChange={(event) => setEditForm({ ...editForm, name: event.target.value })}
              />
            </label>
            <label htmlFor="service-edit-description">
              Description
              <textarea
                id="service-edit-description"
                name="description"
                maxLength={1000}
                value={editForm.description}
                onChange={(event) => setEditForm({ ...editForm, description: event.target.value })}
              />
            </label>
            <label htmlFor="service-edit-environment">
              Environment
              <select
                id="service-edit-environment"
                name="environment"
                value={editForm.environment}
                onChange={(event) => setEditForm({ ...editForm, environment: event.target.value })}
              >
                <option value="development">Development</option>
                <option value="staging">Staging</option>
                <option value="production">Production</option>
              </select>
            </label>
            <label htmlFor="service-edit-repository-url">
              Repository URL (HTTP/HTTPS, optional)
              <input
                id="service-edit-repository-url"
                name="repositoryUrl"
                type="url"
                value={editForm.repositoryUrl}
                onChange={(event) => setEditForm({ ...editForm, repositoryUrl: event.target.value })}
              />
            </label>
            <div className="form-actions">
              <button
                type="button"
                className="secondary-button"
                disabled={editSaving}
                onClick={() => setEditingService(null)}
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

      {deletingService ? (
        <Modal
          title={`Delete ${deletingService.name}?`}
          onClose={() => !pendingById[deletingService._id] && setDeletingService(null)}
        >
          <p className="muted">
            This soft-deletes the service. Services with active deployments (409 DEPLOYMENT_IN_PROGRESS)
            or referencing deployments/incidents (409 SERVICE_IN_USE) cannot be deleted.
          </p>
          {deleteError ? <ErrorState error={deleteError} /> : null}
          <div className="form-actions">
            <button
              type="button"
              className="secondary-button"
              disabled={Boolean(pendingById[deletingService._id])}
              onClick={() => setDeletingService(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="danger-button"
              disabled={Boolean(pendingById[deletingService._id])}
              onClick={confirmDelete}
            >
              {pendingById[deletingService._id] ? 'Deleting…' : 'Confirm delete'}
            </button>
          </div>
        </Modal>
      ) : null}
    </section>
  );
}
