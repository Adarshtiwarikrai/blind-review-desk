import { Link, NavLink, Outlet, useOutletContext, useParams } from 'react-router-dom';

import { isApiError } from '../../api/errors';
import { useProject } from '../../api/hooks/projects';
import type { Project } from '../../api/types';
import { Badge } from '../../components/Badge';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { NotFoundPage } from '../../components/NotFoundPage';
import { PageHeading } from '../../components/PageHeading';
import { usePageTitle } from '../../components/usePageTitle';
import { useCurrentUser } from '../auth/CurrentUser';
import { canReview } from '../review/access';
import { canBrowseItems, canManage } from './access';
import { ROLE_LABEL, STATUS_LABEL, STATUS_TONE } from './labels';
import styles from './ProjectLayout.module.css';

interface ProjectSection {
  /** Path below `/projects/:projectId`; empty for the overview. */
  path: string;
  label: string;
}

function sectionsFor(manages: boolean, browsesItems: boolean, reviews: boolean): ProjectSection[] {
  return [
    { path: '', label: 'Overview' },
    ...(reviews ? [{ path: 'review', label: 'Review' }] : []),
    { path: 'rubric', label: 'Rubric' },
    ...(browsesItems ? [{ path: 'items', label: 'Items' }] : []),
    { path: 'members', label: 'Members' },
    ...(manages
      ? [
          { path: 'imports', label: 'Import' },
          { path: 'settings', label: 'Settings' },
        ]
      : []),
  ];
}

/** The project of the enclosing `ProjectLayout`. */
export function useProjectContext(): Project {
  return useOutletContext<Project>();
}

/** Route `/projects/:projectId`: validates the id, then renders the project frame. */
export function ProjectLayout() {
  const { projectId } = useParams();
  const id = Number(projectId);
  if (!Number.isSafeInteger(id) || id <= 0) return <NotFoundPage />;
  return <ProjectFrame projectId={id} />;
}

function ProjectFrame({ projectId }: { projectId: number }) {
  const project = useProject(projectId);
  const user = useCurrentUser();
  usePageTitle(project.data?.name ?? 'Project');

  if (project.isPending) return <LoadingState label="Loading project…" />;
  if (project.isError) {
    // The API answers 404 both for a missing project and for one the caller is not a member of.
    if (isApiError(project.error) && project.error.status === 404) {
      return (
        <div className={styles.page}>
          <PageHeading>Project not found</PageHeading>
          <EmptyState
            title="This project is not available"
            description="It does not exist, or you are not a member of it."
            action={<Link to="/projects">Back to projects</Link>}
          />
        </div>
      );
    }
    return (
      <ErrorState
        title="Could not load the project"
        error={project.error}
        onRetry={() => void project.refetch()}
        retrying={project.isFetching}
      />
    );
  }

  const { data } = project;
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <Link className={styles.back} to="/projects">
          <span aria-hidden="true">←</span> All projects
        </Link>
        <PageHeading>{data.name}</PageHeading>
        <p className={styles.meta}>
          <Badge tone={STATUS_TONE[data.status]}>{STATUS_LABEL[data.status]}</Badge>
          <span>Your role: {data.my_role ? ROLE_LABEL[data.my_role] : 'Admin (not a member)'}</span>
        </p>
      </header>
      <nav aria-label="Project">
        <ul className={styles.tabs}>
          {sectionsFor(canManage(data, user), canBrowseItems(data, user), canReview(data)).map(
            (section) => (
              <li key={section.path}>
                <NavLink className={styles.tab} to={section.path} end={section.path === ''}>
                  {section.label}
                </NavLink>
              </li>
            ),
          )}
        </ul>
      </nav>
      <Outlet context={data} />
    </div>
  );
}
