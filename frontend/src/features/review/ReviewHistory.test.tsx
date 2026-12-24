import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { claimAssignment } from '../../api/hooks/assignments';
import { db, signInAs } from '../../mocks/fixtures/db';
import { ACTIVE_PROJECT_ID } from '../../mocks/fixtures/projects';
import { server } from '../../mocks/server';
import { expectNoAxeViolations, renderApp } from '../../test/utils';
import { recordRequests } from './testing/requests';

const REVIEWER = 'rita@kappa.test';
const HOME = `/projects/${ACTIVE_PROJECT_ID}/review`;

const requests = recordRequests();

const history = () => screen.findByRole('table', { name: 'Your submitted reviews' });

/** Give Rita `count` more submitted reviews, on items 10, 11, … */
function submitMore(count: number) {
  const seed = db.assignments[0];
  if (!seed) throw new Error('Expected a seeded review');
  for (let index = 0; index < count; index += 1) {
    db.assignments.push({
      ...seed,
      id: 100 + index,
      item_id: 10 + index,
      submitted_at: new Date(Date.UTC(2026, 1, 1, 10, index)).toISOString(),
    });
  }
}

describe('review history', () => {
  it('lists the reviews the reviewer submitted, newest first, each linking to its detail', async () => {
    signInAs(REVIEWER);
    const { container } = renderApp(HOME);

    const rows = within(await history())
      .getAllByRole('row')
      .slice(1);
    expect(rows.map((row) => within(row).getByRole('rowheader').textContent)).toEqual([
      'sum-0006',
      'sum-0003',
    ]);
    expect(within(rows[0] as HTMLElement).getByRole('link')).toHaveAccessibleName(
      'Your review of sum-0006',
    );
    expect(within(rows[0] as HTMLElement).getByRole('link')).toHaveAttribute(
      'href',
      `${HOME}/history/2`,
    );
    expect(screen.getByText('Showing all 2 reviews')).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it('loads more reviews on request', async () => {
    signInAs(REVIEWER);
    submitMore(30);
    const { user } = renderApp(HOME);

    expect(within(await history()).getAllByRole('row')).toHaveLength(26);
    expect(screen.getByText('Showing the first 25 reviews')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Load more' }));

    expect(await screen.findByText('Showing all 32 reviews')).toBeInTheDocument();
    expect(within(await history()).getAllByRole('row')).toHaveLength(33);
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('says so when nothing has been submitted yet', async () => {
    signInAs('ravi@kappa.test');
    const { container } = renderApp(HOME);

    expect(
      await screen.findByText('You have not submitted a review in this project yet.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it('shows an error state with a working Retry when the history fails to load', async () => {
    signInAs(REVIEWER);
    server.use(
      http.get('*/api/v1/projects/:pid/assignments/mine', () => HttpResponse.error(), {
        once: true,
      }),
    );
    const { user } = renderApp(HOME);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load your reviews');
    // The queue above it is not affected.
    expect(await screen.findByRole('link', { name: 'Start reviewing' })).toBeInTheDocument();

    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await history()).toBeInTheDocument();
  });
});

describe('a submitted review', () => {
  it('opens from the history and shows the item with the scores given, read-only', async () => {
    signInAs(REVIEWER);
    const { user, container } = renderApp(HOME);

    await user.click(await screen.findByRole('link', { name: 'Your review of sum-0003' }));

    const heading = await screen.findByRole('heading', {
      level: 2,
      name: 'Your review of sum-0003',
    });
    expect(heading).toHaveFocus();
    const item = screen.getByRole('region', { name: 'Item under review' });
    expect(within(item).getByRole('heading', { name: 'Response' })).toBeInTheDocument();
    const scores = screen.getByRole('region', { name: 'Your scores' });
    expect(scores).toHaveTextContent('Accuracy4');
    expect(scores).toHaveTextContent('Coverage3Leaves out the second half of the article.');
    expect(scores).toHaveTextContent('Fluency5 Excellent');
    expect(scores).toHaveTextContent(
      'Overall verdictNeeds editsAccurate, but the omission has to be fixed first.',
    );
    expect(scores).toHaveTextContent(
      'Overall commentThe source article was itself hard to follow.',
    );
    expect(scores).toHaveTextContent('A submitted review cannot be changed.');
    // To read, not to edit: no form control, and nothing is sent.
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(requests.all.filter(({ method }) => method !== 'GET')).toEqual([]);
    // A blind project: the model is named nowhere.
    expect(container).not.toHaveTextContent(/model/i);
    await expectNoAxeViolations(container);

    await user.click(screen.getByRole('link', { name: 'Back to your queue' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Review' })).toBeInTheDocument();
  });

  it('says there is no such review for an address that is not one of theirs', async () => {
    signInAs('ravi@kappa.test');
    const { container } = renderApp(`${HOME}/history/1`);

    expect(await screen.findByText('No such review')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Your scores' })).not.toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it('asks nothing of the API for an address that cannot be a review', async () => {
    signInAs(REVIEWER);
    renderApp(`${HOME}/history/abc`);

    expect(await screen.findByText('No such review')).toBeInTheDocument();
    expect(requests.all.filter(({ path }) => path.startsWith('/assignments'))).toEqual([]);
  });

  it('points to the workspace for a review that is still in progress', async () => {
    signInAs(REVIEWER);
    const claimed = await claimAssignment(ACTIVE_PROJECT_ID);
    if (!claimed) throw new Error('Expected an item to claim');
    renderApp(`${HOME}/history/${claimed.id}`);

    expect(await screen.findByText(/this review is not submitted yet/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Continue it in the workspace.' })).toHaveAttribute(
      'href',
      `${HOME}/work`,
    );
  });

  it('shows an error state with a working Retry when the review fails to load', async () => {
    signInAs(REVIEWER);
    server.use(http.get('*/api/v1/assignments/:aid', () => HttpResponse.error(), { once: true }));
    const { user } = renderApp(`${HOME}/history/2`);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load your review');
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));

    expect(
      await screen.findByRole('heading', { level: 2, name: 'Your review of sum-0006' }),
    ).toBeInTheDocument();
  });

  it('tells an owner that only reviewers have reviews here, and requests nothing', async () => {
    signInAs('olivia@kappa.test');
    renderApp(`${HOME}/history/1`);

    expect(
      await screen.findByText(/only reviewers of this project have reviews here/i),
    ).toBeVisible();
    expect(requests.all.filter(({ path }) => path.startsWith('/assignments'))).toEqual([]);
  });
});
