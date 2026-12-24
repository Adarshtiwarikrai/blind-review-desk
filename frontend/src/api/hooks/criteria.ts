import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api } from '../client';
import type { Criterion, CriterionInput, ItemList } from '../types';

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
        (await api.get<ItemList<Criterion>>(`/projects/${projectId}/criteria`, { signal })).items,
      ),
  });
}

/** Replace the whole ordered rubric. Only possible while the project is a draft. */
export function useReplaceCriteria(projectId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (criteria: CriterionInput[]) =>
      inOrder(
        (await api.put<ItemList<Criterion>>(`/projects/${projectId}/criteria`, { criteria })).items,
      ),
    onSuccess: (saved) => queryClient.setQueryData(criteriaKeys.list(projectId), saved),
  });
}

/** Body of `PATCH /projects/{pid}/criteria/{cid}` (`CriterionUpdate`): only what changes. */
export type CriterionWording = Partial<Pick<Criterion, 'title' | 'description'>>;

/**
 * Correct the wording of one criterion. Unlike the rest of the rubric this stays possible after
 * publishing: a title or a description does not change what a score means.
 */
export function useUpdateCriterionWording(projectId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ criterionId, wording }: { criterionId: number; wording: CriterionWording }) =>
      api.patch<Criterion>(`/projects/${projectId}/criteria/${criterionId}`, wording),
    onSuccess: (saved) =>
      queryClient.setQueryData<Criterion[]>(criteriaKeys.list(projectId), (criteria) =>
        criteria?.map((criterion) => (criterion.id === saved.id ? saved : criterion)),
      ),
  });
}
