const ENV_LABEL = (
  import.meta.env.VITE_ENVIRONMENT_LABEL ||
  (import.meta.env.MODE === 'production' ? 'Production' : 'Development')
);

export function AppLayout({ routes, currentPath, navigate, children }) {
  function handleLinkClick(event, path) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    navigate(path);
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a
          className="brand"
          href="/"
          aria-label="CloudOps Pulse — Dashboard"
          onClick={(event) => handleLinkClick(event, '/')}
        >
          <span className="brand-mark" aria-hidden="true">CP</span>
          <span>CloudOps Pulse</span>
        </a>
        <nav aria-label="Primary navigation">
          {routes.map((route) => {
            const isActive = currentPath === route.path;
            return (
              <a
                key={route.path}
                href={route.path}
                className={isActive ? 'nav-link active' : 'nav-link'}
                aria-current={isActive ? 'page' : undefined}
                onClick={(event) => handleLinkClick(event, route.path)}
              >
                {route.label}
              </a>
            );
          })}
        </nav>
      </aside>
      <main className="main-content">
        <header className="topbar">
          <span>{ENV_LABEL}</span>
          <span className="manual-label">Simulated deployments · Manual service health</span>
        </header>
        <div className="page-content">{children}</div>
      </main>
    </div>
  );
}
