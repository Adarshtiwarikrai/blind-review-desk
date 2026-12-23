import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { expectNoAxeViolations } from '../test/utils';
import { Table, type Column } from './Table';

interface Row {
  id: number;
  name: string;
  count: number;
}

const columns: Column<Row>[] = [
  { key: 'name', header: 'Name', cell: (row) => row.name, rowHeader: true },
  { key: 'count', header: 'Items', cell: (row) => row.count, align: 'end' },
];

const rows: Row[] = [
  { id: 1, name: 'Summaries', count: 600 },
  { id: 2, name: 'Support replies', count: 0 },
];

describe('Table', () => {
  it('renders a named table with column and row headers', async () => {
    const { container } = render(
      <Table caption="Projects" columns={columns} rows={rows} rowKey={(row) => row.id} />,
    );

    const table = screen.getByRole('table', { name: 'Projects' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((th) => th.textContent),
    ).toEqual(['Name', 'Items']);
    const row = within(table).getByRole('row', { name: 'Summaries 600' });
    expect(within(row).getByRole('rowheader')).toHaveTextContent('Summaries');
    await expectNoAxeViolations(container);
  });

  it('wraps the table in a focusable region so it can be scrolled from the keyboard', () => {
    render(<Table caption="Projects" columns={columns} rows={rows} rowKey={(row) => row.id} />);

    expect(screen.getByRole('region', { name: 'Projects' })).toHaveAttribute('tabindex', '0');
  });
});
