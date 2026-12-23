import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { signInAs } from '../../../mocks/fixtures/db';
import { ACTIVE_PROJECT_ID, DRAFT_PROJECT_ID } from '../../../mocks/fixtures/projects';
import { server } from '../../../mocks/server';
import { expectNoAxeViolations, renderApp } from '../../../test/utils';

const OWNER = 'olivia@kappa.test';
const ITEMS_URL = `/projects/${ACTIVE_PROJECT_ID}/items`;

/** Record the query strings of item list requests while the mock API answers them. */
function recordQueries(): string[] {
  const queries: string[] = [];
  server.use(
    http.get('*/api/v1/projects/:pid/items', ({ request }) => {
      queries.push(new URL(request.url).search);
    }),
  );
  return queries;
}

async function findRows() {
  const table = await screen.findByRole('table', { name: 'Items' });
  return within(table).getAllByRole('row').slice(1);
}

const ids = (rows: HTMLElement[]) =>
  rows.map((row) => within(row).getByRole('rowheader').textContent);

describe('items table', () => {
  it('shows a page of items with their review progress', async () => {
    signInAs(OWNER);
    const { container } = renderApp(ITEMS_URL);

    const rows = await findRows();
    expect(rows).toHaveLength(25);
    const tenth = rows[9];
    if (!tenth) throw new Error('Expected at least ten rows');
    expect(
      within(tenth)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['atlas-1', 'Awaiting adjudication', '2 of 2', '0.44', '0']);
    expect(rows[0]).toHaveTextContent('Not computed yet');
    expect(screen.getByRole('status')).toHaveTextContent('Showing the first 25 items');
    await expectNoAxeViolations(container);
  });

  it('loads further pages without repeating or skipping an item', async () => {
    signInAs(OWNER);
    const { user } = renderApp(ITEMS_URL);
    await findRows();

    await user.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(async () => expect(await findRows()).toHaveLength(50));
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(async () => expect(await findRows()).toHaveLength(60));

    const all = ids(await findRows());
    expect(new Set(all).size).toBe(60);
    expect(all[0]).toBe('sum-0001');
    expect(all[59]).toBe('sum-0060');
    expect(screen.getByRole('status')).toHaveTextContent('Showing all 60 items');
  });

  it('filters by status from the keyboard and keeps the filter in the URL', async () => {
    signInAs(OWNER);
    const queries = recordQueries();
    const { user, router } = renderApp(ITEMS_URL);
    await findRows();
    const filterForm = screen.getByRole('search', { name: 'Filter items' });

    await user.selectOptions(
      within(filterForm).getByRole('combobox', { name: 'Status' }),
      'Awaiting adjudication',
    );
    within(filterForm).getByRole('searchbox', { name: 'External ID starts with' }).focus();
    await user.keyboard('{Enter}');

    await waitFor(async () => expect(await findRows()).toHaveLength(6));
    expect(router.state.location.search).toBe('?status=needs_adjudication');
    expect(queries).toEqual(['', '?status=needs_adjudication']);
    expect(screen.getByRole('status')).toHaveTextContent('Showing all 6 items');
  });

  it('combines the ID prefix and the model label, and clears them again', async () => {
    signInAs(OWNER);
    const { user, router } = renderApp(ITEMS_URL);
    await findRows();
    const filterForm = screen.getByRole('search', { name: 'Filter items' });

    await user.type(within(filterForm).getByRole('searchbox'), 'sum-000');
    await user.type(within(filterForm).getByRole('textbox', { name: 'Model label' }), 'cirrus-3');
    await user.click(within(filterForm).getByRole('button', { name: 'Apply filters' }));

    await waitFor(async () =>
      expect(ids(await findRows())).toEqual(['sum-0003', 'sum-0006', 'sum-0009']),
    );
    expect(router.state.location.search).toBe('?model_label=cirrus-3&q=sum-000');

    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(async () => expect(await findRows()).toHaveLength(25));
    expect(router.state.location.search).toBe('');
    expect(screen.getByRole('searchbox')).toHaveValue('');
  });

  it('applies filters found in the URL and offers to clear them when nothing matches', async () => {
    signInAs(OWNER);
    const { user } = renderApp(`${ITEMS_URL}?q=nope&status=resolved`);

    expect(await screen.findByText('No items match these filters')).toBeInTheDocument();
    expect(screen.getByRole('searchbox')).toHaveValue('nope');
    expect(screen.getByRole('combobox', { name: 'Status' })).toHaveValue('resolved');

    await user.click(
      within(
        screen.getByText('No items match these filters').closest('div') as HTMLElement,
      ).getByRole('button', { name: 'Clear filters' }),
    );
    expect(await findRows()).toHaveLength(25);
  });

  it('points an owner to the import page while the project has no items', async () => {
    signInAs(OWNER);
    const { container } = renderApp(`/projects/${DRAFT_PROJECT_ID}/items`);

    expect(await screen.findByText('No items yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Import items' })).toHaveAttribute(
      'href',
      `/projects/${DRAFT_PROJECT_ID}/imports`,
    );
    await expectNoAxeViolations(container);
  });

  it('offers a retry when the items fail to load', async () => {
    signInAs(OWNER);
    server.use(
      http.get('*/api/v1/projects/:pid/items', () => HttpResponse.error(), { once: true }),
    );
    const { user } = renderApp(ITEMS_URL);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load the items');
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));

    expect(await findRows()).toHaveLength(25);
  });

  it('is available to adjudicators', async () => {
    signInAs('adele@kappa.test');
    renderApp(ITEMS_URL);

    expect(await findRows()).toHaveLength(25);
    expect(
      within(screen.getByRole('navigation', { name: 'Project' })).getByRole('link', {
        name: 'Items',
      }),
    ).toHaveAttribute('aria-current', 'page');
  });

  it('is closed to reviewers and requests nothing on their behalf', async () => {
    signInAs('rita@kappa.test');
    const queries = recordQueries();
    renderApp(ITEMS_URL);

    expect(
      await screen.findByText(/only owners and adjudicators can browse items/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole('search')).not.toBeInTheDocument();
    expect(
      within(screen.getByRole('navigation', { name: 'Project' })).queryByRole('link', {
        name: 'Items',
      }),
    ).not.toBeInTheDocument();
    expect(queries).toEqual([]);
  });
});
