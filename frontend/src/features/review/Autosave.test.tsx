import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { db } from '../../mocks/fixtures/db';
import { server } from '../../mocks/server';
import { AUTOSAVE_DEBOUNCE_MS, AUTOSAVE_RETRY_MS } from './draftSaver';
import { recordRequests } from './testing/requests';
import {
  advance,
  criterion,
  idle,
  installWorkspaceClock,
  openWorkspace,
  settle,
} from './testing/workspace';

const requests = recordRequests();
installWorkspaceClock(requests);

const draftSaves = () => requests.to('PUT', /^\/assignments\/\d+\/draft$/);
const saveStatus = () => screen.getByText(/^Draft:/).parentElement;
const announcement = () =>
  screen.getAllByRole('status').find((status) => /offline|online/i.test(status.textContent ?? ''));

const empty = { value: null, rationale: '' };
const failing = (status?: number) =>
  http.put('*/api/v1/assignments/:aid/draft', () =>
    status === undefined
      ? HttpResponse.error()
      : HttpResponse.json(
          { error: { code: 'internal_error', message: 'Internal server error.' } },
          { status },
        ),
  );

function storedDraft() {
  const assignment = db.assignments.find((candidate) => candidate.status === 'claimed');
  if (!assignment) throw new Error('Expected a claimed assignment');
  return assignment.draft;
}

describe('draft autosave', () => {
  it('saves three quick edits with one request, 800 ms after the last one', async () => {
    const { user } = await openWorkspace();
    expect(saveStatus()).toHaveTextContent('Saved');

    await user.keyboard('4');
    await user.keyboard('j2');
    await user.keyboard('jjr');
    await user.keyboard('Wrong year.');

    expect(saveStatus()).toHaveTextContent('Saving…');
    await advance(AUTOSAVE_DEBOUNCE_MS - 1);
    expect(draftSaves()).toHaveLength(0);

    await advance(1);
    await idle(requests);

    expect(draftSaves()).toHaveLength(1);
    expect(draftSaves()[0]?.body).toEqual({
      scores: {
        '1': { value: 4, rationale: '' },
        '2': { value: 2, rationale: '' },
        '3': empty,
        '4': { value: null, rationale: 'Wrong year.' },
      },
      comment: '',
    });
    expect(saveStatus()).toHaveTextContent('Saved');
    expect(storedDraft().scores['1']).toEqual({ value: 4, rationale: '' });
  });

  it('starts the wait again with every edit', async () => {
    const { user } = await openWorkspace();

    await user.keyboard('1');
    await advance(500);
    await user.keyboard('2');
    await advance(500);
    await user.keyboard('3');
    await advance(AUTOSAVE_DEBOUNCE_MS - 1);
    expect(draftSaves()).toHaveLength(0);

    await advance(1);
    await idle(requests);
    expect(draftSaves().map((save) => (save.body as { scores: object }).scores)).toEqual([
      { '1': { value: 3, rationale: '' }, '2': empty, '3': empty, '4': empty },
    ]);
  });

  it('sends nothing when nothing changed, or when an edit was undone before the wait ended', async () => {
    const { user } = await openWorkspace();
    await advance(10_000);

    const comment = screen.getByRole('textbox', { name: 'Overall comment' });
    await user.type(comment, 'x');
    expect(saveStatus()).toHaveTextContent('Saving…');
    await user.keyboard('{Backspace}');

    expect(saveStatus()).toHaveTextContent('Saved');
    await advance(10_000);
    expect(draftSaves()).toHaveLength(0);
  });

  it('shows "Offline, will retry" when a save fails, and retries until it is through', async () => {
    server.use(failing());
    const { user } = await openWorkspace();

    await user.keyboard('5');
    await advance(AUTOSAVE_DEBOUNCE_MS);
    await settle(() => expect(saveStatus()).toHaveTextContent('Offline, will retry'));
    expect(draftSaves()).toHaveLength(1);
    expect(announcement()).toHaveTextContent(/^Offline\. Your draft is kept in this browser/);

    // Still failing: the second attempt comes after the first backoff, the third after the next.
    await advance(AUTOSAVE_RETRY_MS[0] - 1);
    expect(draftSaves()).toHaveLength(1);
    await advance(1);
    await idle(requests);
    expect(draftSaves()).toHaveLength(2);
    expect(saveStatus()).toHaveTextContent('Offline, will retry');

    server.resetHandlers();
    await advance(AUTOSAVE_RETRY_MS[1]);
    await idle(requests);

    expect(draftSaves()).toHaveLength(3);
    expect(saveStatus()).toHaveTextContent('Saved');
    expect(announcement()).toHaveTextContent('Back online. Draft saved.');
    expect(storedDraft().scores['1']).toEqual({ value: 5, rationale: '' });
  });

  it('treats a 500 like a lost connection, and the retry carries what was entered meanwhile', async () => {
    server.use(failing(500));
    const { user } = await openWorkspace();

    await user.keyboard('5');
    await advance(AUTOSAVE_DEBOUNCE_MS);
    await settle(() => expect(saveStatus()).toHaveTextContent('Offline, will retry'));

    server.resetHandlers();
    await user.keyboard('j1');
    expect(saveStatus()).toHaveTextContent('Offline, will retry');
    await advance(AUTOSAVE_DEBOUNCE_MS);
    await idle(requests);

    expect(draftSaves()).toHaveLength(2);
    expect(storedDraft().scores).toMatchObject({
      '1': { value: 5, rationale: '' },
      '2': { value: 1, rationale: '' },
    });
    expect(saveStatus()).toHaveTextContent('Saved');
  });

  it('retries at once when the browser reports that it is online again', async () => {
    server.use(failing());
    const { user } = await openWorkspace();
    await user.keyboard('5');
    await advance(AUTOSAVE_DEBOUNCE_MS);
    await settle(() => expect(saveStatus()).toHaveTextContent('Offline, will retry'));

    server.resetHandlers();
    window.dispatchEvent(new Event('online'));
    await idle(requests);

    expect(saveStatus()).toHaveTextContent('Saved');
    expect(draftSaves()).toHaveLength(2);
  });

  it('sends an edit made during a save in a second request, never two at once', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.put(
        '*/api/v1/assignments/:aid/draft',
        async () => {
          await held;
          return undefined;
        },
        { once: true },
      ),
    );
    const { user } = await openWorkspace();

    await user.keyboard('1');
    await advance(AUTOSAVE_DEBOUNCE_MS);
    await user.keyboard('2');
    await advance(AUTOSAVE_DEBOUNCE_MS);
    expect(draftSaves()).toHaveLength(1);

    release();
    await idle(requests);

    expect(draftSaves()).toHaveLength(2);
    expect(storedDraft().scores['1']).toEqual({ value: 2, rationale: '' });
    expect(saveStatus()).toHaveTextContent('Saved');
  });
});

