import type { ReactNode } from 'react';

import styles from './states.module.css';

interface EmptyStateProps {
  title: string;
  description?: ReactNode;
  /** Usually the button that creates the first entry. */
  action?: ReactNode;
}

/** Shown instead of a list or table that has nothing in it. */
export function EmptyState({ title, description, action }: EmptyStateProps) {
  return (
    <div className={styles.state}>
      <p className={styles.title}>{title}</p>
      {description !== undefined && <p className={styles.description}>{description}</p>}
      {action !== undefined && <div className={styles.action}>{action}</div>}
    </div>
  );
}
