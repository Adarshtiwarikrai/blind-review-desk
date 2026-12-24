import { Link } from 'react-router-dom';

import { useQueueSummary } from '../../api/hooks/queue';
import type { Project } from '../../api/types';
import { Alert } from '../../components/Alert';
import { Button, buttonClassName } from '../../components/Button';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { PageHeading } from '../../components/PageHeading';
import { ROLE_LABEL } from '../projects/labels';
import { useProjectContext } from '../projects/ProjectLayout';
import { canReview } from './access';
import { ReviewHistory } from './ReviewHistory';
import styles from './ReviewHomePage.module.css';

/** Where a reviewer starts: what is waiting for them, and the way into the workspace. */
export function ReviewHomePage() {
  const project = useProjectContext();

  return (
    <section className={styles.page}>
      <PageHeading
        level={2}
        description="Claim one item at a time, score it against the rubric and submit it."
      >
        Review
      </PageHeading>
      {canReview(project) ? <ReviewerHome project={project} /> : <NotAReviewer project={project} />}
    </section>
  );
}

/** Nothing is requested for someone the API would refuse: the page says why instead. */
function NotAReviewer({ project }: { project: Project }) {
  return (
    <Alert tone="info">
      Only reviewers of this project are handed items.{' '}
      {project.my_role
        ? `Your role here is ${ROLE_LABEL[project.my_role].toLowerCase()}.`
        : 'You are not a member of it.'}
    </Alert>
  );
}

function ReviewerHome({ project }: { project: Project }) {
  if (project.status === 'draft') {
    return (
      <Alert tone="info">
        This project has not been published yet, so there is nothing to review. An owner has to
        publish it first.
      </Alert>
    );
  }
  return (
    <>
      {project.status === 'archived' && (
        <Alert tone="info">This project is archived. No more items are handed out.</Alert>
      )}
      <Queue project={project} />
      <ReviewHistory project={project} />
    </>
  );
}

function Queue({ project }: { project: Project }) {
  const summary = useQueueSummary(project.id, true);

  if (summary.data === undefined) {
    if (summary.isPending) return <LoadingState label="Loading your queue…" />;
    return (
      <ErrorState
        title="Could not load your queue"
        error={summary.error}
        onRetry={() => void summary.refetch()}
        retrying={summary.isFetching}
      />
    );
  }

  const { available_to_me, skipped_by_me, submitted_by_me, active_assignment_id } = summary.data;
  const inProgress = active_assignment_id !== null;
  const open = project.status === 'active';
  // Everything a claim could still hand out is something this reviewer skipped before.
  const onlySkippedLeft = available_to_me > 0 && skipped_by_me === available_to_me;

  return (
    <div className={styles.queue}>
      <dl className={styles.stats} aria-label="Your queue">
        <div className={styles.stat}>
          <dt>Waiting for you</dt>
          <dd>{available_to_me}</dd>
        </div>
        <div className={styles.stat}>
          <dt>Submitted by you</dt>
          <dd>{submitted_by_me}</dd>
        </div>
      </dl>

      {open && inProgress && (
        <div className={styles.start}>
          <p>You have an item in progress. Its draft is saved.</p>
          <Link className={buttonClassName('primary')} to="work">
            Resume review
          </Link>
        </div>
      )}
      {open && !inProgress && available_to_me > 0 && !onlySkippedLeft && (
        <div className={styles.start}>
          <p>
            Each item is yours for {project.lease_minutes} minutes once you start, and the time is
            extended while you keep the page open.
          </p>
          <Link className={buttonClassName('primary')} to="work">
            Start reviewing
          </Link>
        </div>
      )}
      {open && !inProgress && onlySkippedLeft && (
        <div className={styles.start}>
          <p>
            {skipped_by_me === 1
              ? 'The only item left for you is one you skipped earlier.'
              : `The only items left for you are ${skipped_by_me} you skipped earlier.`}{' '}
            Review {skipped_by_me === 1 ? 'it' : 'them'} now, or leave{' '}
            {skipped_by_me === 1 ? 'it' : 'them'} for another reviewer.
          </p>
          <Link className={buttonClassName('primary')} to="work">
            Review skipped {skipped_by_me === 1 ? 'item' : 'items'}
          </Link>
        </div>
      )}
      {open && !inProgress && available_to_me === 0 && (
        <EmptyState
          title="Nothing to review right now"
          description="Every item open to you is already reviewed or being reviewed. Items return to the queue when another reviewer skips one or runs out of time."
          action={
            <Button onClick={() => void summary.refetch()} loading={summary.isFetching}>
              Check again
            </Button>
          }
        />
      )}
    </div>
  );
}
