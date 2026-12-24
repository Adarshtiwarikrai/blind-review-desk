import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api } from '../client';
import type { ApiError } from '../errors';
import { stampReceived } from '../leaseClock';
import type { Assignment, DraftInput, Page, ReviewSummary, SubmitInput } from '../types';
import { projectKeys } from './projects';
import { queueKeys } from './queue';

/** 409 codes of the assignment endpoints (spec sections 3.4 and 3.5.1). */
export const LEASE_EXPIRED = 'lease_expired';
export const ASSIGNMENT_CLOSED = 'assignment_closed';
export const PROJECT_ARCHIVED = 'project_archived';

/**
 * An answer to a call on an assignment after which no later call can succeed: the caller was
 * removed from the project (404), is no longer a reviewer in it (403), or the project was
 * archived (409 `project_archived`). Unlike a lease that ran out, claiming again does not help.
 */
export function isFinalRefusal(error: ApiError): boolean {
  return error.status === 403 || error.status === 404 || error.code === PROJECT_ARCHIVED;
}

export const assignmentKeys = {
  all: ['assignments'] as const,
  current: (projectId: number) => [...assignmentKeys.all, 'current', projectId] as const,
  mine: (projectId: number) => [...assignmentKeys.all, 'mine', projectId] as const,
  detail: (assignmentId: number) => [...assignmentKeys.all, 'detail', assignmentId] as const,
};

/** Claim the next item, or get back the one already claimed. `null`: nothing is claimable (204). */
export async function claimAssignment(projectId: number): Promise<Assignment | null> {
  return stampReceived(
    (await api.post<Assignment | undefined>(`/projects/${projectId}/assignments/claim`)) ?? null,
  );
}

/**
 * The assignment the caller is working on in a project, claiming the next item when they have
 * none. `null` means nothing is claimable.
 *
 * It is a query although it is a POST: claiming is idempotent (a second call returns the same
 * assignment), and the workspace wants what a query gives, namely loading and error states,
 * one request however often it renders, and `refetch` as "claim again". The answer is never
 * reused once the workspace has closed (`gcTime` 0): by then the lease may have run out.
 */
export function useCurrentAssignment(projectId: number, enabled: boolean) {
  return useQuery({
    queryKey: assignmentKeys.current(projectId),
    queryFn: () => claimAssignment(projectId),
    staleTime: Infinity,
    gcTime: 0,
    enabled,
  });
}

/** The caller's submitted reviews in a project, newest first, page by page. */
export function useMyReviews(projectId: number, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: assignmentKeys.mine(projectId),
    queryFn: ({ pageParam, signal }) =>
      api.get<Page<ReviewSummary>>(`/projects/${projectId}/assignments/mine`, {
        query: { cursor: pageParam },
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.next_cursor,
    enabled,
  });
}

export function fetchAssignment(assignmentId: number, signal?: AbortSignal): Promise<Assignment> {
  return api.get<Assignment>(`/assignments/${assignmentId}`, { signal });
}

/** One of the caller's assignments, whatever its status; a submitted one holds the scores given. */
export function useAssignment(assignmentId: number) {
  return useQuery({
    queryKey: assignmentKeys.detail(assignmentId),
    queryFn: ({ signal }) => fetchAssignment(assignmentId, signal),
  });
}

/**
 * Save the draft of an assignment. The id travels with the call, not with the hook, because a
 * re-claimed item keeps its workspace (and what was typed in it) but gets a new assignment.
 * The body of the answer is not read: the client's copy of the draft is the newer one.
 */
export function useSaveDraft() {
  return useMutation({
    mutationFn: ({ assignmentId, draft }: { assignmentId: number; draft: DraftInput }) =>
      api.put<Assignment>(`/assignments/${assignmentId}/draft`, draft),
  });
}

/** Extends the lease; the answer is the assignment, which says how long the lease now runs. */
export function useHeartbeat() {
  return useMutation({
    // `undefined` only when something between the browser and the API strips the body.
    mutationFn: async (assignmentId: number) =>
      stampReceived(
        await api.post<Assignment | undefined>(`/assignments/${assignmentId}/heartbeat`),
      ),
  });
}

/** What a review that ended changes elsewhere: the queue counts, the history, the item counts. */
function useReviewEnded(projectId: number) {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queueKeys.summary(projectId) }),
      queryClient.invalidateQueries({ queryKey: assignmentKeys.mine(projectId) }),
      queryClient.invalidateQueries({ queryKey: projectKeys.detail(projectId) }),
    ]);
}

/** Give the item back to the queue ("Skip"). */
export function useReleaseAssignment(projectId: number) {
  return useMutation({
    mutationFn: (assignmentId: number) =>
      api.post<undefined>(`/assignments/${assignmentId}/release`),
    onSuccess: useReviewEnded(projectId),
  });
}

export function useSubmitAssignment(projectId: number) {
  return useMutation({
    mutationFn: ({ assignmentId, input }: { assignmentId: number; input: SubmitInput }) =>
      api.post<Assignment>(`/assignments/${assignmentId}/submit`, input),
    onSuccess: useReviewEnded(projectId),
  });
}
