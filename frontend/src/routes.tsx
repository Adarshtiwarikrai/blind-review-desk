import { Navigate, type RouteObject } from 'react-router-dom';

import { lazyPage } from './components/lazyPage';
import { NotFoundPage } from './components/NotFoundPage';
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
import { RubricPage } from './features/rubric/RubricPage';
import { SignedInShell } from './features/users/SignedInShell';
import { UsersPage } from './features/users/UsersPage';

// The review workspace is the largest screen and only reviewers open it, so it is fetched on
// demand and kept out of the first load.
const ReviewWorkspacePage = lazyPage(
  async () => ({
    default: (await import('./features/review/ReviewWorkspacePage')).ReviewWorkspacePage,
  }),
  'Loading the review workspace…',
);

export const routes: RouteObject[] = [
  { path: '/login', element: <LoginPage /> },
  {
    element: <RequireAuth />,
    children: [
      {
        element: <SignedInShell />,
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
          { path: 'users', element: <UsersPage /> },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
];
