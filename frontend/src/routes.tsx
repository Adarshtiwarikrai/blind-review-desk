import { Navigate, type RouteObject } from 'react-router-dom';

import { AppShell } from './components/AppShell';
import { NotFoundPage } from './components/NotFoundPage';
import { AccountMenu } from './features/auth/AccountMenu';
import { LoginPage } from './features/auth/LoginPage';
import { RequireAuth } from './features/auth/RequireAuth';

const navigation = [{ to: '/projects', label: 'Projects' }];

export const routes: RouteObject[] = [
  { path: '/login', element: <LoginPage /> },
  {
    element: <RequireAuth />,
    children: [
      {
        element: <AppShell navigation={navigation} account={<AccountMenu />} />,
        children: [
          { index: true, element: <Navigate to="/projects" replace /> },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
];
