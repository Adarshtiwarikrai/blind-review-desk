import type { ReactNode } from 'react';

import styles from './Badge.module.css';
import { cx } from './cx';

export type BadgeTone = 'neutral' | 'info' | 'success' | 'warning';

/** A small status label. The text carries the meaning; the colour only reinforces it. */
export function Badge({ tone = 'neutral', children }: { tone?: BadgeTone; children: ReactNode }) {
  return <span className={cx(styles.badge, styles[tone])}>{children}</span>;
}
