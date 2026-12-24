import { http, HttpResponse } from 'msw';

import type { ItemList, Member, Role } from '../../api/types';
import { db } from '../fixtures/db';
import type { MockMember } from '../fixtures/projects';
import {
  apiError,
  endClaims,
  malformed,
  notFound,
  projectAccess,
  readObject,
  validationError,
} from './support';

const ROLES: readonly string[] = ['owner', 'reviewer', 'adjudicator'];

function isRole(value: unknown): value is Role {
  return typeof value === 'string' && ROLES.includes(value);
}

function toMember(membership: MockMember): Member {
  const user = db.users.find((candidate) => candidate.id === membership.user_id);
  if (!user) throw new Error(`Membership of unknown user ${membership.user_id}`);
  return {
    user_id: user.id,
    email: user.email,
    display_name: user.display_name,
    role: membership.role,
    added_at: membership.added_at,
  };
}

/** A project must always keep at least one owner. */
function isLastOwner(membership: MockMember): boolean {
  return (
    membership.role === 'owner' &&
    !db.members.some(
      (other) =>
        other.project_id === membership.project_id &&
        other.role === 'owner' &&
        other.user_id !== membership.user_id,
    )
  );
}

const lastOwner = () => apiError(409, 'last_owner', 'A project must keep at least one owner.');

const invalidRole = () =>
  validationError([{ field: 'role', issue: 'Must be owner, reviewer or adjudicator.' }]);

export const memberHandlers = [
  http.get('*/api/v1/projects/:pid/members', ({ request, params }) => {
    const access = projectAccess(request, params.pid, 'member');
    if (access instanceof Response) return access;
    return HttpResponse.json<ItemList<Member>>({
      items: db.members
        .filter((member) => member.project_id === access.project.id)
        .sort((a, b) => a.user_id - b.user_id)
        .map(toMember),
    });
  }),

  http.post('*/api/v1/projects/:pid/members', async ({ request, params }) => {
    const access = projectAccess(request, params.pid, ['owner']);
    if (access instanceof Response) return access;
    const body = await readObject(request);
    if (!body) return malformed();

    const { email, role } = body;
    if (typeof email !== 'string' || !email.includes('@')) {
      return validationError([{ field: 'email', issue: 'Enter a valid email address.' }]);
    }
    if (!isRole(role)) return invalidRole();

    const user = db.users.find(
      (candidate) => candidate.email.toLowerCase() === email.trim().toLowerCase(),
    );
    if (!user) return apiError(404, 'user_not_found', 'No user has this email address.');
    const projectId = access.project.id;
    if (db.members.some((m) => m.project_id === projectId && m.user_id === user.id)) {
      return apiError(409, 'already_member', 'This user is already a member of the project.');
    }

    const membership: MockMember = {
      project_id: projectId,
      user_id: user.id,
      role,
      added_at: new Date().toISOString(),
    };
    db.members.push(membership);
    return HttpResponse.json<Member>(toMember(membership), { status: 201 });
  }),

  http.patch('*/api/v1/projects/:pid/members/:uid', async ({ request, params }) => {
    const access = projectAccess(request, params.pid, ['owner']);
    if (access instanceof Response) return access;
    const body = await readObject(request);
    if (!body) return malformed();
    if (!isRole(body.role)) return invalidRole();

    const membership = db.members.find(
      (m) => m.project_id === access.project.id && m.user_id === Number(params.uid),
    );
    if (!membership) return notFound();
    if (body.role !== 'owner' && isLastOwner(membership)) return lastOwner();

    // Someone who stops being a reviewer gives up the item they hold.
    if (membership.role === 'reviewer' && body.role !== 'reviewer') {
      endClaims(access.project.id, membership.user_id);
    }
    membership.role = body.role;
    return HttpResponse.json<Member>(toMember(membership));
  }),

  http.delete('*/api/v1/projects/:pid/members/:uid', ({ request, params }) => {
    const access = projectAccess(request, params.pid, ['owner']);
    if (access instanceof Response) return access;

    const membership = db.members.find(
      (m) => m.project_id === access.project.id && m.user_id === Number(params.uid),
    );
    if (!membership) return notFound();
    if (isLastOwner(membership)) return lastOwner();

    if (membership.role === 'reviewer') endClaims(access.project.id, membership.user_id);
    db.members.splice(db.members.indexOf(membership), 1);
    return new HttpResponse(null, { status: 204 });
  }),
];
