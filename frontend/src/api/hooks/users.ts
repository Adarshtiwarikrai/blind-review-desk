import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';

import { api } from '../client';
import type { Me, Page, User } from '../types';
import { meQueryKey } from './auth';

export const userKeys = {
  all: ['users'] as const,
  list: (q: string) => [...userKeys.all, 'list', q] as const,
};

/** Body of `POST /users` (`UserCreate` in docs/openapi.json). */
export interface CreateUserInput {
  email: string;
  display_name: string;
  password: string;
  is_admin: boolean;
}

/** Body of `PATCH /users/{id}` (`UserUpdate`): only what changes; a `password` resets it. */
export type UpdateUserInput = Partial<
  Pick<CreateUserInput, 'display_name' | 'password' | 'is_admin'>
>;

/**
 * Every account, page by page; `q` keeps those whose email or name starts with it. Admins only:
 * pass `enabled: false` for anyone else, so the page can say so without asking the API.
 */
export function useUsers(q: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: userKeys.list(q),
    queryFn: ({ pageParam, signal }) =>
      api.get<Page<User>>('/users', {
        query: { q: q === '' ? undefined : q, cursor: pageParam },
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.next_cursor,
    enabled,
  });
}

export function useCreateUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateUserInput) => api.post<User>('/users', input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: userKeys.all }),
  });
}

export function useUpdateUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, input }: { userId: number; input: UpdateUserInput }) =>
      api.patch<User>(`/users/${userId}`, input),
    onSuccess: (user) => {
      // An admin who renames themselves sees the new name in the header at once.
      queryClient.setQueryData<Me | null>(meQueryKey, (me) =>
        me && me.id === user.id ? { ...me, ...user } : me,
      );
      return queryClient.invalidateQueries({ queryKey: userKeys.all });
    },
  });
}
