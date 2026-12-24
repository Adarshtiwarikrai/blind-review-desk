/**
 * Milestone 2 integration check: the review workspace against answers the real backend gives.
 *
 * The workspace was built against the MSW mock before the review API existed. These cases feed
 * it what the FastAPI service was observed to answer in the M2 integration pass (wording of its
 * 422 details, its 404 for a reviewer who left the project, a clock that disagrees with the
 * browser's) and pin what the page does with it.
 *
 * The cases named `M2-D<n>` were written as `it.fails` for the defects of the M2 integration
 * report; the defects are fixed and they are ordinary tests of the fixed behaviour now.
 */
import { act, screen, within } from '@testing-library/react';
import { getResponse, http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { db, signInAs } from '../mocks/fixtures/db';
import { ACTIVE_PROJECT_ID } from '../mocks/fixtures/projects';
import { handlers } from '../mocks/handlers';
import { server } from '../mocks/server';
import { AUTOSAVE_DEBOUNCE_MS } from '../features/review/draftSaver';
import { recordRequests } from '../features/review/testing/requests';
import {
  advance,
  criterion,
  expectAccessible,
  fakeClockUser,
  idle,
  installWorkspaceClock,
  openWorkspace,
  settle,
} from '../features/review/testing/workspace';
import { HEARTBEAT_MS } from '../features/review/useLease';
import { allowOffContractAnswers } from './contract';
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
const timeLeft = () => screen.getByRole('timer', { name: 'Time left' });
const saveStatus = () => screen.getByText(/^Draft:/).parentElement;
const radio = (group: string, name: string) =>
  within(criterion(group)).getByRole('radio', { name });
const rationale = (group: string) =>
  screen.getByRole('textbox', { name: `Rationale for ${group}` });

/** An owner takes rita off the project while she is reviewing. */
function removeRita() {
  const index = db.members.findIndex(
    (member) => member.project_id === ACTIVE_PROJECT_ID && member.user_id === db.sessionUserId,
  );
  if (index < 0) throw new Error('Expected rita to be a member');
  db.members.splice(index, 1);
}

/** What the mock, which answers as the backend does, says to this request. */
async function mockAnswer(request: Request): Promise<Response> {
  const answer = await getResponse(handlers, request);
  if (!answer) throw new Error(`No mock handler for ${request.method} ${request.url}`);
  return answer;
}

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

    // Not "Not submitted: Not found.", which says nothing: why, and what happens to the work.
    expect(screen.getByRole('alert')).toHaveTextContent(
      'You are no longer a member of this project. Nothing more can be saved or submitted',
    );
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

  it('M2-D3: a browser clock ahead of the API by more than the lease changes nothing', async () => {
    // The API's clock is 40 minutes behind this browser's: every `lease_expires_at` it sends
    // (its now + 30 minutes) is 10 minutes in the past here. It also says, in seconds by its
    // own clock, how long the lease runs, and that is all the page goes by.
    const skewed = (assignment: Record<string, unknown>) => ({
      ...assignment,
      lease_expires_at: new Date(Date.now() - 10 * MINUTE).toISOString(),
    });
    server.use(
      http.post('*/api/v1/projects/:pid/assignments/claim', async ({ request }) => {
        const answer = await mockAnswer(request);
        return HttpResponse.json(skewed((await answer.json()) as Record<string, unknown>));
      }),
      http.post('*/api/v1/assignments/:aid/heartbeat', async ({ request }) => {
        const answer = await mockAnswer(request);
        return HttpResponse.json(skewed((await answer.json()) as Record<string, unknown>));
      }),
    );
    await openWorkspace();

    // The countdown starts at the whole lease, not at "none".
    expect(timeLeft()).toHaveTextContent('30:00');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(heartbeats()).toHaveLength(0);

    await advance(HEARTBEAT_MS);
    for (let round = 0; round < 10; round += 1) await realPause(25);
    await idle(requests);

    // One regular heartbeat a minute, and the lease runs on from its answer.
    expect(heartbeats()).toHaveLength(1);
    expect(timeLeft()).toHaveTextContent('30:00');
    expect(screen.queryByText(/less than 2 minutes left/i)).not.toBeInTheDocument();
  });

  it('M2-D3: an answer that leaves no time at all is not answered with a stream of heartbeats', async () => {
    // Not something the API does: a heartbeat it accepts always leaves a whole lease. The page
    // must still not answer "extended, nothing left" with the next request, and so on.
    allowOffContractAnswers();
    let beats = 0;
    server.use(
      http.post('*/api/v1/assignments/:aid/heartbeat', async ({ request }) => {
        beats += 1;
        // A stop for the test, should the page never stop asking.
        if (beats > 25) return envelope(409, 'lease_expired', 'The lease has expired.');
        const answer = await mockAnswer(request);
        return HttpResponse.json({
          ...((await answer.json()) as Record<string, unknown>),
          lease_seconds_remaining: 0,
        });
      }),
    );
    await openWorkspace();

    await advance(HEARTBEAT_MS);
    for (let round = 0; round < 40 && beats <= 25; round += 1) await realPause(25);
    await idle(requests);

    expect(heartbeats()).toHaveLength(1);
    expect(timeLeft()).toHaveTextContent('none');
    // The next regular heartbeat asks again; nothing in between does.
    await advance(HEARTBEAT_MS);
    for (let round = 0; round < 10; round += 1) await realPause(25);
    await idle(requests);
    expect(heartbeats()).toHaveLength(2);
  });

  it('M2-D4: a draft the API refuses for good (404: no longer a member) is not reported as "Offline, will retry"', async () => {
    const { user } = await openWorkspace();
    await user.keyboard('4r');
    await user.keyboard('Names the wrong minister.{Escape}');
    await advance(AUTOSAVE_DEBOUNCE_MS);
    await idle(requests);
    removeRita();

    await user.keyboard('j3');
    await advance(AUTOSAVE_DEBOUNCE_MS);
    await idle(requests);
    expect(draftSaves()).toHaveLength(2);

    expect(saveStatus()).not.toHaveTextContent('Offline, will retry');
    expect(saveStatus()).toHaveTextContent('Not saved');
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('You are no longer a member of this project.');
    expect(alert).toHaveTextContent('Nothing more can be saved or submitted for this item.');
    expect(within(alert).getByRole('link', { name: 'Back to your projects' })).toHaveAttribute(
      'href',
      '/projects',
    );
    // What was typed is still on the page, to be copied.
    expect(radio('Accuracy', '4')).toBeChecked();
    expect(rationale('Accuracy')).toHaveValue('Names the wrong minister.');
    expect(radio('Coverage', '3')).toBeChecked();
    // Nothing is retried, however long the page stays open: no draft save, no heartbeat.
    await advance(5 * MINUTE);
    await idle(requests);
    expect(draftSaves()).toHaveLength(2);
    expect(heartbeats()).toHaveLength(0);
    // Not the "your time ran out, claim again" dialog: claiming again cannot work.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Claim again' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Submit and next' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Skip' })).toBeDisabled();
    // The shortcuts for submit and skip are off too.
    await user.keyboard('{Escape}{Control>}{Enter}{/Control}s');
    await idle(requests);
    expect(requests.to('POST', /\/(submit|release)$/)).toHaveLength(0);
  });

  it('M2-D4: a heartbeat answered 403 (no longer a reviewer) ends the session with the reason', async () => {
    await openWorkspace();
    const membership = db.members.find(
      (member) => member.project_id === ACTIVE_PROJECT_ID && member.user_id === db.sessionUserId,
    );
    if (!membership) throw new Error('Expected rita to be a member');
    membership.role = 'adjudicator';

    await advance(HEARTBEAT_MS);
    await idle(requests);

    expect(screen.getByRole('alert')).toHaveTextContent(
      'You are no longer a reviewer in this project.',
    );
    await advance(5 * MINUTE);
    await idle(requests);
    expect(heartbeats()).toHaveLength(1);
    expect(timeLeft()).toHaveTextContent('none');
  });

  it('M2-D4: a submit into a project archived meanwhile says so and keeps the review on the page', async () => {
    const { user } = await openWorkspace();
    await user.keyboard(COMPLETE);
    const project = db.projects.find((candidate) => candidate.id === ACTIVE_PROJECT_ID);
    if (!project) throw new Error('Missing the active fixture project');
    project.status = 'archived';

    await user.keyboard('{Control>}{Enter}{/Control}');
    await idle(requests);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('This project was archived.');
    expect(radio('Accuracy', '4')).toBeChecked();
    expect(rationale('Overall verdict')).toHaveValue('Needs a second source.');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Submit and next' })).toBeDisabled();
    // The copy in this browser stays: the server keeps the saved draft, this keeps the rest.
    expect(window.localStorage.getItem('kd.review-draft.4.7')).toContain('Needs a second source.');
    await expectAccessible(document.body);
  });

  it('M2-D4: skipping an item the reviewer may no longer touch says so instead of moving on', async () => {
    const { user } = await openWorkspace();
    removeRita();

    await user.keyboard('s');
    await idle(requests);

    expect(screen.getByRole('alert')).toHaveTextContent(
      'You are no longer a member of this project.',
    );
    expect(requests.to('POST', /\/assignments\/claim$/)).toHaveLength(1);
  });
});
