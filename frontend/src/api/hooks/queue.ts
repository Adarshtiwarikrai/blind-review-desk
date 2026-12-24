import { useQuery } from '@tanstack/react-query';

import { api } from '../client';

// --- Pending contract shape (frontend-owned until the principal moves it) ----------------------
//
// `GET /projects/{pid}/queue/summary` is named in docs/SPEC.md section 3.4 but is not in
// docs/openapi.json yet, so the guard in src/test/contract.ts cannot check it, and
// src/api/types.ts (the shared contract, changed only by the principal) does not hold it.
// What the spec leaves open is listed in docs/frontend.md, "Assumptions about the review API".

/** `GET /projects/{pid}/queue/summary`; the field names are the spec's. */
export interface QueueSummary {
  /** Items the caller could claim right now. */
  available_to_me: number;
  submitted_by_me: number;
  /** The caller's claimed assignment in this project; assumed `null` when there is none. */
  active_assignment_id: number | null;
}

export const queueKeys = {
  summary: (projectId: number) => ['projects', 'queue', projectId] as const,
};

/** What is waiting for the caller in a project. Reviewers only; `enabled` keeps others out. */
export function useQueueSummary(projectId: number, enabled: boolean) {
  return useQuery({
    queryKey: queueKeys.summary(projectId),
    queryFn: ({ signal }) =>
      api.get<QueueSummary>(`/projects/${projectId}/queue/summary`, { signal }),
    enabled,
  });
}
