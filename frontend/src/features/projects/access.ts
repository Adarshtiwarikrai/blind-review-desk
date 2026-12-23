import type { Me } from '../../api/hooks/auth';
import type { Project } from '../../api/types';

/** Owners manage a project; so may an admin, who passes every owner check of the API. */
export function canManage(project: Project, user: Me): boolean {
  return project.my_role === 'owner' || user.is_admin;
}

/** Items carry model labels and other reviewers' results, which reviewers must not see. */
export function canBrowseItems(project: Project, user: Me): boolean {
  return canManage(project, user) || project.my_role === 'adjudicator';
}
