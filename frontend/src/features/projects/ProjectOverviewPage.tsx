import { Link } from 'react-router-dom';

import { Alert } from '../../components/Alert';
import { PageHeading } from '../../components/PageHeading';
import { useCurrentUser } from '../auth/CurrentUser';
import { canReview } from '../review/access';
import { canManage } from './access';
import { useProjectContext } from './ProjectLayout';
import styles from './ProjectOverviewPage.module.css';

const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 });

export function ProjectOverviewPage() {
  const project = useProjectContext();
  const user = useCurrentUser();
  const counts = project.item_counts;

  return (
    <section className={styles.page}>
      <PageHeading level={2} description={project.description || undefined}>
        Overview
      </PageHeading>

      {project.status === 'draft' && (
        <Alert tone="info">
          This project is a draft, so nobody can review yet.{' '}
          {canManage(project, user) ? (
            <>
              <Link to="rubric">Define the rubric</Link> and publish it to start.
            </>
          ) : (
            'An owner has to publish it first.'
          )}
        </Alert>
      )}

      {project.status === 'active' && canReview(project) && (
        <p>
          <Link to="review">Go to your review queue</Link>
        </p>
      )}

      <dl className={styles.stats} aria-label="Items by status">
        <div className={styles.stat}>
          <dt>Open</dt>
          <dd>{counts.open}</dd>
        </div>
        <div className={styles.stat}>
          <dt>Awaiting adjudication</dt>
          <dd>{counts.needs_adjudication}</dd>
        </div>
        <div className={styles.stat}>
          <dt>Resolved</dt>
          <dd>{counts.resolved}</dd>
        </div>
      </dl>

      <div className={styles.settings}>
        <h3 className={styles.subheading}>Review settings</h3>
        <dl className={styles.definitions}>
          <div>
            <dt>Reviews per item</dt>
            <dd>{project.reviews_per_item}</dd>
          </div>
          <div>
            <dt>Lease</dt>
            <dd>{project.lease_minutes} minutes</dd>
          </div>
          <div>
            <dt>Adjudication threshold</dt>
            <dd>{percent.format(project.adjudication_threshold)} disagreement</dd>
          </div>
          <div>
            <dt>Model labels</dt>
            <dd>{project.blind_model_labels ? 'Hidden from reviewers' : 'Shown to reviewers'}</dd>
          </div>
        </dl>
      </div>
    </section>
  );
}
