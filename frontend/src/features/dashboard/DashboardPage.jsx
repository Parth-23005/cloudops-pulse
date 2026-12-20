import { useState } from 'react';
import { dashboardApi } from '../../api/endpoints.js';
import { useAsync } from '../../hooks/useAsync.js';
import { EmptyState, ErrorState, LoadingState } from '../../components/feedback/AsyncState.jsx';
import {
  buildQueryString,
  formatLocalTimestamp,
  formatUtcTimestamp,
} from '../../utils/format.js';

function MetricCard({ label, value, caption }) {
  return (
    <article className="metric-card">
      <span>{label}</span>
      <strong>{value}</strong>
      {caption ? <small>{caption}</small> : null}
    </article>
  );
}

export function DashboardPage() {
  const [draftRange, setDraftRange] = useState({ from: '', to: '' });
  const [appliedRange, setAppliedRange] = useState({ from: '', to: '' });

  const query = buildQueryString({
    from: appliedRange.from,
    to: appliedRange.to,
  });

  const { data, error, loading, refreshing, reload } = useAsync(
    ({ signal }) => dashboardApi.summary(query, { signal }),
    [query],
  );

  function applyRange(event) {
    event.preventDefault();
    setAppliedRange({ ...draftRange });
  }

  function resetRange() {
    setDraftRange({ from: '', to: '' });
    setAppliedRange({ from: '', to: '' });
  }

  if (loading && !data) return <LoadingState label="Loading dashboard" />;
  if (error && !data) return <ErrorState error={error} onRetry={() => reload({ silent: false })} />;
  if (!data) return <EmptyState title="Dashboard unavailable" />;

  return (
    <section>
      <div className="page-heading">
        <div>
          <p className="eyebrow">Operations overview</p>
          <h1>Dashboard</h1>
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

      <article className="panel">
        <div className="panel-header">
          <h2>Deployment outcome range (UTC)</h2>
          <span className="muted" style={{ margin: 0 }}>
            Selected: {formatUtcTimestamp(data.range?.from)} → {formatUtcTimestamp(data.range?.to)}
          </span>
        </div>
        <p className="muted">
          Date-only inputs cover full UTC calendar days (00:00:00.000Z to 23:59:59.999Z, max 90 days).
          This range applies only to completed deployment outcomes.
        </p>
        <form className="filter-bar" style={{ borderBottom: 0, marginBottom: 0, paddingBottom: 0 }} onSubmit={applyRange}>
          <label htmlFor="dashboard-range-from">
            From (UTC date)
            <input
              id="dashboard-range-from"
              name="from"
              type="date"
              value={draftRange.from}
              onChange={(event) => setDraftRange({ ...draftRange, from: event.target.value })}
            />
          </label>
          <label htmlFor="dashboard-range-to">
            To (UTC date)
            <input
              id="dashboard-range-to"
              name="to"
              type="date"
              value={draftRange.to}
              onChange={(event) => setDraftRange({ ...draftRange, to: event.target.value })}
            />
          </label>
          <div className="filter-actions">
            <button type="submit" className="primary-button" disabled={refreshing}>
              Apply range
            </button>
            <button type="button" className="secondary-button" disabled={refreshing} onClick={resetRange}>
              Default 30d
            </button>
          </div>
        </form>
      </article>

      <div className="metric-grid">
        <MetricCard
          label="Services"
          value={data.services.total}
          caption="Current snapshot (excludes deleted)"
        />
        <MetricCard
          label="Healthy services"
          value={data.services.byStatus.healthy}
          caption={`${data.services.byStatus.degraded} degraded · ${data.services.byStatus.down} down`}
        />
        <MetricCard
          label="Active incidents"
          value={data.incidents.activeTotal}
          caption="Current snapshot (open & acknowledged)"
        />
        <MetricCard
          label="Completed deployments"
          value={data.deployments.total}
          caption={`${data.deployments.byOutcome.succeeded} succeeded · ${data.deployments.byOutcome.failed} failed`}
        />
      </div>

      <div className="dashboard-grid">
        <article className="panel">
          <h2>Service health</h2>
          <p className="muted">Current snapshot · manually maintained status</p>
          <div className="count-grid">
            <div><span>Healthy</span><strong>{data.services.byStatus.healthy}</strong></div>
            <div><span>Degraded</span><strong>{data.services.byStatus.degraded}</strong></div>
            <div><span>Down</span><strong>{data.services.byStatus.down}</strong></div>
          </div>
        </article>
        <article className="panel">
          <h2>Active incidents by severity</h2>
          <p className="muted">Current snapshot · excludes resolved incidents</p>
          <div className="count-grid">
            {Object.entries(data.incidents.activeBySeverity).map(([severity, count]) => (
              <div key={severity}><span>{severity}</span><strong>{count}</strong></div>
            ))}
          </div>
        </article>
      </div>

      <article className="panel">
        <h2>Deployment outcomes</h2>
        <p className="muted">
          Completed deployments (standard and simulated rollbacks) by finish time in the selected UTC range
        </p>
        <div className="count-grid">
          <div><span>Total completed</span><strong>{data.deployments.total}</strong></div>
          <div><span>Succeeded</span><strong>{data.deployments.byOutcome.succeeded}</strong></div>
          <div><span>Failed</span><strong>{data.deployments.byOutcome.failed}</strong></div>
        </div>
      </article>

      <article className="panel">
        <h2>Recent activity</h2>
        <p className="muted">Latest 10 global events (not restricted to the selected date range)</p>
        {data.recentActivity?.length ? (
          <div className="activity-list">
            {data.recentActivity.map((event) => (
              <div className="activity-row" key={event.eventId}>
                <div className="row-main">
                  <strong>{event.summary}</strong>
                  <p>{event.entityType} · {event.action}</p>
                </div>
                <time dateTime={event.occurredAt}>{formatLocalTimestamp(event.occurredAt)}</time>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState title="No recent activity" message="Domain changes will appear here." />
        )}
      </article>
    </section>
  );
}
