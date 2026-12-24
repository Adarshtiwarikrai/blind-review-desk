/**
 * When the lease on an assignment ends, in this browser's time.
 *
 * The API says how many seconds are left by its own clock (`lease_seconds_remaining`); the
 * moment that answer arrived is noted here, and the end of the lease is that moment plus the
 * seconds. The browser's clock is only used to measure how much time has passed since, which it
 * can do however wrong the time it shows is. Comparing `lease_expires_at` with `Date.now()`
 * instead made a browser whose clock ran ahead by more than the lease believe that every lease
 * had already ended (QA defect M2-D3).
 */
import type { Assignment } from './types';

const receivedAt = new WeakMap<Assignment, number>();

/** Note that this answer of the API arrived just now. */
export function stampReceived<T extends Assignment | null | undefined>(answer: T): T {
  if (answer) receivedAt.set(answer, Date.now());
  return answer;
}

/**
 * Epoch milliseconds, by this browser's clock, at which the lease ends; `null` when the answer
 * does not say how long is left (an answer that is not the documented one).
 */
export function leaseEndsAt(assignment: Assignment | undefined): number | null {
  const seconds: unknown = assignment?.lease_seconds_remaining;
  if (assignment === undefined || typeof seconds !== 'number' || !Number.isFinite(seconds)) {
    return null;
  }
  return (receivedAt.get(assignment) ?? Date.now()) + Math.max(0, seconds) * 1000;
}
