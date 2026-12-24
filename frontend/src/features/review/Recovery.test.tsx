import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { db } from '../../mocks/fixtures/db';
import { server } from '../../mocks/server';
import { recordRequests } from './testing/requests';
import {
  advance,
  criterion,
  expectAccessible,
  idle,
  installWorkspaceClock,
  openWorkspace,
  QUEUE,
  settle,
} from './testing/workspace';

const requests = recordRequests();
installWorkspaceClock(requests);

const ITEM = 7;
const assignmentsOfItem = () => db.assignments.filter(({ item_id }) => item_id === ITEM);
const currentAssignment = () => {
  const latest = assignmentsOfItem().at(-1);
  if (!latest) throw new Error('Expected an assignment for the item under review');
  return latest;
};
/** The lease runs out on the server while this client's clock still shows time. */
const expireLeaseOnServer = () => {
  currentAssignment().lease_expires_at = new Date(Date.now() - 1000).toISOString();
};
/** Another reviewer takes the last open slot of the item while it is back in the queue. */
const takeLastSlot = () => {
  const item = db.items.find(({ id }) => id === ITEM);
  if (!item) throw new Error('Expected the item under review');
  currentAssignment().status = 'expired';
  item.slots_taken = item.reviews_needed;
};

const radio = (group: string, name: string) =>
  within(criterion(group)).getByRole('radio', { name });
const rationale = (group: string) =>
  screen.getByRole('textbox', { name: `Rationale for ${group}` });
const comment = () => screen.getByRole('textbox', { name: 'Overall comment' });
const recovery = () => screen.getByRole('dialog', { name: 'Your time on this item ran out' });
const submits = () => requests.to('POST', /^\/assignments\/\d+\/submit$/);
const SUBMIT = '{Control>}{Enter}{/Control}';
const ENTRIES = '4j3j5j2rTwo claims are not in the article.{Escape}';

const EXPECTED = {
  scores: {
    '1': { value: 4, rationale: '' },
    '2': { value: 3, rationale: '' },
    '3': { value: 5, rationale: '' },
    '4': { value: 1, rationale: 'Two claims are not in the article.' },
  },
  comment: 'Checked against the source.',
};

/** Fill the review in, let it be saved, then lose the lease and add what was never saved. */
async function reviewThenLoseLease() {
  const view = await openWorkspace();
  await view.user.keyboard(ENTRIES);
  await advance(800);
  await idle(requests);
  expireLeaseOnServer();
  comment().focus();
  await view.user.keyboard('Checked against the source.');
  return view;
}

