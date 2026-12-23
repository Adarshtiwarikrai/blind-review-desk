import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api } from '../client';
import type { Criterion } from '../types';
import { unwrapList, type ListBody } from './list';

/** A criterion as sent to the API: its place in the list is its position, and ids are assigned. */
export type CriterionInput = Omit<Criterion, 'id' | 'position'>;

export const criteriaKeys = {
  list: (projectId: number) => ['projects', 'criteria', projectId] as const,
};

function inOrder(criteria: Criterion[]): Criterion[] {
  return [...criteria].sort((a, b) => a.position - b.position);
}

/** The ordered rubric of a project. */
export function useCriteria(projectId: number) {
  return useQuery({
    queryKey: criteriaKeys.list(projectId),
    queryFn: async ({ signal }) =>
      inOrder(
        unwrapList(
          await api.get<ListBody<Criterion>>(`/projects/${projectId}/criteria`, { signal }),
        ),
      ),
  });
}

/** Replace the whole ordered rubric. Only possible while the project is a draft. */
export function useReplaceCriteria(projectId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (criteria: CriterionInput[]) =>
      inOrder(
        unwrapList(
          await api.put<ListBody<Criterion>>(`/projects/${projectId}/criteria`, { criteria }),
        ),
      ),
    onSuccess: (saved) => queryClient.setQueryData(criteriaKeys.list(projectId), saved),
  });
}
