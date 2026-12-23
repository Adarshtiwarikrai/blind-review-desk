import { useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { useProjects } from '../../api/hooks/projects';
import type { Project } from '../../api/types';
import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { PageHeading } from '../../components/PageHeading';
import { Pagination } from '../../components/Pagination';
import { useToast } from '../../components/Toast';
import { usePageTitle } from '../../components/usePageTitle';
import { CreateProjectDialog } from './CreateProjectDialog';
import { ROLE_LABEL, STATUS_LABEL, STATUS_TONE, totalItems } from './labels';
import styles from './ProjectsPage.module.css';

export function ProjectsPage() {
  usePageTitle('Projects');
  const projects = useProjects();
  const navigate = useNavigate();
  const showToast = useToast();
  const [creating, setCreating] = useState(false);

  function onCreated(project: Project) {
    setCreating(false);
    showToast({ tone: 'success', message: `Project “${project.name}” created.` });
    navigate(`/projects/${project.id}`);
  }

  const newProjectButton = (
    <Button variant="primary" onClick={() => setCreating(true)}>
      New project
    </Button>
  );

  return (
    <div className={styles.page}>
      <PageHeading
        description="Review projects you belong to, newest first."
        actions={newProjectButton}
      >
        Projects
      </PageHeading>
      <ProjectList
        projects={projects}
        emptyAction={<Button onClick={() => setCreating(true)}>Create your first project</Button>}
      />
      <CreateProjectDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={onCreated}
      />
    </div>
  );
}

interface ProjectListProps {
  projects: ReturnType<typeof useProjects>;
  emptyAction: ReactNode;
}

function ProjectList({ projects, emptyAction }: ProjectListProps) {
  const { data } = projects;
  if (data === undefined) {
    if (projects.isPending) return <LoadingState label="Loading projects…" />;
    return (
      <ErrorState
        title="Could not load the projects"
        error={projects.error}
        onRetry={() => void projects.refetch()}
        retrying={projects.isFetching}
      />
    );
  }

  const items = data.pages.flatMap((page) => page.items);
  if (items.length === 0) {
    return (
      <EmptyState
        title="No projects yet"
        description="You are not a member of any project. Create one, or ask a project owner to add you."
        action={emptyAction}
      />
    );
  }

  return (
    <>
      <ul className={styles.list} aria-label="Projects">
        {items.map((project) => (
          <li key={project.id}>
            <ProjectCard project={project} />
          </li>
        ))}
      </ul>
      <Pagination
        count={items.length}
        noun={['project', 'projects']}
        hasMore={projects.hasNextPage}
        loadingMore={projects.isFetchingNextPage}
        loadMoreError={projects.isFetchNextPageError ? projects.error : undefined}
        onLoadMore={() => void projects.fetchNextPage()}
      />
    </>
  );
}

function ProjectCard({ project }: { project: Project }) {
  const total = totalItems(project);

  return (
    <article className={styles.card}>
      <div className={styles.cardHeader}>
        <h2 className={styles.name}>
          <Link to={`/projects/${project.id}`}>{project.name}</Link>
        </h2>
        <Badge tone={STATUS_TONE[project.status]}>{STATUS_LABEL[project.status]}</Badge>
      </div>
      {project.description !== '' && <p className={styles.description}>{project.description}</p>}
      <p className={styles.meta}>
        <span>{project.my_role ? ROLE_LABEL[project.my_role] : 'Admin access'}</span>
        <span aria-hidden="true">·</span>
        <span>
          {total} {total === 1 ? 'item' : 'items'}
        </span>
        {project.item_counts.needs_adjudication > 0 && (
          <>
            <span aria-hidden="true">·</span>
            <span>{project.item_counts.needs_adjudication} awaiting adjudication</span>
          </>
        )}
      </p>
    </article>
  );
}
