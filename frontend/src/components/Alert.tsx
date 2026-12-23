import type { ReactNode } from 'react';

import styles from './Alert.module.css';
import { cx } from './cx';

type AlertTone = 'error' | 'warning' | 'success' | 'info';

const PREFIX: Record<AlertTone, string> = {
  error: 'Error',
  warning: 'Warning',
  success: 'Success',
  info: 'Note',
};

interface AlertProps {
  tone: AlertTone;
  /** `alert` interrupts a screen reader; use it only for something the user must act on now. */
  role?: 'alert' | 'status';
  className?: string;
  children: ReactNode;
}

/** An inline message. The tone is spelled out in a text prefix, not only shown as a colour. */
export function Alert({ tone, role, className, children }: AlertProps) {
  return (
    <div className={cx(styles.alert, styles[tone], className)} role={role}>
      <strong className={styles.prefix}>{PREFIX[tone]}:</strong> {children}
    </div>
  );
}
