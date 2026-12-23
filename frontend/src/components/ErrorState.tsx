import { isApiError } from '../api/errors';
import { Button } from './Button';
import styles from './states.module.css';

interface ErrorStateProps {
  /** What failed, for example "Could not load the projects". */
  title: string;
  error: unknown;
  onRetry?: () => void;
  retrying?: boolean;
}

/** Message of any thrown value, falling back to generic text for non-API errors. */
export function errorMessage(error: unknown): string {
  return isApiError(error) ? error.message : 'Something went wrong. Try again.';
}

/** Shown instead of a view whose data could not be loaded. */
export function ErrorState({ title, error, onRetry, retrying = false }: ErrorStateProps) {
  const requestId = isApiError(error) ? error.requestId : undefined;

  return (
    <div className={`${styles.state} ${styles.error}`} role="alert">
      <p className={styles.title}>{title}</p>
      <p className={styles.description}>{errorMessage(error)}</p>
      {requestId !== undefined && (
        <p className={styles.reference}>
          Reference for support: <code>{requestId}</code>
        </p>
      )}
      {onRetry && (
        <div className={styles.action}>
          <Button onClick={onRetry} loading={retrying}>
            Retry
          </Button>
        </div>
      )}
    </div>
  );
}
