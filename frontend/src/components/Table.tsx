import type { ReactNode } from 'react';

import { cx } from './cx';
import styles from './Table.module.css';

export interface Column<T> {
  /** Stable identifier of the column. */
  key: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  align?: 'start' | 'end';
  /** Render the cell as a row header (`<th scope="row">`): use it for the identifying column. */
  rowHeader?: boolean;
}

interface TableProps<T> {
  /** Accessible name of the table; also names the scrollable region around it. */
  caption: string;
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string | number;
}

/**
 * A data table. It scrolls sideways inside its own region on narrow screens; the region is
 * focusable so keyboard users can scroll it too.
 */
export function Table<T>({ caption, columns, rows, rowKey }: TableProps<T>) {
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- scrollable regions must be keyboard reachable (WCAG 2.1.1)
    <div className={styles.scroller} role="region" aria-label={caption} tabIndex={0}>
      <table className={styles.table}>
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.key} scope="col" className={cx(column.align === 'end' && styles.end)}>
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)}>
              {columns.map((column) =>
                column.rowHeader ? (
                  <th key={column.key} scope="row" className={styles.rowHeader}>
                    {column.cell(row)}
                  </th>
                ) : (
                  <td key={column.key} className={cx(column.align === 'end' && styles.end)}>
                    {column.cell(row)}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
