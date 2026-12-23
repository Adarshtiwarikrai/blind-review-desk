import type { Project, Role } from '../../api/types';

/** A project as stored: `my_role` and `item_counts` are derived per request. */
export type MockProject = Omit<Project, 'my_role' | 'item_counts'>;

export interface MockMember {
  project_id: number;
  user_id: number;
  role: Role;
  added_at: string;
}

export const DRAFT_PROJECT_ID = 1;
export const ACTIVE_PROJECT_ID = 2;

/** One draft and one active project, as in the backend seed. */
export function seedProjects(): MockProject[] {
  return [
    {
      id: DRAFT_PROJECT_ID,
      name: 'Support reply tone',
      description: 'Are the assistant replies polite, clear and on brand?',
      status: 'draft',
      reviews_per_item: 2,
      lease_minutes: 30,
      adjudication_threshold: 0.25,
      blind_model_labels: true,
      created_at: '2026-01-12T09:30:00Z',
    },
    {
      id: ACTIVE_PROJECT_ID,
      name: 'Summarisation quality',
      description: 'News summaries from three models, scored for accuracy and coverage.',
      status: 'active',
      reviews_per_item: 2,
      lease_minutes: 30,
      adjudication_threshold: 0.25,
      blind_model_labels: true,
      created_at: '2026-01-05T14:00:00Z',
    },
  ];
}

export function seedMembers(): MockMember[] {
  const member = (project_id: number, user_id: number, role: Role): MockMember => ({
    project_id,
    user_id,
    role,
    added_at: '2026-01-12T09:30:00Z',
  });
  return [
    member(DRAFT_PROJECT_ID, 2, 'owner'),
    member(DRAFT_PROJECT_ID, 4, 'reviewer'),
    member(DRAFT_PROJECT_ID, 10, 'adjudicator'),
    member(ACTIVE_PROJECT_ID, 2, 'owner'),
    member(ACTIVE_PROJECT_ID, 3, 'owner'),
    ...[4, 5, 6, 7, 8, 9].map((id) => member(ACTIVE_PROJECT_ID, id, 'reviewer')),
    member(ACTIVE_PROJECT_ID, 10, 'adjudicator'),
  ];
}
