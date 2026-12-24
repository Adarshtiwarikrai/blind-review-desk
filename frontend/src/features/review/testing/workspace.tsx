/**
 * Test harness for the review workspace.
 *
 * Everything time-based in the workspace (autosave debounce, retry backoff, the lease countdown,
 * the heartbeat) runs on a fake clock that only a test moves, so no assertion depends on how
 * fast the machine is. Requests still travel through MSW in real time; `settle` waits for their
 * effect without moving the fake clock.
 */
import { act, cleanup, screen } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, expect, vi } from 'vitest';

import { signInAs } from '../../../mocks/fixtures/db';
import { ACTIVE_PROJECT_ID } from '../../../mocks/fixtures/projects';
import { expectNoAxeViolations, renderApp } from '../../../test/utils';
import type { RequestLog } from './requests';

export const REVIEWER = 'rita@kappa.test';
export const WORK = `/projects/${ACTIVE_PROJECT_ID}/review/work`;
export const QUEUE = `/projects/${ACTIVE_PROJECT_ID}/review`;

/** When every workspace test starts; leases of the mock end 30 minutes later. */
export const START = new Date('2026-03-02T09:00:00Z');

// Taken before any test fakes the clock, so waiting for a request never moves it.
const realSetTimeout = globalThis.setTimeout;
const realPause = (ms: number) => new Promise<void>((resolve) => realSetTimeout(resolve, ms));

function runDueTimers(): void {
  if (vi.isFakeTimers()) vi.advanceTimersByTime(0);
}

/**
 * Wait until `check` stops throwing, and return what it returns. Gives requests in flight real
 * time to be answered and runs timers that are already due, but never advances the fake clock.
 */
export async function settle<T>(check: () => T): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    await act(async () => {
      runDueTimers();
      await realPause(attempt === 0 ? 0 : 10);
      runDueTimers();
    });
    try {
      return check();
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

/** Move the fake clock forward, running every timer that falls due on the way. */
export async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Nothing is on its way to the mock API any more, and the page has caught up with the answers. */
export async function idle(requests: RequestLog): Promise<void> {
  await settle(() => expect(requests.pending()).toBe(0));
}

/**
 * Fake clock for every test of the file. After a test the page is unmounted while the clock is
 * still fake and its last requests are awaited, so nothing leaks into the next test.
 */
export function installWorkspaceClock(requests: RequestLog): void {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      now: START,
    });
    // Testing Library ends every user-event call by waiting for a zero-delay timer, and runs it
    // itself only when it recognises Jest's fake timers. This makes it recognise Vitest's.
    vi.stubGlobal('jest', { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) });
  });
  afterEach(async () => {
    cleanup();
    await idle(requests);
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
}

interface OpenWorkspace extends ReturnType<typeof renderApp> {
  user: UserEvent;
}

/** A user whose typing runs on the fake clock. */
export function fakeClockUser(): UserEvent {
  return userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
}

/** Sign in, open the workspace and wait until the claimed item is on screen. */
export async function openWorkspace(email = REVIEWER, route = WORK): Promise<OpenWorkspace> {
  signInAs(email);
  const view = renderApp(route);
  await settle(() => screen.getByRole('heading', { level: 2, name: /^Item / }));
  return { ...view, user: fakeClockUser() };
}

export function criterion(name: string): HTMLElement {
  return screen.getByRole('radiogroup', { name });
}

/**
 * The axe check for a page on the fake clock. axe-core waits on timers of its own, so the real
 * clock comes back first, and with it the page's timers stop: make this the last line of a test.
 */
export async function expectAccessible(container: Element): Promise<void> {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  await expectNoAxeViolations(container);
}
