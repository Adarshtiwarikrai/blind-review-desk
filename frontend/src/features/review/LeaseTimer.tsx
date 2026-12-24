import { useEffect, useId, useRef, useState } from 'react';

import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import styles from './LeaseTimer.module.css';

/** The reviewer is warned when this much of the lease is left. */
export const LEASE_WARNING_MS = 120_000;

const WARNING_ANNOUNCEMENT =
  'Your time on this item runs out in 2 minutes. Use "Extend now" to keep it.';

interface LeaseTimerProps {
  /** Epoch milliseconds at which the lease ends. */
  expiresAt: number;
  /** The lease is known to be over: no countdown and no warning any more. */
  ended: boolean;
  extending: boolean;
  onExtend: () => void;
  /** The countdown reached zero (called once for each `expiresAt`). */
  onElapsed: () => void;
}

function clock(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * The countdown of the lease. It ticks every second, so it lives in its own component (the
 * form does not re-render with it) and is a `timer`, which screen readers do not read out as it
 * changes. The 2-minute warning is announced once, through a separate live region whose text
 * does not contain the time and therefore does not change with the ticks.
 */
export function LeaseTimer({ expiresAt, ended, extending, onExtend, onElapsed }: LeaseTimerProps) {
  const labelId = useId();
  const [clockState, setClockState] = useState(() => ({ now: Date.now(), expiresAt }));
  // A new end of the lease is measured from now, not from the last tick up to a second ago.
  if (clockState.expiresAt !== expiresAt) setClockState({ now: Date.now(), expiresAt });
  const now = clockState.expiresAt === expiresAt ? clockState.now : Date.now();
  useEffect(() => {
    const timer = window.setInterval(
      () => setClockState((current) => ({ ...current, now: Date.now() })),
      1000,
    );
    return () => window.clearInterval(timer);
  }, []);

  const remaining = Math.max(0, expiresAt - now);
  const elapsed = remaining === 0;
  const warning = !ended && !elapsed && remaining <= LEASE_WARNING_MS;

  const reported = useRef<number | null>(null);
  const onElapsedRef = useRef(onElapsed);
  onElapsedRef.current = onElapsed;
  useEffect(() => {
    if (!elapsed || ended || reported.current === expiresAt) return;
    reported.current = expiresAt;
    onElapsedRef.current();
  }, [elapsed, ended, expiresAt]);

  return (
    <div className={styles.lease}>
      <p className={styles.time} data-warning={warning || undefined}>
        <span id={labelId}>Time left</span>{' '}
        <span className={styles.clock} role="timer" aria-labelledby={labelId}>
          {ended || elapsed ? 'none' : clock(remaining)}
        </span>
      </p>
      {warning && (
        <Alert tone="warning" className={styles.warning}>
          <span>Less than 2 minutes left on this item.</span>
          <Button size="sm" loading={extending} onClick={onExtend}>
            Extend now
          </Button>
        </Alert>
      )}
      <p className="visually-hidden" role="status">
        {warning ? WARNING_ANNOUNCEMENT : ''}
      </p>
    </div>
  );
}
