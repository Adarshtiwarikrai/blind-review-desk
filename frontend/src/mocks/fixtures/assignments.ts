import type { Assignment } from '../../api/types';
import { ACTIVE_PROJECT_ID } from './projects';

/** An assignment as stored. Submitted scores stay in `draft`: the mock has no `scores` table. */
export interface MockAssignment {
  id: number;
  item_id: number;
  project_id: number;
  reviewer_id: number;
  status: Assignment['status'];
  draft: Assignment['draft'];
  claimed_at: string;
  lease_expires_at: string;
  submitted_at: string | null;
  /** The reviewer had released this item before they were handed it again. */
  skipped_before: boolean;
  /** The draft was carried over from the reviewer's expired assignment of the same item. */
  draft_recovered: boolean;
}

export const RITA_ID = 4;

function submitted(id: number, item_id: number, day: number): MockAssignment {
  const at = (minute: number) => `2026-01-${String(day).padStart(2, '0')}T10:${minute}:00Z`;
  return {
    id,
    item_id,
    project_id: ACTIVE_PROJECT_ID,
    reviewer_id: RITA_ID,
    status: 'submitted',
    draft: {
      scores: {
        '1': { value: 4, rationale: '' },
        '2': { value: 3, rationale: 'Leaves out the second half of the article.' },
        '3': { value: 5, rationale: '' },
        '4': { value: 1, rationale: 'Accurate, but the omission has to be fixed first.' },
      },
      comment: item_id === 3 ? 'The source article was itself hard to follow.' : '',
    },
    claimed_at: at(10),
    lease_expires_at: at(40),
    submitted_at: at(18),
    skipped_before: false,
    draft_recovered: false,
  };
}

/** Rita has reviewed two items that are resolved since, so the history is not empty for her. */
export function seedAssignments(): MockAssignment[] {
  return [submitted(1, 3, 6), submitted(2, 6, 7)];
}
