import { useState } from 'react';
import { activityApi } from '../../api/endpoints.js';
import { useAsync } from '../../hooks/useAsync.js';
import { EmptyState, ErrorState, LoadingState } from '../../components/feedback/AsyncState.jsx';
import { StatusBadge } from '../../components/common/StatusBadge.jsx';
import { Pagination } from '../../components/common/Pagination.jsx';
import {
  buildQueryString,
  formatLocalTimestamp,
  formatUtcTimestamp,
  shortId,
} from '../../utils/format.js';

const PAGE_LIMIT = 20;

const emptyFilters = {
  entityType: '',
  entityId: '',
  action: '',
  from: '',
  to: '',
};

export function ActivityPage() {
  const [draftFilters, setDraftFilters] = useState(emptyFilters);
  const [filters, setFilters] = useState(emptyFilters);
  const [page, setPage] = useState(1);

  const query = buildQueryString({
    entityType: filters.entityType,
    entityId: filters.entityId.trim(),
    action: filters.action.trim(),
    from: filters.from,
    to: filters.to,
    page,
    limit: PAGE_LIMIT,
  });

  const { data, error, loading, refreshing, reload } = useAsync(
    ({ signal }) => activityApi.list(query, { signal }),
    [query],
  );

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

  if (loading && !data) return <LoadingState label="Loading activity" />;
  if (error && !data) return <ErrorState error={error} onRetry={() => reload({ silent: false })} />;

  const browserTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'local';

  return (
    <section>
      <div className="page-heading">
        <div>
          <p className="eyebrow">Audit history</p>
          <h1>Activity</h1>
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
        <p className="muted">
          Timestamps shown in your local timezone ({browserTimeZone}). Date filters match UTC timestamps.
        </p>
        <form className="filter-bar" onSubmit={applyFilters}>
          <label>
            Entity type
            <select
              value={draftFilters.entityType}
              onChange={(event) => setDraftFilters({ ...draftFilters, entityType: event.target.value })}
            >
              <option value="">All</option>
              <option value="service">Service</option>
              <option value="deployment">Deployment</option>
              <option value="incident">Incident</option>
            </select>
          </label>
          <label>
            Entity ID
            <input
              maxLength={24}
              value={draftFilters.entityId}
              onChange={(event) => setDraftFilters({ ...draftFilters, entityId: event.target.value })}
              placeholder="24-char ObjectId"
            />
          </label>
          <label>
            Action
            <input
              maxLength={100}
              value={draftFilters.action}
              onChange={(event) => setDraftFilters({ ...draftFilters, action: event.target.value })}
              placeholder="e.g. service.created"
            />
          </label>
          <label>
            From (UTC date)
            <input
              type="date"
              value={draftFilters.from}
              onChange={(event) => setDraftFilters({ ...draftFilters, from: event.target.value })}
            />
          </label>
          <label>
            To (UTC date)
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

        {data?.items?.length ? (
          <div className="activity-list">
            {data.items.map((event) => (
              <div className="activity-row" key={event.eventId}>
                <div className="row-main">
                  <div className="row-title-line">
                    <strong>{event.summary}</strong>
                    <StatusBadge value={event.entityType} tone="neutral" />
                  </div>
                  <p>
                    {event.action} · Entity: <span className="mono">{shortId(event.entityId)}</span>
                  </p>
                </div>
                <time
                  dateTime={event.occurredAt}
                  title={formatUtcTimestamp(event.occurredAt)}
                >
                  {formatLocalTimestamp(event.occurredAt)}
                </time>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState
            title="No matching activity"
            message="Domain changes will appear here once recorded."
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
    </section>
  );
}
