export function Pagination({ page, limit, total, disabled = false, onPageChange }) {
  const totalPages = Math.max(1, Math.ceil((total ?? 0) / Math.max(1, limit ?? 20)));
  const start = total === 0 ? 0 : (page - 1) * limit + 1;
  const end = Math.min(total ?? 0, page * limit);

  return (
    <nav className="pagination" aria-label="Pagination">
      <span className="pagination-summary">
        {total === 0 ? '0 records' : `Showing ${start}–${end} of ${total}`} · Page {page} of {totalPages}
      </span>
      <div className="pagination-actions">
        <button
          type="button"
          className="secondary-button"
          disabled={disabled || page <= 1}
          onClick={() => onPageChange(page - 1)}
        >
          Previous
        </button>
        <button
          type="button"
          className="secondary-button"
          disabled={disabled || page >= totalPages}
          onClick={() => onPageChange(page + 1)}
        >
          Next
        </button>
      </div>
    </nav>
  );
}
