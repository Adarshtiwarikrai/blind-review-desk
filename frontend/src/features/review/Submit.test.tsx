import { fireEvent, screen, within } from '@testing-library/react';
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
  WORK,
} from './testing/workspace';

const requests = recordRequests();
installWorkspaceClock(requests);

const submits = () => requests.to('POST', /^\/assignments\/\d+\/submit$/);
const radio = (group: string, name: string) =>
  within(criterion(group)).getByRole('radio', { name });
const rationale = (group: string) =>
  screen.getByRole('textbox', { name: `Rationale for ${group}` });
const comment = () => screen.getByRole('textbox', { name: 'Overall comment' });
const submitButton = () => screen.getByRole('button', { name: 'Submit and next' });
const notifications = () => screen.getByRole('region', { name: 'Notifications' });
const itemHeading = (id: string) => screen.getByRole('heading', { level: 2, name: `Item ${id}` });
const anyItemHeading = () => screen.getByRole('heading', { level: 2, name: /^Item / });

const unprocessable = (details: { field: string; issue: string }[]) =>
  http.post(
    '*/api/v1/assignments/:aid/submit',
    () =>
      HttpResponse.json(
        { error: { code: 'validation_failed', message: 'Some fields are invalid.', details } },
        { status: 422 },
      ),
    { once: true },
  );

/** Score all four criteria from the keyboard; the verdict (rationale required) gets its text. */
const COMPLETE = '4j3j5j2rNeeds a second source.{Escape}';

describe('submitting a review', () => {
  it('completes a four-criterion review with the keyboard alone and sends exactly this', async () => {
    const { user } = await openWorkspace();

    await user.keyboard('4');
    await user.keyboard('j3r');
    await user.keyboard('Leaves out the second half.{Escape}');
    await user.keyboard('j5');
    await user.keyboard('j2r');
    await user.keyboard('  Two claims are not in the article. ');
    await user.keyboard('{Control>}{Enter}{/Control}');
    await idle(requests);

    expect(submits()).toHaveLength(1);
    expect(submits()[0]?.body).toEqual({
      scores: {
        '1': { value: 4, rationale: '' },
        '2': { value: 3, rationale: 'Leaves out the second half.' },
        '3': { value: 5, rationale: '' },
        '4': { value: 1, rationale: 'Two claims are not in the article.' },
      },
      comment: '',
    });
    expect(db.assignments.find((assignment) => assignment.item_id === 7)).toMatchObject({
      status: 'submitted',
      reviewer_id: 4,
    });

    // On to the next item, with focus on its heading and a clean form.
    await settle(() => itemHeading('sum-0014'));
    expect(itemHeading('sum-0014')).toHaveFocus();
    expect(notifications()).toHaveTextContent('Review of sum-0007 submitted.');
    expect(screen.getByText('Item sum-0014 is ready to review.')).toHaveAttribute('role', 'status');
    expect(screen.getByText('0 of 4 scored')).toBeInTheDocument();
    expect(requests.to('POST', /claim$/)).toHaveLength(2);
  });

  it('submits with Cmd+Enter from the comment field, comment included', async () => {
    const { user } = await openWorkspace();
    await user.keyboard(COMPLETE);

    comment().focus();
    await user.keyboard(' Source article was hard to follow.{Meta>}{Enter}{/Meta}');
    await idle(requests);

    expect(submits()[0]?.body).toMatchObject({ comment: 'Source article was hard to follow.' });
    await settle(() => itemHeading('sum-0014'));
  });

  it('sends no draft save and no heartbeat for a review that is in', async () => {
    const { user } = await openWorkspace();
    await user.keyboard(COMPLETE);
    await user.keyboard('{Control>}{Enter}{/Control}');
    await settle(() => itemHeading('sum-0014'));
    const submittedId = db.assignments.find((assignment) => assignment.item_id === 7)?.id;

    await advance(61_000);
    await idle(requests);

    const about = (path: string) => path.startsWith(`/assignments/${submittedId}/`);
    expect(requests.all.filter(({ path }) => about(path)).map(({ path }) => path)).toEqual([
      `/assignments/${submittedId}/submit`,
    ]);
    expect(window.localStorage).toHaveLength(0);
  });

  it('does not submit on a plain Enter', async () => {
    const { user } = await openWorkspace();
    await user.keyboard(COMPLETE);

    await user.keyboard('{Enter}');
    await advance(5000);
    await idle(requests);

    expect(submits()).toHaveLength(0);
    expect(itemHeading('sum-0007')).toBeInTheDocument();
  });

  it('says so when the queue is empty after the last review', async () => {
    db.items.forEach((item) => {
      if (item.id !== 7) item.status = 'resolved';
    });
    const { user } = await openWorkspace();
    await user.keyboard(COMPLETE);

    submitButton().focus();
    await user.keyboard('{Enter}');

    const heading = await settle(() =>
      screen.getByRole('heading', { level: 2, name: 'No more items' }),
    );
    expect(heading).toHaveFocus();
    expect(screen.getByText('Nothing left to review')).toBeInTheDocument();
  });
});

