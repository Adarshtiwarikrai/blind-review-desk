import type { Project } from '../../api/types';

/**
 * Only members with the reviewer role review. An admin can read every project but is not handed
 * items, and owners and adjudicators see the results that reviewers must not.
 */
export function canReview(project: Project): boolean {
  return project.my_role === 'reviewer';
}
