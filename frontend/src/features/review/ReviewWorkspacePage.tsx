import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';

import { useCurrentAssignment } from '../../api/hooks/assignments';
import type { Project } from '../../api/types';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { PageHeading } from '../../components/PageHeading';
import { useProjectContext } from '../projects/ProjectLayout';
import { canReview } from './access';
import { Workspace } from './Workspace';
import styles from './Workspace.module.css';

/** Route `review/work`: claims the reviewer's next item and opens it in the workspace. */
export function ReviewWorkspacePage() {
  const project = useProjectContext();

  // Nothing is claimed for someone the API would refuse; the page says why instead.
  if (!canReview(project) || project.status !== 'active') {
    return (
      <section className={styles.page}>
        <PageHeading level={2}>Review an item</PageHeading>
        <Alert tone="info">
          {canReview(project)
            ? 'Items are handed out only while a project is active.'
            : 'Only reviewers of this project are handed items.'}{' '}
          <Link to={queuePath(project)}>Back to the review page</Link>
        </Alert>
      </section>
    );
  }
  return <ClaimedItem project={project} />;
}

function queuePath(project: Project): string {
  return `/projects/${project.id}/review`;
}

function ClaimedItem({ project }: { project: Project }) {
  const claim = useCurrentAssignment(project.id, true);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const assignment = claim.data;

  // What the page shows changes without a navigation (next item, empty queue). If that took
  // away the control that had focus, focus goes to the heading, which names the new state.
  const view =
    assignment === undefined
      ? claim.isPending
        ? 'loading'
        : 'error'
      : assignment === null
        ? 'empty'
        : `item-${assignment.item.id}`;
  const shownView = useRef(view);
  useEffect(() => {
    if (shownView.current === view) return;
    shownView.current = view;
    if (document.activeElement === null || document.activeElement === document.body) {
      headingRef.current?.focus();
    }
  }, [view]);

  return (
    <section className={styles.page}>
      <PageHeading
        ref={headingRef}
        level={2}
        actions={<Link to={queuePath(project)}>Back to your queue</Link>}
      >
        {assignment
          ? `Item ${assignment.item.external_id}`
          : assignment === null
            ? 'No more items'
            : 'Review an item'}
      </PageHeading>

      {assignment === undefined ? (
        claim.isPending ? (
          <LoadingState label="Finding your next item…" />
        ) : (
          <ErrorState
            title="Could not get an item"
            error={claim.error}
            onRetry={() => void claim.refetch()}
            retrying={claim.isFetching}
          />
        )
      ) : assignment === null ? (
        <EmptyState
          title="Nothing left to review"
          description="Every item open to you is already reviewed or being reviewed. Items return to the queue when a reviewer skips one or runs out of time."
          action={
            <Button onClick={() => void claim.refetch()} loading={claim.isFetching}>
              Check again
            </Button>
          }
        />
      ) : (
        <Workspace key={assignment.item.id} project={project} assignment={assignment} />
      )}
    </section>
  );
}