describe('a lease that expired', () => {
  it('opens the recovery dialog on submit, and after claiming again every entry is still there', async () => {
    const { user } = await reviewThenLoseLease();
    const first = currentAssignment().id;

    await user.keyboard(SUBMIT);
    await settle(recovery);

    expect(submits()).toHaveLength(1);
    expect(recovery()).toHaveTextContent('Nothing you entered is lost.');
    const claimAgain = within(recovery()).getByRole('button', { name: 'Claim again' });
    expect(claimAgain).toHaveFocus();

    await user.keyboard('{Enter}');
    await settle(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await idle(requests);

    // The same item under a new assignment, with everything that had been entered.
    const second = currentAssignment().id;
    expect(second).not.toBe(first);
    expect(screen.getByRole('heading', { level: 2, name: 'Item sum-0007' })).toBeInTheDocument();
    expect(radio('Accuracy', '4')).toBeChecked();
    expect(radio('Coverage', '3')).toBeChecked();
    expect(radio('Fluency', '5 Excellent')).toBeChecked();
    expect(radio('Overall verdict', 'Needs edits')).toBeChecked();
    expect(rationale('Overall verdict')).toHaveValue('Two claims are not in the article.');
    expect(comment()).toHaveValue('Checked against the source.');
    // Focus is back where the reviewer was, and the entries went to the new assignment at once.
    expect(comment()).toHaveFocus();
    expect(screen.getByRole('region', { name: 'Notifications' })).toHaveTextContent(
      'You have the item again. What you had entered is still here.',
    );
    expect(requests.to('PUT', `/assignments/${second}/draft`).at(-1)?.body).toEqual(EXPECTED);
    expect(screen.getByText('Saved')).toBeInTheDocument();
    expect(screen.getByRole('timer', { name: 'Time left' })).toHaveTextContent('30:00');

    await user.keyboard(SUBMIT);
    await settle(() => screen.getByRole('heading', { level: 2, name: 'Item sum-0014' }));

    expect(requests.to('POST', `/assignments/${second}/submit`)[0]?.body).toEqual(EXPECTED);
    expect(currentAssignment().status).toBe('submitted');
  });

  it('opens the dialog when an autosave is refused, without another keystroke', async () => {
    await reviewThenLoseLease();

    await advance(800);
    await settle(recovery);

    expect(submits()).toHaveLength(0);
    // The unsaved comment is in this browser, and no more saves go to the lost assignment.
    expect(window.localStorage.getItem('kd.review-draft.4.7')).toContain(
      'Checked against the source.',
    );
    const saves = requests.to('PUT', /draft$/).length;
    await advance(60_000);
    await idle(requests);
    expect(requests.to('PUT', /draft$/)).toHaveLength(saves);
  });

  it('can be put off: the dialog closes, a notice stays, and submitting asks again', async () => {
    const { user } = await reviewThenLoseLease();
    await user.keyboard(SUBMIT);
    await settle(recovery);

    await user.keyboard('{Escape}');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(comment()).toHaveFocus();
    expect(
      screen.getByText(/Your time on this item ran out\. What you entered is kept/),
    ).toBeVisible();
    expect(screen.getByText('Not saved')).toBeInTheDocument();

    // Still typing is fine and stays on the page; submitting cannot work, so it asks again.
    await user.keyboard(' More.');
    await user.keyboard(SUBMIT);
    expect(recovery()).toBeInTheDocument();
    expect(submits()).toHaveLength(1);

    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Claim again' }));
    await idle(requests);

    await settle(() => screen.getByText('Saved'));
    expect(comment()).toHaveValue('Checked against the source. More.');
    expect(screen.queryByText(/Your time on this item ran out/)).not.toBeInTheDocument();
  });

  it('says why claiming again failed and lets the reviewer try once more', async () => {
    const { user } = await reviewThenLoseLease();
    await user.keyboard(SUBMIT);
    await settle(recovery);
    server.use(
      http.post('*/api/v1/projects/:pid/assignments/claim', () => HttpResponse.error(), {
        once: true,
      }),
    );

    await user.keyboard('{Enter}');
    const alert = await settle(() => within(recovery()).getByRole('alert'));
    expect(alert).toHaveTextContent('Could not claim the item: Could not reach the server.');
    expect(comment()).toHaveValue('Checked against the source.');

    await user.click(within(recovery()).getByRole('button', { name: 'Claim again' }));
    await settle(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(radio('Accuracy', '4')).toBeChecked();
  });

  it('keeps the entries in the browser when the reviewer leaves, and restores them later', async () => {
    const { user, router } = await reviewThenLoseLease();
    await user.keyboard(SUBMIT);
    await settle(recovery);

    await user.click(within(recovery()).getByRole('button', { name: 'Back to your queue' }));
    await settle(() => expect(router.state.location.pathname).toBe(QUEUE));
    await idle(requests);

    await user.click(await settle(() => screen.getByRole('link', { name: /reviewing$/ })));
    await settle(() => screen.getByRole('heading', { level: 2, name: 'Item sum-0007' }));

    expect(radio('Overall verdict', 'Needs edits')).toBeChecked();
    expect(rationale('Overall verdict')).toHaveValue('Two claims are not in the article.');
    expect(comment()).toHaveValue('Checked against the source.');
    // The comment was never saved; this browser had it, and says where it came from.
    expect(
      screen.getByText(
        'Entries kept in this browser, which the server did not have, were restored.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/the draft you had saved then was restored/i),
    ).not.toBeInTheDocument();
  });

  it('shows what was entered when the item went to someone else meanwhile', async () => {
    const { user } = await reviewThenLoseLease();
    await user.keyboard(SUBMIT);
    await settle(recovery);
    takeLastSlot();

    await user.keyboard('{Enter}');
    await settle(() => screen.getByRole('heading', { level: 2, name: 'Item sum-0014' }));

    const kept = screen.getByRole('region', { name: 'Your entries for item sum-0007' });
    expect(kept).toHaveTextContent('Item sum-0007 could not be claimed again');
    expect(kept).toHaveTextContent('Accuracy4');
    expect(kept).toHaveTextContent('Overall verdictNeeds editsTwo claims are not in the article.');
    expect(kept).toHaveTextContent('Overall commentChecked against the source.');
    // The new item starts clean: the other item's entries are shown, not applied.
    expect(screen.getByText('0 of 4 scored')).toBeInTheDocument();
    expect(comment()).toHaveValue('');

    await user.click(within(kept).getByRole('button', { name: 'Discard these entries' }));
    expect(screen.queryByRole('region', { name: /Your entries/ })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Item sum-0014' })).toHaveFocus();
    expect(window.localStorage.getItem('kd.review-draft.4.7')).toBeNull();
  });

  it('moves on when the review turns out to be submitted already', async () => {
    const { user } = await openWorkspace();
    await user.keyboard(ENTRIES);
    await advance(800);
    await idle(requests);
    // The same review, submitted from another tab.
    Object.assign(currentAssignment(), {
      status: 'submitted',
      submitted_at: new Date().toISOString(),
    });
    const item = db.items.find(({ id }) => id === ITEM);
    if (item) item.submitted_count += 1;

    await user.keyboard(SUBMIT);
    await settle(() => screen.getByRole('heading', { level: 2, name: 'Item sum-0014' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Notifications' })).toHaveTextContent(
      'Your review of sum-0007 had already been submitted from another tab or device. What was entered here was not used.',
    );
  });

  it('says so when the item was skipped from another tab, and leads on to the next item', async () => {
    const { user } = await openWorkspace();
    await user.keyboard(ENTRIES);
    await advance(800);
    await idle(requests);
    // The same item, skipped from another tab.
    currentAssignment().status = 'released';
    const item = db.items.find(({ id }) => id === ITEM);
    if (item) item.slots_taken -= 1;

    await user.keyboard(SUBMIT);
    const dialog = await settle(() =>
      screen.getByRole('dialog', { name: 'This item was given back' }),
    );

    // Not "your time ran out": it did not.
    expect(dialog).toHaveTextContent('Nothing you entered is lost.');
    expect(dialog).toHaveTextContent('skipped from another tab or device');
    await user.click(within(dialog).getByRole('button', { name: 'Next item' }));

    // A skipped item is not handed straight back: the next one comes up, with the entries
    // made for the other one shown beside it.
    await settle(() =>
      expect(screen.getByRole('heading', { level: 2, name: /^Item / })).not.toHaveTextContent(
        'sum-0007',
      ),
    );
    expect(screen.getByRole('region', { name: 'Your entries for item sum-0007' })).toBeVisible();
  });

  it('has no accessibility violations in the recovery dialog', async () => {
    const { user } = await reviewThenLoseLease();
    await user.keyboard(SUBMIT);
    await settle(recovery);

    await expectAccessible(document.body);
  });
});
