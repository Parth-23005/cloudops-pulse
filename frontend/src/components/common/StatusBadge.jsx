export function StatusBadge({ value, tone }) {
  const normalized = String(value ?? 'unknown').toLowerCase();
  const statusTone = tone ?? (
    ['healthy', 'succeeded', 'resolved'].includes(normalized)
      ? 'success'
      : ['down', 'failed', 'critical'].includes(normalized)
        ? 'danger'
        : ['degraded', 'acknowledged', 'high', 'open'].includes(normalized)
          ? 'warning'
          : ['queued', 'building', 'deploying', 'rollback', 'medium'].includes(normalized)
            ? 'info'
            : 'neutral'
  );

  return (
    <span className={`status-badge ${statusTone}`}>
      {normalized}
    </span>
  );
}
