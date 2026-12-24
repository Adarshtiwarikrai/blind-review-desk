import { useQuery } from '@tanstack/react-query';

import { api } from '../client';
import type { QueueSummary } from '../types';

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
