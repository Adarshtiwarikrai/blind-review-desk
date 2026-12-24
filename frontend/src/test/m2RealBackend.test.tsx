/**
 * Milestone 2 integration check: the review workspace against answers the real backend gives.
 *
 * The workspace was built against the MSW mock before the review API existed. These cases feed
 * it what the FastAPI service was observed to answer in the M2 integration pass (wording of its
 * 422 details, its 404 for a reviewer who left the project, a clock that disagrees with the
 * browser's) and pin what the page does with it.
 *
 * `it.fails` cases assert the correct behaviour for a defect of the M2 integration report
 * (`M2-D<n>`); they turn red when the defect is fixed: make them plain `it` then.
 */
import { act, screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { db, signInAs } from '../mocks/fixtures/db';
import { ACTIVE_PROJECT_ID } from '../mocks/fixtures/projects';
import { server } from '../mocks/server';
import { AUTOSAVE_DEBOUNCE_MS } from '../features/review/draftSaver';
import { recordRequests } from '../features/review/testing/requests';
import {
  advance,
  criterion,
  fakeClockUser,
  idle,
  installWorkspaceClock,
  openWorkspace,
  settle,
} from '../features/review/testing/workspace';
import { HEARTBEAT_MS } from '../features/review/useLease';
import { renderApp } from './utils';

// Taken before any test fakes the clock.
const realSetTimeout = globalThis.setTimeout;
const realPause = (ms: number) =>
  act(async () => {
    vi.advanceTimersByTime(0);
    await new Promise<void>((resolve) => realSetTimeout(resolve, ms));
    vi.advanceTimersByTime(0);
  });

const requests = recordRequests();
installWorkspaceClock(requests);

const MINUTE = 60_000;
const heartbeats = () => requests.to('POST', /^\/assignments\/\d+\/heartbeat$/);
const draftSaves = () => requests.to('PUT', /^\/assignments\/\d+\/draft$/);
const saveStatus = () => screen.getByText(/^Draft:/).parentElement;
const radio = (group: string, name: string) =>
  within(criterion(group)).getByRole('radio', { name });
const rationale = (group: string) =>
  screen.getByRole('textbox', { name: `Rationale for ${group}` });

/** Score all four criteria from the keyboard; the verdict (rationale required) gets its text. */
const COMPLETE = '4j3j5j2rNeeds a second source.{Escape}';

const envelope = (
  status: number,
  code: string,
  message: string,
  details: { field: string; issue: string }[] = [],
) => HttpResponse.json({ error: { code, message, details } }, { status });

describe('answers worded by the real backend', () => {
  it('puts the backend’s 422 details of a submit on their fields and the rest above the buttons', async () => {
    // Observed: POST /assignments/{aid}/submit on the FastAPI service (pydantic and service
    // wording, `scores.<key>` for a key that names no criterion).
    server.use(
      http.post(
        '*/api/v1/assignments/:aid/submit',
        () =>
          envelope(422, 'validation_failed', 'Some fields are invalid.', [
            { field: 'scores.2.value', issue: 'must be a whole number from 1 to 5' },
            { field: 'scores.4.rationale', issue: 'is required' },
            { field: 'scores.987654', issue: 'no such criterion' },
            { field: 'comment', issue: 'String should have at most 4000 characters' },
          ]),
        { once: true },
      ),
    );
    const { user } = await openWorkspace();
    await user.keyboard(COMPLETE);

    await user.keyboard('{Control>}{Enter}{/Control}');
    await idle(requests);

    expect(criterion('Coverage')).toBeInvalid();
    expect(criterion('Coverage')).toHaveAccessibleDescription(
      /must be a whole number from 1 to 5$/,
    );
    expect(rationale('Overall verdict')).toHaveAccessibleDescription(/is required$/);
    expect(screen.getByRole('textbox', { name: 'Overall comment' })).toHaveAccessibleDescription(
      /String should have at most 4000 characters$/,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('scores.987654: no such criterion');
    expect(radio('Accuracy', '4')).toBeChecked();
    expect(rationale('Overall verdict')).toHaveValue('Needs a second source.');
  });

  it('offers a retry when a claim loses the race the backend calls claim_conflict', async () => {
    // The frontend's assumptions do not list this code (docs/backend.md: 409 after one retry).
    server.use(
      http.post(
        '*/api/v1/projects/:pid/assignments/claim',
        () =>
          envelope(409, 'claim_conflict', 'Another request claimed at the same time. Try again.'),
        { once: true },
      ),
    );
    signInAs('rita@kappa.test');
    renderApp(`/projects/${ACTIVE_PROJECT_ID}/review/work`);

    await settle(() => screen.getByText(/Another request claimed at the same time/));
    await fakeClockUser().click(screen.getByRole('button', { name: /try again|retry/i }));

    await settle(() => screen.getByRole('heading', { level: 2, name: /^Item / }));
  });

  it('keeps the review on the page when the reviewer was removed from the project (404 on submit)', async () => {
    server.use(
      http.post('*/api/v1/assignments/:aid/submit', () => envelope(404, 'not_found', 'Not found.')),
    );
    const { user } = await openWorkspace();
    await user.keyboard(COMPLETE);

    await user.keyboard('{Control>}{Enter}{/Control}');
    await idle(requests);

    expect(screen.getByRole('alert')).toHaveTextContent(/Not submitted: Not found\./);
    expect(radio('Accuracy', '4')).toBeChecked();
    expect(rationale('Overall verdict')).toHaveValue('Needs a second source.');
  });
});

describe('M2 defects', () => {
  it('M2-D1: a draft that was saved before the lease ran out is still there when the item is opened again', async () => {
    const first = await openWorkspace();
    await first.user.keyboard('4r');
    await first.user.keyboard('Names the wrong minister.{Escape}');
    await advance(AUTOSAVE_DEBOUNCE_MS);
    await idle(requests);
    expect(saveStatus()).toHaveTextContent('Saved');

    // The reviewer closes the tab and comes back after the lease (30 minutes) has run out.
    first.unmount();
    await idle(requests);
    await advance(31 * MINUTE);

    await openWorkspace();

    // The queue hands the same item back, under a new assignment...
    expect(screen.getByRole('heading', { level: 2, name: 'Item sum-0007' })).toBeInTheDocument();
    // ...and what they had scored, and the API had confirmed as saved, must not be gone.
    expect(radio('Accuracy', '4')).toBeChecked();
    expect(rationale('Accuracy')).toHaveValue('Names the wrong minister.');
    // It came back from the API (the new assignment starts from the saved draft), and the
    // page says so instead of showing unexplained entries.
    expect(
      screen.getByText(/you ran out of time on this item earlier. the draft you had saved/i),
    ).toBeVisible();
    expect(draftSaves()).toHaveLength(1);
  });

  it('M2-D1: the draft comes back in another browser too, where no local copy exists', async () => {
    const first = await openWorkspace();
    await first.user.keyboard('4r');
    await first.user.keyboard('Names the wrong minister.{Escape}');
    await advance(AUTOSAVE_DEBOUNCE_MS);
    await idle(requests);
    first.unmount();
    await idle(requests);
    await advance(31 * MINUTE);
    window.localStorage.clear();

    await openWorkspace();

    expect(radio('Accuracy', '4')).toBeChecked();
    expect(rationale('Accuracy')).toHaveValue('Names the wrong minister.');
    expect(screen.getByText(/the draft you had saved then was restored/i)).toBeVisible();
  });

  it('M2-D1: the copy in this browser brings the draft back when the API has none of it', async () => {
    const first = await openWorkspace();
    await first.user.keyboard('4r');
    await first.user.keyboard('Names the wrong minister.{Escape}');
    await advance(AUTOSAVE_DEBOUNCE_MS);
    await idle(requests);
    expect(saveStatus()).toHaveTextContent('Saved');
    // Saved, and still kept here: the copy goes only when the review is over.
    expect(window.localStorage.getItem('kd.review-draft.4.7')).toContain('"saved":true');
    first.unmount();
    await idle(requests);

    // Whatever happened on the other side, the API answers with an empty draft.
    for (const assignment of db.assignments) {
      if (assignment.item_id === 7) assignment.draft = { scores: {}, comment: '' };
    }

    await openWorkspace();

    expect(radio('Accuracy', '4')).toBeChecked();
    expect(rationale('Accuracy')).toHaveValue('Names the wrong minister.');
    expect(screen.getByText(/kept in this browser.*were restored/i)).toBeVisible();
    // Nothing to go back to on the server, so no such offer.
    expect(
      screen.queryByRole('button', { name: 'Use the saved draft instead' }),
    ).not.toBeInTheDocument();
    await advance(AUTOSAVE_DEBOUNCE_MS);
    await idle(requests);
    expect(saveStatus()).toHaveTextContent('Saved');
  });

  it('M2-D1: a draft changed in another browser since wins over the older copy kept here', async () => {
    const first = await openWorkspace();
    await first.user.keyboard('4');
    await advance(AUTOSAVE_DEBOUNCE_MS);
    await idle(requests);
    first.unmount();
    await idle(requests);

    // The same reviewer went on in another browser: the API holds a newer draft.
    const held = db.assignments.find((assignment) => assignment.item_id === 7);
    if (!held) throw new Error('Expected the claimed assignment');
    held.draft = { scores: { '1': { value: 2, rationale: 'Second thoughts.' } }, comment: '' };

    await openWorkspace();

    expect(radio('Accuracy', '2')).toBeChecked();
    expect(rationale('Accuracy')).toHaveValue('Second thoughts.');
    expect(screen.queryByText(/kept in this browser/i)).not.toBeInTheDocument();
  });

  it('M2-D1: unsaved entries restored from this browser can be dropped for the saved draft', async () => {
    const first = await openWorkspace();
    await first.user.keyboard('4');
    await advance(AUTOSAVE_DEBOUNCE_MS);
    await idle(requests);
    // Typed, and the tab closed before the debounce ran; the save on leaving fails too.
    server.use(http.put('*/api/v1/assignments/:aid/draft', () => HttpResponse.error()));
    await first.user.keyboard('5');
    first.unmount();
    await idle(requests);
    server.resetHandlers();

    const { user } = await openWorkspace();
    expect(radio('Accuracy', '5 Excellent')).toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Use the saved draft instead' }));

    expect(radio('Accuracy', '4')).toBeChecked();
    expect(radio('Accuracy', '4')).toHaveFocus();
    expect(screen.queryByText(/kept in this browser/i)).not.toBeInTheDocument();
  });

  it.fails(
    'M2-D3: a browser clock ahead of the API by more than the lease does not hammer the heartbeat',
    async () => {
      // The API's clock is 40 minutes behind this browser's: every lease it grants (its now +
      // 30 minutes) is already 10 minutes in the past here. Its own clock moves on between
      // two answers, so no two answers carry the same time.
      let claimedAssignment: Record<string, unknown> | undefined;
      const capture = ({ request, response }: { request: Request; response: Response }) => {
        if (!request.url.endsWith('/assignments/claim') || response.status !== 200) return;
        void response
          .clone()
          .json()
          .then((body: Record<string, unknown>) => {
            claimedAssignment = body;
          });
      };
      server.events.on('response:mocked', capture);
      let beats = 0;
      server.use(
        http.post('*/api/v1/assignments/:aid/heartbeat', () => {
          beats += 1;
          // A stop for the test: without it the page never stops asking.
          if (beats > 25) return envelope(409, 'lease_expired', 'The lease has expired.');
          return HttpResponse.json({
            ...claimedAssignment,
            lease_expires_at: new Date(Date.now() - 10 * MINUTE + beats).toISOString(),
          });
        }),
      );
      try {
        await openWorkspace();
        await settle(() => expect(claimedAssignment).toBeDefined());

        // One regular heartbeat; its answer says the lease ended ten minutes ago by this clock.
        await advance(HEARTBEAT_MS);
        // Real time for the page to react, without moving its clock.
        for (let round = 0; round < 40 && beats <= 25; round += 1) await realPause(25);
        await idle(requests);

        // Asking the API once more at "zero" is fine (assumption 12). Asking in a tight loop,
        // one request as fast as the last one is answered, is not.
        expect(heartbeats().length).toBeLessThanOrEqual(3);
      } finally {
        server.events.removeListener('response:mocked', capture);
      }
    },
  );

  it.fails(
    'M2-D4: a draft the API refuses for good (404: no longer a member) is not reported as "Offline, will retry"',
    async () => {
      server.use(
        http.put('*/api/v1/assignments/:aid/draft', () => envelope(404, 'not_found', 'Not found.')),
      );
      const { user } = await openWorkspace();

      await user.keyboard('4');
      await advance(AUTOSAVE_DEBOUNCE_MS);
      await idle(requests);
      expect(draftSaves()).toHaveLength(1);

      expect(saveStatus()).not.toHaveTextContent('Offline, will retry');
    },
  );
});
