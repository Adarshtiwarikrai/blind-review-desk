import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';

import { api } from '../client';
import type { Page } from '../types';

export type ItemStatus = 'open' | 'needs_adjudication' | 'resolved';

export const ITEM_STATUSES: readonly ItemStatus[] = ['open', 'needs_adjudication', 'resolved'];

/** A row of `GET /projects/{pid}/items`. Prompt and response are not needed for the table. */
export interface ItemSummary {
  id: number;
  external_id: string;
  model_label: string;
  status: ItemStatus;
  priority: number;
  reviews_needed: number;
  submitted_count: number;
  /** 0 to 1; `null` until every required review is in. */
  disagreement: number | null;
  created_at: string;
}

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
