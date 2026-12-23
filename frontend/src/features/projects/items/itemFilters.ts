import { ITEM_STATUSES, type ItemFilters } from '../../../api/hooks/items';
import type { ItemStatus } from '../../../api/types';

export const ITEM_STATUS_LABEL: Record<ItemStatus, string> = {
  open: 'Open',
  needs_adjudication: 'Awaiting adjudication',
  resolved: 'Resolved',
};

/** Read the filters from the URL, ignoring values the API would reject. */
export function filtersFromSearch(search: URLSearchParams): ItemFilters {
  const status = ITEM_STATUSES.find((known) => known === search.get('status'));
  const modelLabel = search.get('model_label')?.trim();
  const q = search.get('q')?.trim();
  return {
    ...(status && { status }),
    ...(modelLabel && { model_label: modelLabel }),
    ...(q && { q }),
  };
}

export function filtersToSearch(filters: ItemFilters): URLSearchParams {
  const search = new URLSearchParams();
  if (filters.status) search.set('status', filters.status);
  if (filters.model_label) search.set('model_label', filters.model_label);
  if (filters.q) search.set('q', filters.q);
  return search;
}

export function hasFilters(filters: ItemFilters): boolean {
  return Object.keys(filters).length > 0;
}
