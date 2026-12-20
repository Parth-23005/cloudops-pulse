export function LoadingState({ label = 'Loading' }) {
  return <div className="state-panel" role="status">{label}...</div>;
}

export function EmptyState({ title = 'Nothing found', message }) {
  return (
    <div className="state-panel">
      <strong>{title}</strong>
      {message ? <p>{message}</p> : null}
    </div>
  );
}

export function ErrorState({ error, onRetry }) {
  const details = Array.isArray(error?.details) ? error.details : [];
  return (
    <div className="state-panel error" role="alert">
      <strong>{error?.message ?? 'Something went wrong'}</strong>
      {error?.code ? <p className="error-code">{error.code}</p> : null}
      {details.length > 0 ? (
        <ul className="error-details">
          {details.map((detail, index) => (
            <li key={`${detail.part ?? 'field'}-${detail.field ?? index}-${index}`}>
              {detail.field ? <strong>{detail.field}: </strong> : null}
              {detail.message}
            </li>
          ))}
        </ul>
      ) : null}
      {onRetry ? (
        <button type="button" className="secondary-button" onClick={onRetry}>
          Try again
        </button>
      ) : null}
    </div>
  );
}
