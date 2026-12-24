import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api } from '../client';
import type { Page, Project } from '../types';

export const projectKeys = {
  all: ['projects'] as const,
  list: () => [...projectKeys.all, 'list'] as const,
  detail: (projectId: number) => [...projectKeys.all, 'detail', projectId] as const,
};

export interface CreateProjectInput {
  name: string;
  description: string;
}

/** Fields of `PATCH /projects/{pid}`. `reviews_per_item` is accepted only while draft. */
export type UpdateProjectInput = Partial<
  Pick<
    Project,
    | 'name'
    | 'description'
    | 'reviews_per_item'
    | 'lease_minutes'
    | 'adjudication_threshold'
    | 'blind_model_labels'
  >
>;

/**
 * Projects the caller belongs to (all of them for an admin), newest first, page by page;
 * `status` keeps those in one status. Every filter is cached below `projectKeys.list()`, so a
 * change to a project refreshes them all.
 */
export function useProjects(status: Project['status'] | null = null) {
  return useInfiniteQuery({
    queryKey: [...projectKeys.list(), status ?? 'all'] as const,
    queryFn: ({ pageParam, signal }) =>
      api.get<Page<Project>>('/projects', { query: { status, cursor: pageParam }, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.next_cursor,
  });
}

export function useProject(projectId: number) {
  return useQuery({
    queryKey: projectKeys.detail(projectId),
    queryFn: ({ signal }) => api.get<Project>(`/projects/${projectId}`, { signal }),
  });
}

export function useCreateProject() {
  return useMutation({
    mutationFn: (input: CreateProjectInput) => api.post<Project>('/projects', input),
    onSuccess: useProjectUpdated(),
  });
}

/** Store the project an endpoint returned and refresh the list that shows it. */
function useProjectUpdated() {
  const queryClient = useQueryClient();
  return (project: Project) => {
    queryClient.setQueryData(projectKeys.detail(project.id), project);
    return queryClient.invalidateQueries({ queryKey: projectKeys.list() });
  };
}

export function useUpdateProject(projectId: number) {
  return useMutation({
    mutationFn: (input: UpdateProjectInput) => api.patch<Project>(`/projects/${projectId}`, input),
    onSuccess: useProjectUpdated(),
  });
}

/** draft -> active. Freezes the rubric; the project needs at least one criterion. */
export function usePublishProject(projectId: number) {
  return useMutation({
    mutationFn: () => api.post<Project>(`/projects/${projectId}/publish`),
    onSuccess: useProjectUpdated(),
  });
}

export function useArchiveProject(projectId: number) {
  return useMutation({
    mutationFn: () => api.post<Project>(`/projects/${projectId}/archive`),
    onSuccess: useProjectUpdated(),
  });
}
