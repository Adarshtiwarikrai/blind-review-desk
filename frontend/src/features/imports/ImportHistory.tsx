import { useImports } from '../../api/hooks/imports';
import type { ImportBatch } from '../../api/types';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { formatDateTime } from '../../components/format';
import { LoadingState } from '../../components/LoadingState';
import { Pagination } from '../../components/Pagination';
import { Table, type Column } from '../../components/Table';
import styles from './ImportHistory.module.css';

const columns: Column<ImportBatch>[] = [
  { key: 'file', header: 'File', rowHeader: true, cell: (batch) => batch.filename },
  { key: 'lines', header: 'Lines', align: 'end', cell: (batch) => batch.total_lines },
  { key: 'accepted', header: 'Imported', align: 'end', cell: (batch) => batch.accepted },
  { key: 'rejected', header: 'Rejected', align: 'end', cell: (batch) => batch.rejected },
  {
    key: 'uploaded',
    header: 'Uploaded',
    cell: (batch) => <time dateTime={batch.created_at}>{formatDateTime(batch.created_at)}</time>,
  },
];

export function ImportHistory({ projectId }: { projectId: number }) {
  const imports = useImports(projectId);

  return (
    <section className={styles.history} aria-labelledby="import-history-heading">
      <h3 className={styles.heading} id="import-history-heading">
        Import history
      </h3>
      <HistoryList imports={imports} />
    </section>
  );
}

function HistoryList({ imports }: { imports: ReturnType<typeof useImports> }) {
  const { data } = imports;
  if (data === undefined) {
    if (imports.isPending) return <LoadingState label="Loading import history…" />;
    return (
      <ErrorState
        title="Could not load the import history"
        error={imports.error}
        onRetry={() => void imports.refetch()}
        retrying={imports.isFetching}
      />
    );
  }

  const batches = data.pages.flatMap((page) => page.items);
  if (batches.length === 0) {
    return (
      <EmptyState
        title="Nothing imported yet"
        description="Files you import into this project are listed here."
      />
    );
  }

  return (
    <>
      <Table
        caption="Import history"
        columns={columns}
        rows={batches}
        rowKey={(batch) => batch.id}
      />
      <Pagination
        count={batches.length}
        noun={['import', 'imports']}
        hasMore={imports.hasNextPage}
        loadingMore={imports.isFetchingNextPage}
        loadMoreError={imports.isFetchNextPageError ? imports.error : undefined}
        onLoadMore={() => void imports.fetchNextPage()}
      />
    </>
  );
}
