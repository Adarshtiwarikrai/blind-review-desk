import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';

import { assignmentKeys, useCurrentAssignment } from '../../api/hooks/assignments';
import type { Assignment, Project } from '../../api/types';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { PageHeading } from '../../components/PageHeading';
import { useToast } from '../../components/Toast';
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
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const showToast = useToast();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const assignment = claim.data;

  function onSubmitted(submitted: Assignment) {
    showToast({ tone: 'success', message: `Review of ${submitted.item.external_id} submitted.` });
    // Forget the finished assignment and claim the next item; the page shows it is loading.
    void queryClient.resetQueries({ queryKey: assignmentKeys.current(project.id) });
  }

  function onSkipped(skipped: Assignment) {
    showToast({
      tone: 'success',
      message: `Item ${skipped.item.external_id} went back to the queue.`,
    });
    // Not straight on to "the next item": the queue offers the best open item first, and that
    // is very likely the one just given back.
    navigate(queuePath(project));
  }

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
      {/* The heading may already have focus when an item arrives, and a change of its text is
          not read out; this says it. The region exists before its first message. */}
      <p className="visually-hidden" role="status">
        {assignment ? `Item ${assignment.item.external_id} is ready to review.` : ''}
      </p>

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
        <Workspace
          key={assignment.item.id}
          project={project}
          assignment={assignment}
          onSubmitted={onSubmitted}
          onSkipped={onSkipped}
        />
      )}
    </section>
  );
}
