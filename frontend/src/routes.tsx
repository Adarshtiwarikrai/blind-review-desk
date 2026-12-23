import type { RouteObject } from 'react-router-dom';

import { ScaffoldHome } from './components/ScaffoldHome';
import { LoginPage } from './features/auth/LoginPage';
import { RequireAuth } from './features/auth/RequireAuth';

export const routes: RouteObject[] = [
  { path: '/login', element: <LoginPage /> },
  {
    element: <RequireAuth />,
    children: [{ path: '*', element: <ScaffoldHome /> }],
  },
];
