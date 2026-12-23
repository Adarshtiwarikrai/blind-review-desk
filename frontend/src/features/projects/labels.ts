import type { Project, Role } from '../../api/types';
import type { BadgeTone } from '../../components/Badge';

export const STATUS_LABEL: Record<Project['status'], string> = {
  draft: 'Draft',
  active: 'Active',
  archived: 'Archived',
};

export const STATUS_TONE: Record<Project['status'], BadgeTone> = {
  draft: 'warning',
  active: 'success',
  archived: 'neutral',
};

export const ROLE_LABEL: Record<Role, string> = {
  owner: 'Owner',
  reviewer: 'Reviewer',
  adjudicator: 'Adjudicator',
};

export function totalItems(project: Project): number {
  const { open, needs_adjudication, resolved } = project.item_counts;
  return open + needs_adjudication + resolved;
}
