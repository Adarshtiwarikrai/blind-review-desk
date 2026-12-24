import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { db, signInAs } from '../../mocks/fixtures/db';
import { MODEL_LABELS } from '../../mocks/fixtures/items';
import { ACTIVE_PROJECT_ID } from '../../mocks/fixtures/projects';
import { server } from '../../mocks/server';
import { renderApp } from '../../test/utils';
import { recordRequests } from './testing/requests';
import {
  criterion,
  expectAccessible,
  fakeClockUser,
  openWorkspace,
  QUEUE,
  settle,
  installWorkspaceClock,
  WORK,
} from './testing/workspace';

const requests = recordRequests();
installWorkspaceClock(requests);

function activeProject() {
  const project = db.projects.find((candidate) => candidate.id === ACTIVE_PROJECT_ID);
  if (!project) throw new Error('Expected the active project');
  return project;
}

describe('review workspace', () => {
  it('claims the next item and shows it beside the rubric', async () => {
    const { container } = await openWorkspace();

    expect(screen.getByRole('heading', { level: 2, name: 'Item sum-0007' })).toBeInTheDocument();
    const item = screen.getByRole('region', { name: 'Item under review' });
    expect(within(item).getByText('Summarise article 7 in two sentences.')).toBeInTheDocument();
    expect(within(item).getByText('Summary of article 7.')).toBeInTheDocument();

    const review = screen.getByRole('form', { name: 'Your review' });
    const cards = within(within(review).getByRole('list', { name: 'Criteria' })).getAllByRole(
      'listitem',
    );
    expect(cards).toHaveLength(4);
    expect(requests.to('POST', `/projects/${ACTIVE_PROJECT_ID}/assignments/claim`)).toHaveLength(1);
    await expectAccessible(container);
  });

  it('offers every criterion as a required radio group with its scale and description', async () => {
    await openWorkspace();

    const accuracy = criterion('Accuracy');
    expect(accuracy).toBeRequired();
    expect(accuracy).toHaveAccessibleDescription(
      'Does the summary state only what the article says?',
    );
    expect(
      within(accuracy)
        .getAllByRole('radio')
        .map((radio) => radio.closest('label')?.textContent),
    ).toEqual(['11 Poor', '22', '33', '44', '55 Excellent']);
    expect(within(accuracy).getByRole('radio', { name: '5 Excellent' })).not.toBeChecked();

    const verdict = criterion('Overall verdict');
    expect(within(verdict).getAllByRole('radio')).toHaveLength(3);
    expect(within(verdict).getByRole('radio', { name: 'Needs edits' })).toBeInTheDocument();
  });

  it('marks the rationale that is required and leaves the others optional', async () => {
    await openWorkspace();

    expect(screen.getByRole('textbox', { name: 'Rationale for Overall verdict' })).toBeRequired();
    expect(screen.getByRole('textbox', { name: 'Rationale for Accuracy' })).not.toBeRequired();
    expect(screen.getByRole('textbox', { name: 'Overall comment' })).not.toBeRequired();
  });

  it('counts the criteria that have a value', async () => {
    const { user } = await openWorkspace();
    const progress = screen.getByRole('progressbar', { name: 'Criteria scored' });
    expect(progress).toHaveValue(0);
    expect(screen.getByText('0 of 4 scored')).toBeInTheDocument();

    await user.click(within(criterion('Accuracy')).getByRole('radio', { name: '4' }));
    await user.click(within(criterion('Overall verdict')).getByRole('radio', { name: 'Reject' }));

    expect(within(criterion('Accuracy')).getByRole('radio', { name: '4' })).toBeChecked();
    expect(progress).toHaveValue(2);
    expect(screen.getByText('2 of 4 scored')).toBeInTheDocument();
  });

  it('opens the draft the reviewer had saved for the item', async () => {
    signInAs('rita@kappa.test');
    db.assignments.push({
      id: 50,
      item_id: 7,
      project_id: ACTIVE_PROJECT_ID,
      reviewer_id: 4,
      status: 'claimed',
      draft: { scores: { '2': { value: 3, rationale: 'Misses the ending.' } }, comment: 'Odd one' },
      claimed_at: '2026-03-02T08:50:00Z',
      lease_expires_at: '2026-03-02T09:20:00Z',
      submitted_at: null,
      skipped_before: false,
      draft_recovered: false,
    });
    await openWorkspace();

    expect(within(criterion('Coverage')).getByRole('radio', { name: '3' })).toBeChecked();
    expect(screen.getByRole('textbox', { name: 'Rationale for Coverage' })).toHaveValue(
      'Misses the ending.',
    );
    expect(screen.getByRole('textbox', { name: 'Overall comment' })).toHaveValue('Odd one');
    expect(screen.getByText('1 of 4 scored')).toBeInTheDocument();
  });
});

describe('blind review', () => {
  it('has no model label anywhere in the page of a blind project', async () => {
    await openWorkspace();

    for (const label of MODEL_LABELS) expect(document.body.innerHTML).not.toContain(label);
    expect(screen.queryByText('Model')).not.toBeInTheDocument();
  });

  it('shows the model label when the project is not blind', async () => {
    activeProject().blind_model_labels = false;
    await openWorkspace();

    const item = screen.getByRole('region', { name: 'Item under review' });
    expect(within(item).getByText('Model').nextElementSibling).toHaveTextContent('atlas-1');
  });
});

describe('workspace states', () => {
  it('says so when nothing is left to review, and checks again on request', async () => {
    const open = db.items.filter((item) => item.status === 'open');
    open.forEach((item) => (item.slots_taken = item.reviews_needed));
    signInAs('rita@kappa.test');
    renderApp(WORK);
    const user = fakeClockUser();

    await settle(() => screen.getByText('Nothing left to review'));
    expect(screen.getByRole('heading', { level: 2, name: 'No more items' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to your queue' })).toHaveAttribute('href', QUEUE);

    open.forEach((item) => (item.slots_taken = 0));
    await user.click(screen.getByRole('button', { name: 'Check again' }));

    await settle(() => screen.getByRole('heading', { level: 2, name: 'Item sum-0007' }));
  });

  it('has no accessibility violations in the empty state', async () => {
    db.items.forEach((item) => (item.slots_taken = item.reviews_needed));
    signInAs('rita@kappa.test');
    const { container } = renderApp(WORK);

    await settle(() => screen.getByText('Nothing left to review'));
    await expectAccessible(container);
  });

  it('shows an error state with a working Retry when the claim fails', async () => {
    server.use(
      http.post(
        '*/api/v1/projects/:pid/assignments/claim',
        () =>
          HttpResponse.json(
            { error: { code: 'internal_error', message: 'Internal server error.' } },
            { status: 500 },
          ),
        { once: true },
      ),
    );
    signInAs('rita@kappa.test');
    renderApp(WORK);
    const user = fakeClockUser();

    const alert = await settle(() => screen.getByRole('alert'));
    expect(alert).toHaveTextContent('Could not get an item');
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));

    await settle(() => screen.getByRole('heading', { level: 2, name: 'Item sum-0007' }));
  });

  it('claims nothing for a member who is not a reviewer', async () => {
    signInAs('olivia@kappa.test');
    renderApp(WORK);

    await settle(() => screen.getByText(/only reviewers of this project are handed items/i));
    expect(requests.to('POST', /claim$/)).toEqual([]);
  });

  it('claims nothing while the project is not active', async () => {
    activeProject().status = 'archived';
    signInAs('rita@kappa.test');
    renderApp(WORK);

    await settle(() => screen.getByText(/only while a project is active/i));
    expect(requests.to('POST', /claim$/)).toEqual([]);
  });
});
