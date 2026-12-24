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

/** The number shown under a caption of the queue summary, once it has loaded. */
async function stat(name: string): Promise<HTMLElement> {
  const value = (await screen.findByText(name)).nextElementSibling;
  if (!(value instanceof HTMLElement)) throw new Error(`No value for "${name}"`);
  return value;
}

describe('reviewer home', () => {
  it('shows what is waiting for the reviewer and the way into the workspace', async () => {
    signInAs(REVIEWER);
    const { container } = renderApp(HOME);

    const start = await screen.findByRole('link', { name: 'Start reviewing' });
    expect(start).toHaveAttribute('href', `${HOME}/work`);
    expect(await stat('Waiting for you')).toHaveTextContent('36');
    expect(await stat('Submitted by you')).toHaveTextContent('2');
    expect(screen.getByRole('heading', { level: 2, name: 'Review' })).toBeInTheDocument();
    expect(
      within(screen.getByRole('navigation', { name: 'Project' })).getByRole('link', {
        name: 'Review',
      }),
    ).toHaveAttribute('aria-current', 'page');
    await expectNoAxeViolations(container);
  });

  it('offers to resume the item the reviewer has in progress', async () => {
    signInAs(REVIEWER);
    await claimAssignment(ACTIVE_PROJECT_ID);
    renderApp(HOME);

    expect(await screen.findByRole('link', { name: 'Resume review' })).toHaveAttribute(
      'href',
      `${HOME}/work`,
    );
    expect(screen.getByText(/you have an item in progress/i)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Start reviewing' })).not.toBeInTheDocument();
  });

  it('explains an empty queue and checks again on request', async () => {
    signInAs(REVIEWER);
    const items = db.items.filter((item) => item.status === 'open');
    items.forEach((item) => (item.slots_taken = item.reviews_needed));
    const { user, container } = renderApp(HOME);

    expect(await screen.findByText('Nothing to review right now')).toBeInTheDocument();
    expect(await stat('Waiting for you')).toHaveTextContent('0');
    expect(screen.queryByRole('link', { name: 'Start reviewing' })).not.toBeInTheDocument();
    await expectNoAxeViolations(container);

    items.forEach((item) => (item.slots_taken = 0));
    const again = screen.getByRole('button', { name: 'Check again' });
    await user.click(again);

    expect(await screen.findByRole('link', { name: 'Start reviewing' })).toBeInTheDocument();
  });

  it('shows an error state with a working Retry when the queue fails to load', async () => {
    signInAs(REVIEWER);
    server.use(
      http.get(
        '*/api/v1/projects/:pid/queue/summary',
        () =>
          HttpResponse.json(
            { error: { code: 'internal_error', message: 'Internal server error.' } },
            { status: 500 },
          ),
        { once: true },
      ),
    );
    const { user, container } = renderApp(HOME);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load your queue');
    await expectNoAxeViolations(container);
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));

    expect(await screen.findByRole('link', { name: 'Start reviewing' })).toBeInTheDocument();
  });

  it('tells a reviewer of a draft project that reviewing has not started', async () => {
    signInAs(REVIEWER);
    renderApp('/projects/1/review');

    expect(await screen.findByText(/has not been published yet/i)).toBeInTheDocument();
    expect(requests.all.filter(({ path }) => path.includes('/queue/'))).toEqual([]);
  });

  it('keeps the history reachable but hands out nothing in an archived project', async () => {
    signInAs(REVIEWER);
    const project = db.projects.find((candidate) => candidate.id === ACTIVE_PROJECT_ID);
    if (!project) throw new Error('Expected the active project');
    project.status = 'archived';
    renderApp(HOME);

    expect(await screen.findByText(/this project is archived/i)).toBeInTheDocument();
    expect(await stat('Submitted by you')).toHaveTextContent('2');
    expect(screen.queryByRole('link', { name: /reviewing|resume/i })).not.toBeInTheDocument();
  });

  it('explains to an owner that only reviewers are handed items, and requests nothing', async () => {
    signInAs('olivia@kappa.test');
    const { container } = renderApp(HOME);

    expect(
      await screen.findByText(/only reviewers of this project are handed items/i),
    ).toBeVisible();
    expect(screen.getByText(/your role here is owner/i)).toBeInTheDocument();
    expect(
      within(screen.getByRole('navigation', { name: 'Project' })).queryByRole('link', {
        name: 'Review',
      }),
    ).not.toBeInTheDocument();
    expect(requests.all.filter(({ path }) => /queue|assignments/.test(path))).toEqual([]);
    await expectNoAxeViolations(container);
  });

  it('links to the queue from the overview of an active project', async () => {
    signInAs(REVIEWER);
    const { user } = renderApp(`/projects/${ACTIVE_PROJECT_ID}`);

    await user.click(await screen.findByRole('link', { name: 'Go to your review queue' }));

    expect(await screen.findByRole('heading', { level: 2, name: 'Review' })).toHaveFocus();
  });
});
