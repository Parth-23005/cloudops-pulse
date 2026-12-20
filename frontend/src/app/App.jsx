import { useEffect, useState } from 'react';
import { AppLayout } from '../components/layout/AppLayout.jsx';
import { ErrorBoundary } from '../components/feedback/ErrorBoundary.jsx';
import { DashboardPage } from '../features/dashboard/DashboardPage.jsx';
import { ServicesPage } from '../features/services/ServicesPage.jsx';
import { DeploymentsPage } from '../features/deployments/DeploymentsPage.jsx';
import { IncidentsPage } from '../features/incidents/IncidentsPage.jsx';
import { ActivityPage } from '../features/activity/ActivityPage.jsx';

const routes = [
  { path: '/', label: 'Dashboard' },
  { path: '/services', label: 'Services' },
  { path: '/deployments', label: 'Deployments' },
  { path: '/incidents', label: 'Incidents' },
  { path: '/activity', label: 'Activity' },
];

export function navigate(path) {
  window.history.pushState({}, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

function NotFoundPage({ path }) {
  return (
    <section>
      <div className="page-heading">
        <div>
          <p className="eyebrow">404</p>
          <h1>Page not found</h1>
        </div>
      </div>
      <div className="state-panel">
        <strong>No page matches <code>{path}</code>.</strong>
        <p>Use the navigation menu to return to an available section.</p>
        <button type="button" className="secondary-button" onClick={() => navigate('/')}>
          Go to Dashboard
        </button>
      </div>
    </section>
  );
}

function FeaturePage({ path }) {
  if (path === '/') return <DashboardPage />;
  if (path === '/services' || path.startsWith('/services/')) return <ServicesPage />;
  if (path === '/deployments' || path.startsWith('/deployments/')) return <DeploymentsPage />;
  if (path === '/incidents' || path.startsWith('/incidents/')) return <IncidentsPage />;
  if (path === '/activity' || path.startsWith('/activity/')) return <ActivityPage />;
  return <NotFoundPage path={path} />;
}

export function App() {
  const [path, setPath] = useState(window.location.pathname);

  useEffect(() => {
    const handleLocationChange = () => setPath(window.location.pathname);
    window.addEventListener('popstate', handleLocationChange);
    return () => window.removeEventListener('popstate', handleLocationChange);
  }, []);

  const route = routes.find((item) =>
    item.path === '/' ? path === '/' : path === item.path || path.startsWith(`${item.path}/`),
  );

  return (
    <AppLayout routes={routes} currentPath={route?.path ?? ''} navigate={navigate}>
      <ErrorBoundary>
        <FeaturePage path={path} />
      </ErrorBoundary>
    </AppLayout>
  );
}