describe('validation before a submit', () => {
  it('blocks the submit with a message on every field that needs one, and sends nothing', async () => {
    const { user } = await openWorkspace();
    await user.keyboard('4jj5j2');

    await user.keyboard('{Control>}{Enter}{/Control}');

    expect(submits()).toHaveLength(0);
    const coverage = criterion('Coverage');
    expect(coverage).toBeInvalid();
    expect(coverage).toHaveAccessibleDescription(
      'Does it include the main points? Choose a value.',
    );
    expect(rationale('Overall verdict')).toBeInvalid();
    expect(rationale('Overall verdict')).toHaveAccessibleDescription(
      'Say why you chose this value. This criterion needs a rationale.',
    );
    expect(criterion('Accuracy')).not.toBeInvalid();
    expect(rationale('Accuracy')).not.toBeInvalid();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Not submitted: 2 fields need your attention.',
    );
    // Focus is on the first field to fix, ready for a digit.
    expect(radio('Coverage', '1 Poor')).toHaveFocus();

    await user.keyboard('3');
    expect(coverage).not.toBeInvalid();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(rationale('Overall verdict')).toBeInvalid();
  });

  it('treats a rationale of blanks as empty, and submits once it is filled in', async () => {
    const { user } = await openWorkspace();
    await user.keyboard('4j3j5j2r');
    await user.keyboard('   ');

    await user.click(submitButton());
    expect(submits()).toHaveLength(0);
    expect(rationale('Overall verdict')).toHaveFocus();
    expect(screen.getByRole('alert')).toHaveTextContent('1 field needs your attention');

    await user.keyboard('Reads fine but invents a quote.{Control>}{Enter}{/Control}');
    await idle(requests);

    expect(submits()).toHaveLength(1);
    await settle(() => itemHeading('sum-0014'));
  });

  it('enforces the length limits of the rationale and the comment', async () => {
    const { user } = await openWorkspace();
    await user.keyboard(COMPLETE);
    fireEvent.change(rationale('Fluency'), { target: { value: 'r'.repeat(2001) } });
    fireEvent.change(comment(), { target: { value: 'c'.repeat(4001) } });

    await user.click(submitButton());

    expect(submits()).toHaveLength(0);
    expect(rationale('Fluency')).toHaveAccessibleDescription(
      'Enter at most 2000 characters (now 2001).',
    );
    expect(comment()).toHaveAccessibleDescription(/Enter at most 4000 characters \(now 4001\)\.$/);
    expect(rationale('Fluency')).toHaveFocus();
  });

  it('has no accessibility violations while the messages show', async () => {
    const { user, container } = await openWorkspace();

    await user.click(submitButton());

    expect(screen.getByRole('alert')).toHaveTextContent('5 fields need your attention');
    await expectAccessible(container);
  });
});

describe('a submit the API refuses', () => {
  it('maps the details of a 422 onto the fields they name and keeps every entry', async () => {
    server.use(
      unprocessable([
        { field: 'scores.2.value', issue: 'Must be a whole number from 1 to 5.' },
        { field: 'scores.4.rationale', issue: 'A rationale is required.' },
        { field: 'comment', issue: 'Must be at most 4000 characters.' },
      ]),
    );
    const { user } = await openWorkspace();
    await user.keyboard(COMPLETE);

    await user.keyboard('{Control>}{Enter}{/Control}');
    await idle(requests);

    expect(criterion('Coverage')).toBeInvalid();
    expect(criterion('Coverage')).toHaveAccessibleDescription(
      'Does it include the main points? Must be a whole number from 1 to 5.',
    );
    expect(rationale('Overall verdict')).toHaveAccessibleDescription(
      'Say why you chose this value. A rationale is required.',
    );
    expect(comment()).toHaveAccessibleDescription(/Must be at most 4000 characters\.$/);
    expect(criterion('Accuracy')).not.toBeInvalid();
    expect(criterion('Fluency')).not.toBeInvalid();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(radio('Coverage', '3')).toHaveFocus();
    expect(radio('Coverage', '3')).toBeChecked();
    expect(rationale('Overall verdict')).toHaveValue('Needs a second source.');
    expect(itemHeading('sum-0007')).toBeInTheDocument();

    // The same review goes through once the API accepts it.
    await user.keyboard('{Control>}{Enter}{/Control}');
    await settle(() => itemHeading('sum-0014'));
    expect(submits()).toHaveLength(2);
  });

  it('shows a detail about something the form has no field for above the buttons', async () => {
    server.use(
      unprocessable([
        { field: 'scores.1', issue: 'Choose a value.' },
        { field: 'scores.99.value', issue: 'No such criterion in this rubric.' },
      ]),
    );
    const { user } = await openWorkspace();
    await user.keyboard(COMPLETE);

    await user.click(submitButton());
    await idle(requests);

    expect(criterion('Accuracy')).toHaveAccessibleDescription(/Choose a value\.$/);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Not submitted: scores.99.value: No such criterion in this rubric.',
    );
  });

  it('keeps the review and says why when the server cannot be reached, then submits', async () => {
    server.use(
      http.post('*/api/v1/assignments/:aid/submit', () => HttpResponse.error(), { once: true }),
    );
    const { user } = await openWorkspace();
    await user.keyboard(COMPLETE);
    submitButton().focus();

    await user.keyboard('{Enter}');
    const alert = await settle(() => screen.getByRole('alert'));

    expect(alert).toHaveTextContent('Not submitted: Could not reach the server.');
    expect(alert).toHaveTextContent('What you entered is kept');
    expect(submitButton()).toHaveFocus();
    expect(radio('Accuracy', '4')).toBeChecked();

    await user.keyboard('{Enter}');
    await settle(() => itemHeading('sum-0014'));
    expect(submits()).toHaveLength(2);
  });
});

