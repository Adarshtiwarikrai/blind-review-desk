import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';

import { api } from '../client';
import type { ItemStatus, ItemSummary, Page } from '../types';

export const ITEM_STATUSES: readonly ItemStatus[] = ['open', 'needs_adjudication', 'resolved'];

export interface ItemFilters {
  status?: ItemStatus;
  /** Exact model label. */
  model_label?: string;
  /** Prefix of the external id. */
  q?: string;
}

export const itemKeys = {
  all: (projectId: number) => ['projects', 'items', projectId] as const,
  list: (projectId: number, filters: ItemFilters) => [...itemKeys.all(projectId), filters] as const,
};

/** Items of a project in id order, page by page. Owners and adjudicators only. */
export function useItems(projectId: number, filters: ItemFilters, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: itemKeys.list(projectId, filters),
    queryFn: ({ pageParam, signal }) =>
      api.get<Page<ItemSummary>>(`/projects/${projectId}/items`, {
        query: { ...filters, cursor: pageParam },
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.next_cursor,
    // Keep the previous rows on screen while a changed filter loads, instead of a spinner.
    placeholderData: keepPreviousData,
    enabled,
  });
}
