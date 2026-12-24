import { Link, useParams } from 'react-router-dom';

import { isApiError } from '../../api/errors';
import { useAssignment } from '../../api/hooks/assignments';
import type { Assignment, Project } from '../../api/types';
import { Alert } from '../../components/Alert';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { formatDateTime } from '../../components/format';
import { LoadingState } from '../../components/LoadingState';
import { PageHeading } from '../../components/PageHeading';
import { ROLE_LABEL } from '../projects/labels';
import { useProjectContext } from '../projects/ProjectLayout';
import { canReview } from './access';
import { serverDraft } from './draft';
import { ItemPane } from './ItemPane';
import styles from './ReviewDetailPage.module.css';
import { ScoreList } from './ScoreList';

const queuePath = (project: Project) => `/projects/${project.id}/review`;

/** One review the reviewer submitted, to read: the item, and the scores they gave it. */
export function ReviewDetailPage() {
  const project = useProjectContext();
  const { assignmentId } = useParams();
  const id = Number(assignmentId);
  const back = <Link to={queuePath(project)}>Back to your queue</Link>;

  if (!canReview(project)) {
    return (
      <section className={styles.page}>
        <PageHeading level={2}>Your review</PageHeading>
        <Alert tone="info">
          Only reviewers of this project have reviews here.{' '}
          {project.my_role
            ? `Your role here is ${ROLE_LABEL[project.my_role].toLowerCase()}.`
            : 'You are not a member of it.'}
        </Alert>
      </section>
    );
  }
  if (!Number.isSafeInteger(id) || id < 1) {
    return (
      <section className={styles.page}>
        <PageHeading level={2} actions={back}>
          Your review
        </PageHeading>
        <ReviewNotFound />
      </section>
    );
  }
  return <Review project={project} assignmentId={id} />;
}

function ReviewNotFound() {
  return (
    <EmptyState
      title="No such review"
      description="There is no review of yours with this address. It may belong to another reviewer."
    />
  );
}

function Review({ project, assignmentId }: { project: Project; assignmentId: number }) {
  const review = useAssignment(assignmentId);
  const assignment = review.data?.project_id === project.id ? review.data : undefined;
  const missing =
    (isApiError(review.error) && review.error.status === 404) ||
    (review.data !== undefined && assignment === undefined);

  return (
    <section className={styles.page}>
      <PageHeading level={2} actions={<Link to={queuePath(project)}>Back to your queue</Link>}>
        {assignment ? `Your review of ${assignment.item.external_id}` : 'Your review'}
      </PageHeading>
      {assignment !== undefined ? (
        <Submitted project={project} assignment={assignment} />
      ) : missing ? (
        <ReviewNotFound />
      ) : review.isPending ? (
        <LoadingState label="Loading your review…" />
      ) : (
        <ErrorState
          title="Could not load your review"
          error={review.error}
          onRetry={() => void review.refetch()}
          retrying={review.isFetching}
        />
      )}
    </section>
  );
}

function Submitted({ project, assignment }: { project: Project; assignment: Assignment }) {
  if (assignment.status !== 'submitted' || assignment.submitted_at === null) {
    return (
      <Alert tone="info">
        {assignment.status === 'claimed' ? (
          <>
            This review is not submitted yet.{' '}
            <Link to={`${queuePath(project)}/work`}>Continue it in the workspace.</Link>
          </>
        ) : (
          'This review was never submitted: the item went back to the queue.'
        )}
      </Alert>
    );
  }
  return (
    <div className={styles.panes}>
      <ItemPane item={assignment.item} />
      <section className={styles.scores} aria-labelledby="review-scores-heading">
        <h3 id="review-scores-heading" className={styles.heading}>
          Your scores
        </h3>
        <p className={styles.when}>
          Submitted{' '}
          <time dateTime={assignment.submitted_at}>{formatDateTime(assignment.submitted_at)}</time>.
          A submitted review cannot be changed.
        </p>
        <ScoreList criteria={assignment.criteria} scores={serverDraft(assignment)} />
      </section>
    </div>
  );
}
