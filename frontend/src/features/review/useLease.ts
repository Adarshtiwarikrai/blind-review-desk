import { useCallback, useEffect, useRef, useState } from 'react';

import { isApiError, type ApiError } from '../../api/errors';
import { useHeartbeat } from '../../api/hooks/assignments';
import { leaseEndsAt } from '../../api/leaseClock';
import type { Assignment } from '../../api/types';

/** How often the lease is extended while the reviewer has the tab in front of them. */
export const HEARTBEAT_MS = 60_000;

/**
 * Heartbeats started on the page's own initiative are at least this far apart. An answer that
 * seems to say "the lease is over" right after it was extended must not be answered with
 * another request at once, and that one with the next (QA defect M2-D3).
 */
export const MIN_BEAT_GAP_MS = 5_000;

type BeatResult = 'extended' | 'refused' | 'failed' | 'throttled';

interface LeaseOptions {
  assignment: Assignment;
  /** The project's lease length, used when an answer does not say how long the lease runs. */
  leaseMinutes: number;
  /** No heartbeats: the lease has ended, or the review is being submitted. */
  paused: boolean;
  /** 409 from a heartbeat: the lease ended or the review is closed. */
  onRefused: (error: ApiError) => void;
  /** 403 or 404 from a heartbeat: the assignment is not the reviewer's to work on any more. */
  onGone?: (error: ApiError) => void;
}

interface Lease {
  /** Epoch milliseconds, by this browser's clock, at which the lease ends. */
  expiresAt: number;
  /**
   * Extend now. Resolves with what happened; a refusal has been reported to `onRefused`.
   * `automatic` heartbeats are skipped (`throttled`) when the last one was a moment ago.
   */
  extend: (options?: { automatic?: boolean }) => Promise<BeatResult>;
  extending: boolean;
}

/**
 * Keeps the lease on the claimed item alive: a heartbeat every 60 s while the tab is visible,
 * and one as soon as it becomes visible again after a longer absence. A hidden tab sends none,
 * so an item left behind returns to the queue when its lease runs out.
 *
 * How long the lease runs is taken from the API's answers in seconds (`leaseClock.ts`); the
 * time this browser shows plays no part.
 */
export function useLease({
  assignment,
  leaseMinutes,
  paused,
  onRefused,
  onGone,
}: LeaseOptions): Lease {
  const { mutateAsync, isPending } = useHeartbeat();
  const [lease, setLease] = useState(() => ({
    assignmentId: assignment.id,
    expiresAt: leaseEndsAt(assignment) ?? Date.now() + leaseMinutes * 60_000,
  }));
  // The same item under a new assignment (claimed again) has a new lease.
  if (lease.assignmentId !== assignment.id) {
    setLease({
      assignmentId: assignment.id,
      expiresAt: leaseEndsAt(assignment) ?? Date.now() + leaseMinutes * 60_000,
    });
  }

  const latest = useRef({
    assignmentId: assignment.id,
    leaseMinutes,
    paused,
    mutateAsync,
    onRefused,
    onGone,
  });
  latest.current = {
    assignmentId: assignment.id,
    leaseMinutes,
    paused,
    mutateAsync,
    onRefused,
    onGone,
  };
  const lastBeat = useRef(Date.now());
  const beats = useRef(0);

  const extend = useCallback(async ({ automatic = false } = {}): Promise<BeatResult> => {
    const { assignmentId, mutateAsync: beat } = latest.current;
    if (automatic && beats.current > 0 && Date.now() - lastBeat.current < MIN_BEAT_GAP_MS) {
      return 'throttled';
    }
    lastBeat.current = Date.now();
    beats.current += 1;
    try {
      const answer = await beat(assignmentId);
      setLease({
        assignmentId,
        // An answer without the seconds is not the documented one (a proxy that strips the
        // body): the lease was extended, so it runs for the project's lease length from now.
        expiresAt: leaseEndsAt(answer) ?? Date.now() + latest.current.leaseMinutes * 60_000,
      });
      return 'extended';
    } catch (error) {
      if (isApiError(error) && error.status === 409) {
        latest.current.onRefused(error);
        return 'refused';
      }
      if (isApiError(error) && (error.status === 403 || error.status === 404)) {
        latest.current.onGone?.(error);
        return 'refused';
      }
      // Offline or a server error: the next beat tries again, and the countdown shows the truth.
      return 'failed';
    }
  }, []);

  useEffect(() => {
    const beatIfWatching = () => {
      if (document.visibilityState === 'visible' && !latest.current.paused) {
        void extend({ automatic: true });
      }
    };
    const onVisibility = () => {
      if (Date.now() - lastBeat.current >= HEARTBEAT_MS) beatIfWatching();
    };
    const timer = window.setInterval(beatIfWatching, HEARTBEAT_MS);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [extend]);

  return { expiresAt: lease.expiresAt, extend, extending: isPending };
}
