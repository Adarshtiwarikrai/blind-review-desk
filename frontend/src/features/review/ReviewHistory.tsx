import { Link } from 'react-router-dom';

import { useMyReviews, type ReviewSummary } from '../../api/hooks/assignments';
import type { Project } from '../../api/types';
import { ErrorState } from '../../components/ErrorState';
import { formatDateTime } from '../../components/format';
import { LoadingState } from '../../components/LoadingState';
import { Pagination } from '../../components/Pagination';
import { Table, type Column } from '../../components/Table';
import styles from './ReviewHistory.module.css';

const columns: Column<ReviewSummary>[] = [
  {
    key: 'item',
    header: 'Item',
    rowHeader: true,
    cell: (review) => (
      <Link to={`history/${review.id}`} aria-label={`Your review of ${review.item.external_id}`}>
        {review.item.external_id}
      </Link>
    ),
  },
  {
    key: 'submitted',
    header: 'Submitted',
    cell: (review) => (
      <time dateTime={review.submitted_at}>{formatDateTime(review.submitted_at)}</time>
    ),
  },
];

/** The reviews the reviewer has submitted in this project, newest first. */
export function ReviewHistory({ project }: { project: Project }) {
  const reviews = useMyReviews(project.id, true);
  const rows = reviews.data?.pages.flatMap((page) => page.items);

  return (
    // Not a landmark of its own: the table below is a named region already.
    <div className={styles.history}>
      <h3 className={styles.heading}>Your submitted reviews</h3>
      {rows === undefined ? (
        reviews.isPending ? (
          <LoadingState label="Loading your reviews…" />
        ) : (
          <ErrorState
            title="Could not load your reviews"
            error={reviews.error}
            onRetry={() => void reviews.refetch()}
            retrying={reviews.isFetching}
          />
        )
      ) : rows.length === 0 ? (
        <p className={styles.none}>You have not submitted a review in this project yet.</p>
      ) : (
        <>
          <Table
            caption="Your submitted reviews"
            columns={columns}
            rows={rows}
            rowKey={(review) => review.id}
          />
          <Pagination
            count={rows.length}
            noun={['review', 'reviews']}
            hasMore={reviews.hasNextPage}
            loadingMore={reviews.isFetchingNextPage}
            loadMoreError={reviews.isFetchNextPageError ? reviews.error : undefined}
            onLoadMore={() => void reviews.fetchNextPage()}
          />
        </>
      )}
    </div>
  );
}
