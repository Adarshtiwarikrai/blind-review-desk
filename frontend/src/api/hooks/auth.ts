import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';

import { api } from '../client';
import { ApiError, isApiError } from '../errors';
import type { Role, User } from '../types';

export interface Membership {
  project_id: number;
  role: Role;
}

/** Answer of `GET /auth/me`: the current user and the projects they belong to. */
export interface Me extends User {
  memberships: Membership[];
}

export interface Credentials {
  email: string;
  password: string;
}

/** Holds `Me` when signed in and `null` when not; `undefined` only until the first answer. */
export const meQueryKey = ['auth', 'me'] as const;

/**
 * `true` after a deliberate sign-out. It tells the route guard not to remember the current page,
 * so the next person to sign in on this machine is not sent to where the previous one was.
 */
const signedOutQueryKey = ['auth', 'signed-out'] as const;

export function wasSignedOut(queryClient: QueryClient): boolean {
  return queryClient.getQueryData(signedOutQueryKey) === true;
}

/** A 401 from `/auth/me` is the normal "nobody is signed in" answer, not a failure. */
async function fetchMe(signal?: AbortSignal): Promise<Me | null> {
  try {
    return await api.get<Me>('/auth/me', { signal });
  } catch (error) {
    if (isApiError(error) && error.status === 401) return null;
    throw error;
  }
}

/** Data fetched for one account must never be shown to the next one. */
function dropUserData(queryClient: QueryClient): void {
  queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== meQueryKey[0] });
}

export function useMe() {
  return useQuery({
    queryKey: meQueryKey,
    queryFn: ({ signal }) => fetchMe(signal),
    staleTime: Infinity,
  });
}

export function useLogin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (credentials: Credentials): Promise<Me> => {
      await api.post<User>('/auth/login', credentials);
      const me = await fetchMe();
      if (!me) {
        throw new ApiError({
          status: 401,
          code: 'session_not_established',
          message: 'Signing in did not start a session. Check that cookies are allowed.',
        });
      }
      return me;
    },
    onSuccess: (me) => {
      dropUserData(queryClient);
      queryClient.setQueryData(signedOutQueryKey, false);
      queryClient.setQueryData<Me | null>(meQueryKey, me);
    },
  });
}

export function useLogout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<undefined>('/auth/logout'),
    onSuccess: () => {
      queryClient.setQueryData(signedOutQueryKey, true);
      queryClient.setQueryData<Me | null>(meQueryKey, null);
      dropUserData(queryClient);
    },
  });
}
