import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api } from '../client';
import type { Assignment, DraftScore, Page } from '../types';
import { projectKeys } from './projects';
import { queueKeys } from './queue';

// --- Pending contract shapes (frontend-owned until the principal moves them) -------------------
//
// The assignment endpoints are named in docs/SPEC.md section 3.4, but they are not in
// docs/openapi.json yet, so the guard in src/test/contract.ts cannot check the mock against
// them, and src/api/types.ts (the shared contract, changed only by the principal) holds only
// `Assignment` and `DraftScore`. Everything below that the spec does not spell out is an
// assumption; the full list is in docs/frontend.md, "Assumptions about the review API".

/** Body of `PUT /assignments/{aid}/draft`. The client always sends every criterion. */
export interface DraftInput {
  scores: Record<string, DraftScore>;
  comment: string;
}

/**
 * Body of `POST /assignments/{aid}/submit`. Assumed to carry the scores themselves, in the
 * shape of the draft, with every value set.
 */
export interface SubmitInput {
  scores: Record<string, { value: number; rationale: string }>;
  comment: string;
}

/**
 * A row of `GET /projects/{pid}/assignments/mine` (`Page<ReviewSummary>`). The spec does not
 * give the row; this is the part of an `Assignment` the history list reads, so a backend that
 * answers whole assignments satisfies it too.
 */
export interface ReviewSummary {
  id: number;
  item: { id: number; external_id: string };
  submitted_at: string;
}

/**
 * What the client reads from the answer of `POST /assignments/{aid}/heartbeat`. Optional on
 * purpose: when the answer has no body (or no such field) the client works the new end of the
 * lease out from the project's `lease_minutes`.
 */
export interface LeaseExtension {
  lease_expires_at?: string;
}

/** 409 codes of the assignment endpoints (spec sections 3.4 and 3.5.1). */
export const LEASE_EXPIRED = 'lease_expired';
export const ASSIGNMENT_CLOSED = 'assignment_closed';

export const assignmentKeys = {
  all: ['assignments'] as const,
  current: (projectId: number) => [...assignmentKeys.all, 'current', projectId] as const,
  mine: (projectId: number) => [...assignmentKeys.all, 'mine', projectId] as const,
  detail: (assignmentId: number) => [...assignmentKeys.all, 'detail', assignmentId] as const,
};

/** Claim the next item, or get back the one already claimed. `null`: nothing is claimable (204). */
export async function claimAssignment(projectId: number): Promise<Assignment | null> {
  return (
    (await api.post<Assignment | undefined>(`/projects/${projectId}/assignments/claim`)) ?? null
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
      api.put<unknown>(`/assignments/${assignmentId}/draft`, draft),
  });
}

/** Extends the lease; answers when it now ends, if the API says. */
export function useHeartbeat() {
  return useMutation({
    mutationFn: async (assignmentId: number): Promise<LeaseExtension> =>
      (await api.post<LeaseExtension | undefined>(`/assignments/${assignmentId}/heartbeat`)) ?? {},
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
      api.post<unknown>(`/assignments/${assignmentId}/submit`, input),
    onSuccess: useReviewEnded(projectId),
  });
}
