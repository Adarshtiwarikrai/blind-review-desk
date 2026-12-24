import { Navigate, type RouteObject } from 'react-router-dom';

import { AppShell } from './components/AppShell';
import { NotFoundPage } from './components/NotFoundPage';
import { AccountMenu } from './features/auth/AccountMenu';
import { LoginPage } from './features/auth/LoginPage';
import { RequireAuth } from './features/auth/RequireAuth';
import { ImportsPage } from './features/imports/ImportsPage';
import { ItemsPage } from './features/projects/items/ItemsPage';
import { MembersPage } from './features/members/MembersPage';
import { ProjectLayout } from './features/projects/ProjectLayout';
import { ProjectOverviewPage } from './features/projects/ProjectOverviewPage';
import { ProjectSettingsPage } from './features/projects/ProjectSettingsPage';
import { ProjectsPage } from './features/projects/ProjectsPage';
import { ReviewDetailPage } from './features/review/ReviewDetailPage';
import { ReviewHomePage } from './features/review/ReviewHomePage';
import { ReviewWorkspacePage } from './features/review/ReviewWorkspacePage';
import { RubricPage } from './features/rubric/RubricPage';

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
          { path: 'projects', element: <ProjectsPage /> },
          {
            path: 'projects/:projectId',
            element: <ProjectLayout />,
            children: [
              { index: true, element: <ProjectOverviewPage /> },
              { path: 'review', element: <ReviewHomePage /> },
              { path: 'review/work', element: <ReviewWorkspacePage /> },
              { path: 'review/history/:assignmentId', element: <ReviewDetailPage /> },
              { path: 'rubric', element: <RubricPage /> },
              { path: 'items', element: <ItemsPage /> },
              { path: 'imports', element: <ImportsPage /> },
              { path: 'members', element: <MembersPage /> },
              { path: 'settings', element: <ProjectSettingsPage /> },
            ],
          },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
];
