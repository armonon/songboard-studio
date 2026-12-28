// The route's page: /studio/next/*.
import { useLocation, useNavigate } from 'react-router-dom';
import { App } from './App.jsx';

const BASE = '/studio/next';

export default function NextApp() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  return <App path={pathname.slice(BASE.length) || '/'} go={(to) => navigate(BASE + to)} />;
}
