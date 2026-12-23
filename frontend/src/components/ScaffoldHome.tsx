import { useHealth } from '../api/hooks/health';
import styles from './ScaffoldHome.module.css';

/** Placeholder landing page for the scaffold. The app shell of Milestone 1 replaces it. */
export function ScaffoldHome() {
  const health = useHealth();

  return (
    <main className={styles.page}>
      <h1 className={styles.title}>kappa-desk</h1>
      <p className={styles.pitch}>
        A blind review desk for scoring AI-generated outputs against a rubric. The application is
        under construction; this page only confirms that the stack is wired together.
      </p>
      <p className={styles.status} role="status">
        API status:{' '}
        {health.isPending ? (
          'checking…'
        ) : health.isSuccess ? (
          <span className={styles.ok}>ok</span>
        ) : (
          <span className={styles.down}>unreachable</span>
        )}
      </p>
    </main>
  );
}
