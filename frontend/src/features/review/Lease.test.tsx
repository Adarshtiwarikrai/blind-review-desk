import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';

import { db } from '../../mocks/fixtures/db';
import { toAssignment } from '../../mocks/handlers/assignments';
import { server } from '../../mocks/server';
import { allowOffContractAnswers } from '../../test/contract';
import { recordRequests } from './testing/requests';
import {
  advance,
  expectAccessible,
  idle,
  installWorkspaceClock,
  openWorkspace,
  settle,
} from './testing/workspace';
import { HEARTBEAT_MS } from './useLease';

const requests = recordRequests();
installWorkspaceClock(requests);

const MINUTE = 60_000;
const heartbeats = () => requests.to('POST', /^\/assignments\/\d+\/heartbeat$/);
const timeLeft = () => screen.getByRole('timer', { name: 'Time left' });
const unreachable = () =>
  http.post('*/api/v1/assignments/:aid/heartbeat', () => HttpResponse.error());

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

afterEach(() => {
  Reflect.deleteProperty(document, 'visibilityState');
});

/** Everything the screen reader is told about the lease, in order. */
function recordLeaseAnnouncements(): string[] {
  // The timer's own live region: the last element of the block the clock is in.
  const region = timeLeft().parentElement?.parentElement?.querySelector('[role="status"]');
  if (!region) throw new Error('Expected the live region of the lease timer');
  const heard: string[] = [];
  new MutationObserver(() => heard.push(region.textContent ?? '')).observe(region, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  return heard;
}

describe('lease countdown', () => {
  it('counts down from the end of the lease', async () => {
    await openWorkspace();
    expect(timeLeft()).toHaveTextContent('30:00');

    await advance(1000);
    expect(timeLeft()).toHaveTextContent('29:59');
    await advance(44_000);
    expect(timeLeft()).toHaveTextContent('29:15');
  });

  it('extends the lease with a heartbeat every 60 s while the tab is visible', async () => {
    await openWorkspace();

    await advance(HEARTBEAT_MS - 1);
    expect(heartbeats()).toHaveLength(0);
    await advance(1);
    await idle(requests);

    expect(heartbeats()).toHaveLength(1);
    expect(timeLeft()).toHaveTextContent('30:00');

    await advance(HEARTBEAT_MS);
    await idle(requests);
    expect(heartbeats()).toHaveLength(2);
  });

  it('sends no heartbeat while the tab is hidden, and one as soon as it is visible again', async () => {
    await openWorkspace();

    setVisibility('hidden');
    await advance(3 * MINUTE);
    expect(heartbeats()).toHaveLength(0);
    expect(timeLeft()).toHaveTextContent('27:00');

    setVisibility('visible');
    await idle(requests);

    expect(heartbeats()).toHaveLength(1);
    expect(timeLeft()).toHaveTextContent('30:00');
  });

  it('works the new end of the lease out itself when the heartbeat answer does not give it', async () => {
    // The backend answers a heartbeat with the whole assignment. This is about a client that
    // does not fall over when something in between strips the body.
    allowOffContractAnswers();
    server.use(
      http.post(
        '*/api/v1/assignments/:aid/heartbeat',
        () => new HttpResponse(null, { status: 204 }),
      ),
    );
    await openWorkspace();

    await advance(HEARTBEAT_MS);
    await idle(requests);

    expect(timeLeft()).toHaveTextContent('30:00');
  });
});

describe('lease warning', () => {
  it('warns 2 minutes before the end and announces it once, not on every tick', async () => {
    server.use(unreachable());
    await openWorkspace();
    const heard = recordLeaseAnnouncements();

    await advance(28 * MINUTE - 1000);
    expect(timeLeft()).toHaveTextContent('2:01');
    expect(screen.queryByText(/less than 2 minutes left/i)).not.toBeInTheDocument();
    expect(heard).toEqual([]);

    await advance(1000);
    expect(timeLeft()).toHaveTextContent('2:00');
    expect(screen.getByText('Less than 2 minutes left on this item.')).toBeInTheDocument();

    await advance(45_000);
    expect(timeLeft()).toHaveTextContent('1:15');
    expect(heard).toEqual([
      'Your time on this item runs out in 2 minutes. Use "Extend now" to keep it.',
    ]);
    // The clock itself is a timer, which is not read out as it changes, and is in no live region.
    expect(timeLeft().closest('[aria-live], [role="status"], [role="alert"]')).toBeNull();
  });

  it('extends on request and withdraws the warning', async () => {
    server.use(unreachable());
    const { user } = await openWorkspace();
    await advance(28 * MINUTE + 30_000);
    const extend = screen.getByRole('button', { name: 'Extend now' });

    await user.click(extend);
    await settle(() =>
      expect(screen.getByRole('region', { name: 'Notifications' })).toHaveTextContent(
        'Could not extend your time',
      ),
    );
    expect(extend).toBeInTheDocument();

    server.resetHandlers();
    await user.click(extend);
    await idle(requests);

    expect(timeLeft()).toHaveTextContent('30:00');
    expect(screen.queryByText(/less than 2 minutes left/i)).not.toBeInTheDocument();
  });

  it('has no accessibility violations while the warning shows', async () => {
    server.use(unreachable());
    const { container } = await openWorkspace();
    await advance(29 * MINUTE);

    expect(screen.getByRole('button', { name: 'Extend now' })).toBeInTheDocument();
    await expectAccessible(container);
  });
});

describe('lease end', () => {
  it('asks the API when the countdown reaches zero, and says so when the lease is over', async () => {
    const { user } = await openWorkspace();
    await user.keyboard('4');
    setVisibility('hidden');

    await advance(30 * MINUTE + 1000);
    const dialog = await settle(() =>
      screen.getByRole('dialog', { name: 'Your time on this item ran out' }),
    );

    expect(dialog).toHaveTextContent('Nothing you entered is lost.');
    await user.keyboard('{Escape}');
    expect(screen.getByText(/What you entered is kept, but it cannot be saved/)).toBeVisible();
    expect(timeLeft()).toHaveTextContent('none');
    expect(heartbeats()).toHaveLength(1);
    expect(
      within(screen.getByRole('radiogroup', { name: 'Accuracy' })).getByRole('radio', {
        name: '4',
      }),
    ).toBeChecked();
    expect(window.localStorage.getItem('kd.review-draft.4.7')).toContain('"value":4');

    // Over is over: no more heartbeats, and no more saves that would be refused.
    setVisibility('visible');
    await user.keyboard('5');
    await advance(5 * MINUTE);
    expect(heartbeats()).toHaveLength(1);
    expect(requests.to('PUT', /draft$/)).toHaveLength(1);
  });

  it('keeps the item when the API says the lease still runs (the clocks disagree)', async () => {
    server.use(
      // The whole assignment, as the backend answers, with a lease that still runs by its clock.
      http.post('*/api/v1/assignments/:aid/heartbeat', ({ params }) => {
        const held = db.assignments.find((assignment) => assignment.id === Number(params.aid));
        if (!held) return new HttpResponse(null, { status: 500 });
        held.lease_expires_at = '2026-03-02T10:15:00Z';
        return HttpResponse.json(toAssignment(held));
      }),
    );
    await openWorkspace();
    setVisibility('hidden');

    await advance(30 * MINUTE);
    await idle(requests);

    expect(heartbeats()).toHaveLength(1);
    expect(timeLeft()).toHaveTextContent('45:00');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
