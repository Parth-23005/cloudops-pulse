import { useEffect, useMemo, useRef, useState } from 'react';
import { deploymentsApi, servicesApi } from '../../api/endpoints.js';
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
const ACTIVE_STATUSES = new Set(['queued', 'building', 'deploying']);

export function DeploymentsPage() {
  const [form, setForm] = useState({
    serviceId: '',
    version: '',
    requestedOutcome: 'success',
  });
  const [formError, setFormError] = useState(null);
  const [saving, setSaving] = useState(false);

  const [draftFilters, setDraftFilters] = useState({ serviceId: '', status: '', type: '' });
  const [filters, setFilters] = useState({ serviceId: '', status: '', type: '' });
  const [page, setPage] = useState(1);

  const [mutationError, setMutationError] = useState(null);
  const [detailDeploymentId, setDetailDeploymentId] = useState(null);
  const [detailDeployment, setDetailDeployment] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(null);

  const [rollbackTarget, setRollbackTarget] = useState(null);
  const [rollbackOutcome, setRollbackOutcome] = useState('success');
  const [rollbackPending, setRollbackPending] = useState(false);
  const [rollbackError, setRollbackError] = useState(null);

  const services = useAsync(
    ({ signal }) => servicesApi.list('?page=1&limit=100', { signal }),
    [],
  );

  const query = buildQueryString({
    serviceId: filters.serviceId,
    status: filters.status,
    type: filters.type,
    page,
    limit: PAGE_LIMIT,
  });

  const deployments = useAsync(
    ({ signal }) => deploymentsApi.list(query, { signal }),
    [query],
  );

  const serviceNameMap = useMemo(() => {
    const map = new Map();
    for (const service of services.data?.items ?? []) {
      map.set(String(service._id), service.name);
    }
    return map;
  }, [services.data]);

  const hadActiveRef = useRef(false);
  const hasActive = Boolean(
    deployments.data?.items?.some((item) => ACTIVE_STATUSES.has(item.status)),
  );

  // Silent background polling while deployments are in progress (never unmounts form or modals)
  useEffect(() => {
    if (!hasActive) {
      if (hadActiveRef.current) {
        services.reload({ silent: true });
      }
      hadActiveRef.current = false;
      return undefined;
    }
    hadActiveRef.current = true;
    const timer = window.setInterval(() => {
      deployments.reload({ silent: true });
    }, 1500);
    return () => window.clearInterval(timer);
  }, [hasActive, deployments.reload, services.reload]);

  // Keep open detail modal fresh from latest polled list
  useEffect(() => {
    if (!detailDeploymentId) return;
    const match = deployments.data?.items?.find((item) => item._id === detailDeploymentId);
    if (match) setDetailDeployment(match);
  }, [detailDeploymentId, deployments.data]);

  function resolveServiceName(serviceId) {
    return serviceNameMap.get(String(serviceId)) ?? `Service ${shortId(serviceId)}`;
  }

  function applyFilters(event) {
    event.preventDefault();
    setPage(1);
    setFilters({ ...draftFilters });
  }

  function resetFilters() {
    setDraftFilters({ serviceId: '', status: '', type: '' });
    setFilters({ serviceId: '', status: '', type: '' });
    setPage(1);
  }

  async function openDetails(deployment) {
    setDetailDeploymentId(deployment._id);
    setDetailDeployment(deployment);
    setDetailError(null);
    setDetailLoading(true);
    try {
      const fresh = await deploymentsApi.get(deployment._id);
      setDetailDeployment(fresh);
    } catch (caught) {
      setDetailError(caught);
    } finally {
      setDetailLoading(false);
    }
  }

  function closeDetails() {
    setDetailDeploymentId(null);
    setDetailDeployment(null);
    setDetailError(null);
  }

  async function submitDeployment(event) {
    event.preventDefault();
    setFormError(null);
    setMutationError(null);

    if (!form.serviceId || !form.version.trim()) {
      setFormError(new Error('Service and target version are required.'));
      return;
    }

    setSaving(true);
    try {
      await deploymentsApi.create({
        serviceId: form.serviceId,
        version: form.version.trim(),
        requestedOutcome: form.requestedOutcome,
      });
      setForm({ serviceId: form.serviceId, version: '', requestedOutcome: 'success' });
      setPage(1);
      await deployments.reload({ silent: true });
    } catch (caught) {
      setFormError(caught);
    } finally {
      setSaving(false);
    }
  }

  function openRollback(deployment) {
    setRollbackTarget(deployment);
    setRollbackOutcome('success');
    setRollbackError(null);
  }

  async function submitRollback(event) {
    event.preventDefault();
    if (!rollbackTarget) return;
    setRollbackPending(true);
    setRollbackError(null);
    setMutationError(null);
    try {
      await deploymentsApi.rollback(rollbackTarget._id, {
        requestedOutcome: rollbackOutcome,
      });
      setRollbackTarget(null);
      setPage(1);
      await deployments.reload({ silent: true });
    } catch (caught) {
      setRollbackError(caught);
    } finally {
      setRollbackPending(false);
    }
  }

  if (services.loading && !services.data) return <LoadingState label="Loading deployments" />;
  if (deployments.loading && !deployments.data) return <LoadingState label="Loading deployments" />;
  if (services.error && !services.data) {
    return <ErrorState error={services.error} onRetry={() => services.reload({ silent: false })} />;
  }
  if (deployments.error && !deployments.data) {
    return <ErrorState error={deployments.error} onRetry={() => deployments.reload({ silent: false })} />;
  }

  return (
    <section>
      <div className="page-heading">
        <div>
          <p className="eyebrow">Simulated lifecycle</p>
          <h1>Deployments</h1>
        </div>
        <div className="row-actions">
          {deployments.refreshing || hasActive ? (
            <span className="refresh-indicator" role="status">
              {hasActive ? 'Simulating · auto-refreshing…' : 'Refreshing…'}
            </span>
          ) : null}
          <button
            type="button"
            className="secondary-button"
            disabled={deployments.refreshing}
            onClick={() => {
              deployments.reload({ silent: true });
              services.reload({ silent: true });
            }}
          >
            Refresh
          </button>
        </div>
      </div>

      <p className="inline-notice">
        Deployments and rollbacks in this MVP are <strong>in-process simulations</strong>. No real cloud,
        AWS, or Kubernetes commands are executed.
      </p>

      {deployments.error ? (
        <ErrorState error={deployments.error} onRetry={() => deployments.reload({ silent: true })} />
      ) : null}
      {mutationError ? <ErrorState error={mutationError} /> : null}

      <div className="feature-layout">
        <article className="panel">
          <h2>Start simulated deployment</h2>
          {formError ? <ErrorState error={formError} /> : null}
          <form className="form-stack" onSubmit={submitDeployment}>
            <label>
              Service
              <select
                required
                value={form.serviceId}
                onChange={(event) => setForm({ ...form, serviceId: event.target.value })}
              >
                <option value="">Select service</option>
                {services.data?.items?.map((service) => (
                  <option key={service._id} value={service._id}>
                    {service.name} ({service.environment})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Target version
              <input
                required
                maxLength={100}
                value={form.version}
                onChange={(event) => setForm({ ...form, version: event.target.value })}
                placeholder="v1.2.3"
              />
            </label>
            <label>
              Simulated outcome
              <select
                value={form.requestedOutcome}
                onChange={(event) => setForm({ ...form, requestedOutcome: event.target.value })}
              >
                <option value="success">Success</option>
                <option value="failure">Failure</option>
              </select>
            </label>
            <button className="primary-button" type="submit" disabled={saving}>
              {saving ? 'Starting…' : 'Start simulation'}
            </button>
          </form>
        </article>

        <article className="panel">
          <h2>Deployment history</h2>
          <form className="filter-bar" onSubmit={applyFilters}>
            <label>
              Service
              <select
                value={draftFilters.serviceId}
                onChange={(event) => setDraftFilters({ ...draftFilters, serviceId: event.target.value })}
              >
                <option value="">All services</option>
                {services.data?.items?.map((service) => (
                  <option key={service._id} value={service._id}>
                    {service.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Status
              <select
                value={draftFilters.status}
                onChange={(event) => setDraftFilters({ ...draftFilters, status: event.target.value })}
              >
                <option value="">All</option>
                <option value="queued">Queued</option>
                <option value="building">Building</option>
                <option value="deploying">Deploying</option>
                <option value="succeeded">Succeeded</option>
                <option value="failed">Failed</option>
              </select>
            </label>
            <label>
              Type
              <select
                value={draftFilters.type}
                onChange={(event) => setDraftFilters({ ...draftFilters, type: event.target.value })}
              >
                <option value="">All</option>
                <option value="standard">Standard</option>
                <option value="rollback">Rollback</option>
              </select>
            </label>
            <div className="filter-actions">
              <button type="submit" className="primary-button">Apply</button>
              <button type="button" className="secondary-button" onClick={resetFilters}>Reset</button>
            </div>
          </form>

          {deployments.data?.items?.length ? (
            <div className="table-list">
              {deployments.data.items.map((deployment) => (
                <div className="table-row" key={deployment._id}>
                  <div className="row-main">
                    <div className="row-title-line">
                      <strong>{resolveServiceName(deployment.serviceId)} · {deployment.version}</strong>
                      <StatusBadge value={deployment.status} />
                      <StatusBadge value={deployment.type} tone={deployment.type === 'rollback' ? 'info' : 'neutral'} />
                    </div>
                    <p>
                      Previous: {deployment.previousVersion ?? 'None'}
                      {deployment.rollbackOfDeploymentId
                        ? ` · Rollback of ${shortId(deployment.rollbackOfDeploymentId)}`
                        : ''}
                    </p>
                    <small>
                      Started: {formatLocalTimestamp(deployment.startedAt)}
                      {deployment.finishedAt ? ` · Finished: ${formatLocalTimestamp(deployment.finishedAt)}` : ''}
                    </small>
                    {deployment.failureReason ? (
                      <small className="failure-text">Failure reason: {deployment.failureReason}</small>
                    ) : null}
                  </div>
                  <div className="row-actions">
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => openDetails(deployment)}
                    >
                      Details
                    </button>
                    {deployment.status === 'succeeded' && deployment.previousVersion != null ? (
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={rollbackPending}
                        onClick={() => openRollback(deployment)}
                      >
                        Roll back
                      </button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState
              title="No matching deployments"
              message="Start a simulated deployment or adjust your filters."
            />
          )}

          {deployments.data ? (
            <Pagination
              page={deployments.data.page}
              limit={deployments.data.limit}
              total={deployments.data.total}
              disabled={deployments.refreshing}
              onPageChange={setPage}
            />
          ) : null}
        </article>
      </div>

      {detailDeployment ? (
        <Modal
          title={`Deployment ${detailDeployment.version}`}
          onClose={closeDetails}
        >
          {detailLoading ? <p className="muted">Refreshing details…</p> : null}
          {detailError ? <ErrorState error={detailError} /> : null}
          <dl className="detail-grid">
            <div><dt>Deployment ID</dt><dd className="mono">{detailDeployment._id}</dd></div>
            <div><dt>Service</dt><dd>{resolveServiceName(detailDeployment.serviceId)}</dd></div>
            <div><dt>Target version</dt><dd>{detailDeployment.version}</dd></div>
            <div><dt>Previous version</dt><dd>{detailDeployment.previousVersion ?? 'None'}</dd></div>
            <div><dt>Type</dt><dd>{detailDeployment.type}</dd></div>
            <div><dt>Status</dt><dd><StatusBadge value={detailDeployment.status} /></dd></div>
            <div><dt>Started</dt><dd>{formatLocalTimestamp(detailDeployment.startedAt)}</dd></div>
            <div><dt>Finished</dt><dd>{formatLocalTimestamp(detailDeployment.finishedAt)}</dd></div>
            {detailDeployment.rollbackOfDeploymentId ? (
              <div style={{ gridColumn: '1 / -1' }}>
                <dt>Rollback of deployment</dt>
                <dd className="mono">{detailDeployment.rollbackOfDeploymentId}</dd>
              </div>
            ) : null}
            {detailDeployment.failureReason ? (
              <div style={{ gridColumn: '1 / -1' }}>
                <dt>Failure reason</dt>
                <dd className="failure-text">{detailDeployment.failureReason}</dd>
              </div>
            ) : null}
          </dl>
          <h3>Stage timeline</h3>
          {detailDeployment.stageEvents?.length ? (
            <ol className="timeline">
              {detailDeployment.stageEvents.map((event, index) => (
                <li key={`${event.stage}-${event.at}-${index}`}>
                  <StatusBadge value={event.stage} />
                  <span>{event.message}</span>
                  <time dateTime={event.at}>{formatLocalTimestamp(event.at)}</time>
                </li>
              ))}
            </ol>
          ) : (
            <p className="muted">No stage events recorded.</p>
          )}
        </Modal>
      ) : null}

      {rollbackTarget ? (
        <Modal
          title="Confirm simulated rollback"
          onClose={() => !rollbackPending && setRollbackTarget(null)}
        >
          <p className="muted">
            Rolling back creates a <strong>new simulated rollback deployment record</strong>; the original
            deployment record remains unchanged.
          </p>
          <dl className="detail-grid">
            <div><dt>Service</dt><dd>{resolveServiceName(rollbackTarget.serviceId)}</dd></div>
            <div><dt>Original deployment</dt><dd className="mono">{rollbackTarget._id}</dd></div>
            <div><dt>Original version</dt><dd>{rollbackTarget.version}</dd></div>
            <div><dt>Version to restore</dt><dd><strong>{rollbackTarget.previousVersion}</strong></dd></div>
          </dl>
          {rollbackError ? <ErrorState error={rollbackError} /> : null}
          <form className="form-stack" onSubmit={submitRollback}>
            <label>
              Simulated outcome
              <select
                value={rollbackOutcome}
                onChange={(event) => setRollbackOutcome(event.target.value)}
              >
                <option value="success">Success</option>
                <option value="failure">Failure</option>
              </select>
            </label>
            <div className="form-actions">
              <button
                type="button"
                className="secondary-button"
                disabled={rollbackPending}
                onClick={() => setRollbackTarget(null)}
              >
                Cancel
              </button>
              <button type="submit" className="primary-button" disabled={rollbackPending}>
                {rollbackPending ? 'Starting rollback…' : 'Confirm rollback'}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}
    </section>
  );
}
