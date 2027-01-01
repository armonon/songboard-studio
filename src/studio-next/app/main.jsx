import { StrictMode, Suspense, lazy } from 'react';
import ReactDOM from 'react-dom/client';
import { createBrowserRouter, Navigate, Outlet, RouterProvider, Link } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { ThemeProvider } from '../../context/ThemeContext';
import { StudioAppStatus } from '../../pwa/StudioPwaUi';
import { HOME, STUDIO_ROUTES, REDIRECTS } from './routes.js';
import About from './About.jsx';
import Crash from './Crash.jsx';
import Gate from './beta/Gate.jsx';
import '../../fonts.css';
import '../../styles.css';
import '../../styles-refresh.css';
import '../../styles-theme.css';
import './app.css';

function Shell() {
  return (
    <div className="site-shell">
      <StudioAppStatus />
      <main id="main-content" tabIndex={-1}>
        <Suspense fallback={<p className="studio-app-wait">Loading</p>}>
          <Outlet />
        </Suspense>
      </main>
      {/* In the beta the first screen, the Library and the notice before it have this link. */}
      {!import.meta.env.VITE_STUDIO_BETA && (
        <footer className="studio-app-foot">
          <Link to="/about">About and source code</Link>
        </footer>
      )}
    </div>
  );
}

const pages = Object.entries(STUDIO_ROUTES).map(([path, load]) => {
  const Page = lazy(load);
  // Only the online beta asks about the browser first (vite.config.studio.js, STUDIO_BETA=1).
  const beta = import.meta.env.VITE_STUDIO_BETA;
  return {
    path,
    errorElement: <Crash />,
    element: beta ? (
      <Gate>
        <Page />
      </Gate>
    ) : (
      <Page />
    ),
  };
});

const router = createBrowserRouter([
  {
    element: <Shell />,
    errorElement: <Crash />,
    children: [
      ...pages,
      { path: '/about', element: <About />, errorElement: <Crash /> },
      ...Object.entries(REDIRECTS).map(([path, to]) => ({
        path,
        element: <Navigate to={to} replace />,
      })),
      { path: '*', element: <Navigate to={HOME} replace /> },
    ],
  },
]);

ReactDOM.createRoot(document.getElementById('root')).render(
  <StrictMode>
    <HelmetProvider>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </HelmetProvider>
  </StrictMode>
);
