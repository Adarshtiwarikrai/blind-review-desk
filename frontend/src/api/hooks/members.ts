import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api } from '../client';
import type { Role } from '../types';
import { meQueryKey } from './auth';
import { unwrapList, type ListBody } from './list';
import { projectKeys } from './projects';

/** A project member: the membership joined with the user it belongs to. */
export interface Member {
  user_id: number;
  email: string;
  display_name: string;
  role: Role;
  added_at: string;
}

export interface AddMemberInput {
  email: string;
  role: Role;
}

export const memberKeys = {
  list: (projectId: number) => ['projects', 'members', projectId] as const,
};

export function useMembers(projectId: number) {
  return useQuery({
    queryKey: memberKeys.list(projectId),
    queryFn: async ({ signal }) =>
      unwrapList(await api.get<ListBody<Member>>(`/projects/${projectId}/members`, { signal })),
  });
}

/**
 * Refresh after a membership change. A change to the caller's own membership also changes what
 * they may do in the project, so the project and the session are refreshed too.
 */
function useMembershipChanged(projectId: number) {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: memberKeys.list(projectId) }),
      queryClient.invalidateQueries({ queryKey: projectKeys.detail(projectId) }),
      queryClient.invalidateQueries({ queryKey: meQueryKey }),
    ]);
}

export function useAddMember(projectId: number) {
  return useMutation({
    mutationFn: (input: AddMemberInput) =>
      api.post<Member>(`/projects/${projectId}/members`, input),
    onSuccess: useMembershipChanged(projectId),
  });
}

export function useChangeMemberRole(projectId: number) {
  return useMutation({
    mutationFn: ({ userId, role }: { userId: number; role: Role }) =>
      api.patch<Member>(`/projects/${projectId}/members/${userId}`, { role }),
    onSuccess: useMembershipChanged(projectId),
  });
}

export function useRemoveMember(projectId: number) {
  return useMutation({
    mutationFn: (userId: number) =>
      api.delete<undefined>(`/projects/${projectId}/members/${userId}`),
    onSuccess: useMembershipChanged(projectId),
  });
}
