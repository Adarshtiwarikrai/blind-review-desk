import { useCallback, useEffect, useRef, useState } from 'react';

import { isApiError, type ApiError } from '../../api/errors';
import { useHeartbeat } from '../../api/hooks/assignments';
import type { Assignment } from '../../api/types';

/** How often the lease is extended while the reviewer has the tab in front of them. */
export const HEARTBEAT_MS = 60_000;

type BeatResult = 'extended' | 'refused' | 'failed';

interface LeaseOptions {
  assignment: Assignment;
  /** The project's lease length, used when a heartbeat answer does not say when the lease ends. */
  leaseMinutes: number;
  /** No heartbeats: the lease has ended, or the review is being submitted. */
  paused: boolean;
  /** 409 from a heartbeat: the lease ended or the review is closed. */
  onRefused: (error: ApiError) => void;
}

interface Lease {
  /** Epoch milliseconds at which the lease ends, as far as the client knows. */
  expiresAt: number;
  /** Extend now. Resolves with what happened; a refusal has been reported to `onRefused`. */
  extend: () => Promise<BeatResult>;
  extending: boolean;
}

function parseTime(iso: string | undefined): number | null {
  const time = iso === undefined ? NaN : Date.parse(iso);
  return Number.isNaN(time) ? null : time;
}

/**
 * Keeps the lease on the claimed item alive: a heartbeat every 60 s while the tab is visible,
 * and one as soon as it becomes visible again after a longer absence. A hidden tab sends none,
 * so an item left behind returns to the queue when its lease runs out.
 */
export function useLease({ assignment, leaseMinutes, paused, onRefused }: LeaseOptions): Lease {
  const { mutateAsync, isPending } = useHeartbeat();
  const [lease, setLease] = useState(() => ({
    assignmentId: assignment.id,
    expiresAt: parseTime(assignment.lease_expires_at) ?? Date.now() + leaseMinutes * 60_000,
  }));
  // The same item under a new assignment (claimed again) has a new lease.
  if (lease.assignmentId !== assignment.id) {
    setLease({
      assignmentId: assignment.id,
      expiresAt: parseTime(assignment.lease_expires_at) ?? Date.now() + leaseMinutes * 60_000,
    });
  }

  const latest = useRef({
    assignmentId: assignment.id,
    leaseMinutes,
    paused,
    mutateAsync,
    onRefused,
  });
  latest.current = { assignmentId: assignment.id, leaseMinutes, paused, mutateAsync, onRefused };
  const lastBeat = useRef(Date.now());

  const extend = useCallback(async (): Promise<BeatResult> => {
    const { assignmentId, mutateAsync: beat } = latest.current;
    lastBeat.current = Date.now();
    try {
      const answer = await beat(assignmentId);
      setLease({
        assignmentId,
        expiresAt:
          parseTime(answer?.lease_expires_at) ?? Date.now() + latest.current.leaseMinutes * 60_000,
      });
      return 'extended';
    } catch (error) {
      if (isApiError(error) && error.status === 409) {
        latest.current.onRefused(error);
        return 'refused';
      }
      // Offline or a server error: the next beat tries again, and the countdown shows the truth.
      return 'failed';
    }
  }, []);

  useEffect(() => {
    const beatIfWatching = () => {
      if (document.visibilityState === 'visible' && !latest.current.paused) void extend();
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
