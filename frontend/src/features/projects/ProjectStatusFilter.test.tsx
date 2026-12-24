import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { db, signInAs } from '../../mocks/fixtures/db';
import { expectNoAxeViolations, renderApp } from '../../test/utils';
import { recordRequests } from '../review/testing/requests';

const OWNER = 'olivia@kappa.test';

const requests = recordRequests();

const filter = () => screen.findByRole('combobox', { name: 'Status' });
const names = async () =>
  within(await screen.findByRole('list', { name: 'Projects' }))
    .getAllByRole('heading', { level: 2 })
    .map((heading) => heading.textContent);
/** The `status` each request for the list asked for; `null` when it asked for none. */
const askedFor = () =>
  requests.to('GET', '/projects').map(({ search }) => new URLSearchParams(search).get('status'));

describe('project status filter', () => {
  it('shows every project at first and asks the API for no status', async () => {
    signInAs(OWNER);
    const { container } = renderApp('/projects');

    expect(await names()).toHaveLength(2);
    expect(await filter()).toHaveValue('');
    expect(
      within(await filter())
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['All statuses', 'Draft', 'Active', 'Archived']);
    expect(askedFor()).toEqual([null]);
    await expectNoAxeViolations(container);
  });

  it('filters by the chosen status, keeps it in the address and keeps focus on the filter', async () => {
    signInAs(OWNER);
    const { user, router } = renderApp('/projects');
    await names();

    await user.selectOptions(await filter(), 'Active');

    await waitFor(async () => expect(await names()).toEqual(['Summarisation quality']));
    expect(router.state.location.search).toBe('?status=active');
    expect(askedFor()).toEqual([null, 'active']);
    expect(screen.getByRole('status')).toHaveTextContent('Showing all 1 active project');
    expect(await filter()).toHaveFocus();

    await user.selectOptions(await filter(), 'All statuses');

    await waitFor(async () => expect(await names()).toHaveLength(2));
    expect(router.state.location.search).toBe('');
  });

  it('applies a status given in the address', async () => {
    signInAs(OWNER);
    renderApp('/projects?status=draft');

    expect(await names()).toHaveLength(1);
    expect(await filter()).toHaveValue('draft');
    expect(askedFor()).toEqual(['draft']);
  });

  it('says so when no project has the status, without offering to create the first one', async () => {
    signInAs(OWNER);
    const { container } = renderApp('/projects?status=archived');

    expect(await screen.findByText('No archived projects')).toBeInTheDocument();
    expect(screen.getByText(/none of your projects has this status/i)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Create your first project' }),
    ).not.toBeInTheDocument();
    expect(await filter()).toHaveValue('archived');
    await expectNoAxeViolations(container);
  });

  it('ignores a status the API does not know, and does not send it', async () => {
    signInAs(OWNER);
    renderApp('/projects?status=deleted');

    expect(await names()).toHaveLength(2);
    expect(await filter()).toHaveValue('');
    expect(askedFor()).toEqual([null]);
  });

  it('shows a project under its new status after it was archived', async () => {
    signInAs(OWNER);
    const { user } = renderApp('/projects?status=archived');
    expect(await screen.findByText('No archived projects')).toBeInTheDocument();

    const active = db.projects.find((project) => project.status === 'active');
    if (!active) throw new Error('Expected an active project');
    active.status = 'archived';
    await user.selectOptions(await filter(), 'Active');
    expect(await screen.findByText('No active projects')).toBeInTheDocument();
    await user.selectOptions(await filter(), 'Archived');

    await waitFor(async () => expect(await names()).toEqual(['Summarisation quality']));
  });
});
