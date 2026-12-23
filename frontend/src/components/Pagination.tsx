import { Alert } from './Alert';
import { Button } from './Button';
import { errorMessage } from './ErrorState';
import styles from './Pagination.module.css';

interface PaginationProps {
  /** Number of entries currently shown. */
  count: number;
  /** Singular and plural noun for the entries, for example `['project', 'projects']`. */
  noun: [singular: string, plural: string];
  hasMore: boolean;
  loadingMore: boolean;
  /** Failure of the last "Load more"; the entries already shown stay, and the button retries. */
  loadMoreError?: unknown;
  onLoadMore: () => void;
}

/**
 * Footer of a keyset-paginated list. The API exposes no total, so this reports what is shown and
 * offers the next page. The count is a live region: loading more is announced without moving focus.
 */
export function Pagination({
  count,
  noun,
  hasMore,
  loadingMore,
  loadMoreError,
  onLoadMore,
}: PaginationProps) {
  const label = count === 1 ? noun[0] : noun[1];

  const failed = loadMoreError !== undefined && loadMoreError !== null;

  return (
    <div className={styles.wrapper}>
      {failed && (
        <Alert tone="error" role="alert">
          Could not load more. {errorMessage(loadMoreError)}
        </Alert>
      )}
      <div className={styles.pagination}>
        <p className={styles.count} role="status">
          {hasMore ? `Showing the first ${count} ${label}` : `Showing all ${count} ${label}`}
        </p>
        {hasMore && (
          <Button onClick={onLoadMore} loading={loadingMore}>
            {failed ? 'Try again' : 'Load more'}
          </Button>
        )}
      </div>
    </div>
  );
}
