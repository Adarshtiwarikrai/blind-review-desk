import { Link, useSearchParams } from 'react-router-dom';

import { useItems, type ItemFilters } from '../../../api/hooks/items';
import type { ItemSummary } from '../../../api/types';
import { Alert } from '../../../components/Alert';
import { Badge, type BadgeTone } from '../../../components/Badge';
import { Button } from '../../../components/Button';
import { EmptyState } from '../../../components/EmptyState';
import { ErrorState } from '../../../components/ErrorState';
import { LoadingState } from '../../../components/LoadingState';
import { PageHeading } from '../../../components/PageHeading';
import { Pagination } from '../../../components/Pagination';
import { Table, type Column } from '../../../components/Table';
import { useCurrentUser } from '../../auth/CurrentUser';
import { canBrowseItems, canManage } from '../access';
import { useProjectContext } from '../ProjectLayout';
import { ItemFilterForm } from './ItemFilterForm';
import { ITEM_STATUS_LABEL, filtersFromSearch, filtersToSearch, hasFilters } from './itemFilters';
import styles from './ItemsPage.module.css';

const STATUS_TONE: Record<ItemSummary['status'], BadgeTone> = {
  open: 'info',
  needs_adjudication: 'warning',
  resolved: 'success',
};

const disagreementFormat = new Intl.NumberFormat('en', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const columns: Column<ItemSummary>[] = [
  {
    key: 'external_id',
    header: 'External ID',
    rowHeader: true,
    cell: (item) => <code>{item.external_id}</code>,
  },
  { key: 'model', header: 'Model', cell: (item) => item.model_label },
  {
    key: 'status',
    header: 'Status',
    cell: (item) => <Badge tone={STATUS_TONE[item.status]}>{ITEM_STATUS_LABEL[item.status]}</Badge>,
  },
  {
    key: 'reviews',
    header: 'Reviews',
    align: 'end',
    cell: (item) => `${item.submitted_count} of ${item.reviews_needed}`,
  },
  {
    key: 'disagreement',
    header: 'Disagreement',
    align: 'end',
    cell: (item) =>
      item.disagreement === null ? (
        <>
          <span aria-hidden="true">–</span>
          <span className="visually-hidden">Not computed yet</span>
        </>
      ) : (
        disagreementFormat.format(item.disagreement)
      ),
  },
  { key: 'priority', header: 'Priority', align: 'end', cell: (item) => item.priority },
];

export function ItemsPage() {
  const project = useProjectContext();
  const user = useCurrentUser();
  const allowed = canBrowseItems(project, user);
  const [search, setSearch] = useSearchParams();
  const filters = filtersFromSearch(search);
  const items = useItems(project.id, filters, allowed);

  function applyFilters(next: ItemFilters) {
    setSearch(filtersToSearch(next));
  }

  return (
    <section className={styles.page}>
      <PageHeading
        level={2}
        description="Every imported item with its review progress. Disagreement runs from 0 (reviewers agree) to 1."
      >
        Items
      </PageHeading>

      {!allowed ? (
        <Alert tone="info">
          Only owners and adjudicators can browse items: the list shows model labels, which stay
          hidden from reviewers.
        </Alert>
      ) : (
        <>
          <ItemFilterForm
            // Re-create the form when the URL changes by other means (back, forward, a link).
            key={search.toString()}
            filters={filters}
            onApply={applyFilters}
          />
          <ItemList
            items={items}
            filtered={hasFilters(filters)}
            onClearFilters={() => applyFilters({})}
            canImport={canManage(project, user) && project.status !== 'archived'}
          />
        </>
      )}
    </section>
  );
}

interface ItemListProps {
  items: ReturnType<typeof useItems>;
  filtered: boolean;
  onClearFilters: () => void;
  canImport: boolean;
}

function ItemList({ items, filtered, onClearFilters, canImport }: ItemListProps) {
  const { data } = items;
  if (data === undefined) {
    if (items.isPending) return <LoadingState label="Loading items…" />;
    return (
      <ErrorState
        title="Could not load the items"
        error={items.error}
        onRetry={() => void items.refetch()}
        retrying={items.isFetching}
      />
    );
  }

  const rows = data.pages.flatMap((page) => page.items);
  if (rows.length === 0) {
    return filtered ? (
      <EmptyState
        title="No items match these filters"
        description="Try a shorter ID prefix, another status, or the exact model label."
        action={<Button onClick={onClearFilters}>Clear filters</Button>}
      />
    ) : (
      <EmptyState
        title="No items yet"
        description="Items appear here once a JSONL file has been imported."
        action={canImport ? <Link to="../imports">Import items</Link> : undefined}
      />
    );
  }

  return (
    <div className={styles.results} aria-busy={items.isPlaceholderData}>
      <Table caption="Items" columns={columns} rows={rows} rowKey={(item) => item.id} />
      <Pagination
        count={rows.length}
        noun={['item', 'items']}
        hasMore={items.hasNextPage}
        loadingMore={items.isFetchingNextPage}
        loadMoreError={items.isFetchNextPageError ? items.error : undefined}
        onLoadMore={() => void items.fetchNextPage()}
      />
    </div>
  );
}
