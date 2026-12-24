import { http, HttpResponse } from 'msw';

import type { QueueSummary } from '../../api/types';
import { db } from '../fixtures/db';
import { claimableItems, reclaimExpiredLeases, skippedBy } from './assignments';
import { projectAccess } from './support';

export const queueHandlers = [
  http.get('*/api/v1/projects/:pid/queue/summary', ({ request, params }) => {
    const access = projectAccess(request, params.pid, ['reviewer']);
    if (access instanceof Response) return access;
    const { project, user } = access;

    reclaimExpiredLeases(project.id);
    const mine = db.assignments.filter(
      (assignment) => assignment.project_id === project.id && assignment.reviewer_id === user.id,
    );
    const available = project.status === 'active' ? claimableItems(project.id, user.id) : [];
    return HttpResponse.json<QueueSummary>({
      available_to_me: available.length,
      skipped_by_me: available.filter((item) => skippedBy(item.id, user.id)).length,
      submitted_by_me: mine.filter((assignment) => assignment.status === 'submitted').length,
      active_assignment_id: mine.find((assignment) => assignment.status === 'claimed')?.id ?? null,
    });
  }),
];
