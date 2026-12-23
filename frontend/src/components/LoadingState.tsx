import styles from './states.module.css';
import { Spinner } from './Spinner';

/** Placeholder for a view whose data is on its way. `label` says what is loading. */
export function LoadingState({ label }: { label: string }) {
  return (
    <div className={styles.loading} role="status">
      <Spinner />
      <span>{label}</span>
    </div>
  );
}