describe('unsaved work', () => {
  it('is sent at once when the reviewer leaves the workspace', async () => {
    const { user } = await openWorkspace();
    await user.keyboard('3');

    await user.click(screen.getByRole('link', { name: 'Back to your queue' }));
    await idle(requests);

    expect(draftSaves()).toHaveLength(1);
    expect(storedDraft().scores['1']).toEqual({ value: 3, rationale: '' });
  });

  it('asks before the tab is closed, but only while something is unsaved', async () => {
    const { user } = await openWorkspace();
    const closing = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(closing()).toBe(false);

    await user.keyboard('3');
    expect(closing()).toBe(true);

    await advance(AUTOSAVE_DEBOUNCE_MS);
    await idle(requests);
    expect(closing()).toBe(false);
  });

  it('survives a reload while saving fails: the entries come back from this browser', async () => {
    server.use(failing());
    const first = await openWorkspace();
    await first.user.keyboard('4r');
    await first.user.keyboard('Names the wrong minister.');
    await advance(AUTOSAVE_DEBOUNCE_MS);
    await settle(() => expect(saveStatus()).toHaveTextContent('Offline, will retry'));

    first.unmount();
    await idle(requests);
    expect(storedDraft().scores).toEqual({});
    server.resetHandlers();

    await openWorkspace();

    expect(within(criterion('Accuracy')).getByRole('radio', { name: '4' })).toBeChecked();
    expect(screen.getByRole('textbox', { name: 'Rationale for Accuracy' })).toHaveValue(
      'Names the wrong minister.',
    );
    expect(screen.getByText(/kept in this browser.*were restored/)).toBeInTheDocument();

    await advance(AUTOSAVE_DEBOUNCE_MS);
    await idle(requests);
    expect(saveStatus()).toHaveTextContent('Saved');
    expect(storedDraft().scores['1']).toEqual({
      value: 4,
      rationale: 'Names the wrong minister.',
    });
    // The copy stays until the review is over, now marked as something the API has too.
    expect(window.localStorage.getItem('kd.review-draft.4.7')).toContain('"saved":true');
  });
});
