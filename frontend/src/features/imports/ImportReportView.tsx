import { forwardRef } from 'react';

import type { ImportOutcome } from '../../api/hooks/imports';
import type { ImportLineError } from '../../api/types';
import { Alert } from '../../components/Alert';
import { Table, type Column } from '../../components/Table';
import styles from './ImportReportView.module.css';

const columns: Column<ImportLineError>[] = [
  { key: 'line', header: 'Line', align: 'end', cell: (error) => error.line },
  {
    key: 'field',
    header: 'Field',
    cell: (error) => (error.field === '' ? 'Whole line' : <code>{error.field}</code>),
  },
  { key: 'issue', header: 'Problem', cell: (error) => error.issue },
];

const lines = (count: number) => `${count} ${count === 1 ? 'line' : 'lines'}`;

interface ImportReportViewProps {
  outcome: ImportOutcome;
  filename: string | undefined;
}

/** Result of one upload: what was stored and, line by line, what was rejected and why. */
export const ImportReportView = forwardRef<HTMLHeadingElement, ImportReportViewProps>(
  function ImportReportView({ outcome, filename }, ref) {
    const { stored, report } = outcome;
    const listed = new Set(report.errors.map((error) => error.line)).size;

    return (
      <section className={styles.report} aria-labelledby="import-result-heading">
        <h3 className={styles.heading} id="import-result-heading" ref={ref} tabIndex={-1}>
          Import result{filename !== undefined && ` for ${filename}`}
        </h3>

        {!stored ? (
          <Alert tone="error">
            Nothing was imported: {lines(report.rejected)} of {report.total_lines}{' '}
            {report.rejected === 1 ? 'is' : 'are'} invalid. Fix the file and upload it again, or
            choose “Skip invalid lines”.
          </Alert>
        ) : report.rejected > 0 ? (
          <Alert tone="warning">
            Imported {lines(report.accepted)} of {report.total_lines}. {lines(report.rejected)}{' '}
            {report.rejected === 1 ? 'was' : 'were'} skipped.
          </Alert>
        ) : (
          <Alert tone="success">
            Imported all {lines(report.accepted)}. The items are ready to be reviewed.
          </Alert>
        )}

        <dl className={styles.counts}>
          <div>
            <dt>Lines read</dt>
            <dd>{report.total_lines}</dd>
          </div>
          <div>
            <dt>Imported</dt>
            <dd>{report.accepted}</dd>
          </div>
          <div>
            <dt>Rejected</dt>
            <dd>{report.rejected}</dd>
          </div>
        </dl>

        {report.errors.length > 0 && (
          <>
            <Table
              caption="Rejected lines"
              columns={columns}
              rows={report.errors}
              rowKey={(error) => `${error.line}:${error.field}:${error.issue}`}
            />
            {report.rejected > listed && (
              <p className={styles.note}>
                Only the first {report.errors.length} problems are listed; {report.rejected} lines
                were rejected in total.
              </p>
            )}
          </>
        )}
      </section>
    );
  },
);