describe('skipping an item', () => {
  const releases = () => requests.to('POST', /^\/assignments\/\d+\/release$/);

  it('gives an untouched item back with s and moves on to the next item', async () => {
    const { user, router } = await openWorkspace();

    await user.keyboard('s');
    await idle(requests);

    expect(releases()).toHaveLength(1);
    expect(notifications()).toHaveTextContent('Item sum-0007 went back to the queue.');
    expect(db.assignments.find((assignment) => assignment.item_id === 7)?.status).toBe('released');
    // Skip means "someone else, or later": the queue hands out another item, not this one again.
    await settle(() => expect(anyItemHeading()).not.toHaveTextContent('sum-0007'));
    expect(router.state.location.pathname).toBe(WORK);
    expect(screen.queryByText(/you skipped this item earlier/i)).not.toBeInTheDocument();
  });

  it('says so when the only item left is one skipped earlier, and does not loop on it', async () => {
    const { user, router } = await openWorkspace();
    // Everything else is taken: the item about to be skipped is all that is left for Rita.
    for (const item of db.items) {
      if (item.id !== 7) item.slots_taken = item.reviews_needed;
    }
    await user.keyboard('s');
    await idle(requests);

    // The queue cannot dead-end on a skipped item: it comes back, and says why.
    await settle(() => itemHeading('sum-0007'));
    expect(screen.getByText(/you skipped this item earlier/i)).toBeVisible();
    expect(releases()).toHaveLength(1);

    // Skipping it again does not hand it straight back a third time.
    await user.keyboard('s');
    await idle(requests);
    expect(releases()).toHaveLength(2);
    await settle(() => expect(router.state.location.pathname).toBe(QUEUE));
    await settle(() => screen.getByRole('link', { name: 'Review skipped item' }));
    expect(
      screen.getByText(/the only item left for you is one you skipped earlier/i),
    ).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Start reviewing' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Review' })).toHaveFocus();
  });

  it('asks first when something was entered, and discards it only on confirmation', async () => {
    const { user } = await openWorkspace();
    await user.keyboard('4');
    await advance(800);
    await idle(requests);

    await user.click(screen.getByRole('button', { name: 'Skip' }));
    const dialog = screen.getByRole('dialog', { name: 'Skip this item?' });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();

    await user.keyboard('{Enter}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(releases()).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Skip' })).toHaveFocus();
    expect(radio('Accuracy', '4')).toBeChecked();

    await user.keyboard('{Enter}');
    await user.click(screen.getByRole('button', { name: 'Skip item' }));
    await idle(requests);

    expect(releases()).toHaveLength(1);
    await settle(() => expect(anyItemHeading()).not.toHaveTextContent('sum-0007'));
    expect(window.localStorage).toHaveLength(0);
  });

  it('shows why an item could not be skipped and keeps it', async () => {
    server.use(http.post('*/api/v1/assignments/:aid/release', () => HttpResponse.error()));
    const { user } = await openWorkspace();

    await user.keyboard('s');
    await settle(() => expect(notifications()).toHaveTextContent('Could not skip'));

    expect(itemHeading('sum-0007')).toBeInTheDocument();
    expect(db.assignments.find((assignment) => assignment.item_id === 7)?.status).toBe('claimed');
  });
});
