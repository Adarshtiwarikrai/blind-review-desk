import { HttpResponse } from 'msw';

import { CSRF_HEADER, CSRF_HEADER_VALUE } from '../../api/client';
import type { ApiErrorBody, ApiErrorDetail, Page, Role } from '../../api/types';
import { db } from '../fixtures/db';
import type { MockProject } from '../fixtures/projects';
import type { MockUser } from '../fixtures/users';

/** An error in the envelope of docs/SPEC.md section 3.4. */
export function apiError(
  status: number,
  code: string,
  message: string,
  details: ApiErrorDetail[] = [],
): Response {
  return HttpResponse.json<ApiErrorBody>({ error: { code, message, details } }, { status });
}

export function validationError(details: ApiErrorDetail[]): Response {
  return apiError(422, 'validation_failed', 'Some fields are invalid.', details);
}

export function notFound(): Response {
  return apiError(404, 'not_found', 'Not found.');
}

export function forbidden(): Response {
  return apiError(403, 'forbidden', 'Not allowed.');
}

/** Every non-GET request must carry the CSRF header; returns the 403 when it is missing. */
export function csrfFailure(request: Request): Response | null {
  if (request.method === 'GET' || request.headers.get(CSRF_HEADER) === CSRF_HEADER_VALUE) {
    return null;
  }
  return apiError(403, 'csrf_header_missing', `The ${CSRF_HEADER} header is required.`);
}

/** The signed-in user, or the response to send instead (403 without CSRF header, 401). */
export function authenticate(request: Request): MockUser | Response {
  const failure = csrfFailure(request);
  if (failure) return failure;
  const user = db.users.find((candidate) => candidate.id === db.sessionUserId);
  return user ?? apiError(401, 'unauthenticated', 'Sign in to continue.');
}

/** The JSON body as an object, or `null` when it is missing or not an object. */
export async function readObject(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json();
    return typeof body === 'object' && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function malformed(): Response {
  return apiError(400, 'malformed_request', 'The request body is not valid JSON.');
}

export function roleIn(projectId: number, userId: number): Role | null {
  const membership = db.members.find(
    (member) => member.project_id === projectId && member.user_id === userId,
  );
  return membership?.role ?? null;
}

interface ProjectAccess {
  user: MockUser;
  project: MockProject;
  role: Role | null;
}

/**
 * Resolve the project of a request and check the caller against it, as the contract describes:
 * 404 for an unknown project and for a non-member (existence is not leaked), 403 for a member
 * whose role is not in `allowed`. Admins pass every read, and writes that an owner may do.
 */
export function projectAccess(
  request: Request,
  projectId: string | readonly string[] | undefined,
  allowed: 'member' | Role[],
): ProjectAccess | Response {
  const user = authenticate(request);
  if (user instanceof Response) return user;

  const project = db.projects.find((candidate) => candidate.id === Number(projectId));
  if (!project) return notFound();
  const role = roleIn(project.id, user.id);

  if (user.is_admin) {
    const mayWrite = allowed === 'member' || allowed.includes('owner');
    return request.method === 'GET' || mayWrite ? { user, project, role } : forbidden();
  }
  if (!role) return notFound();
  if (allowed !== 'member' && !allowed.includes(role)) return forbidden();
  return { user, project, role };
}

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;

/** As the backend does: base64url, unpadded, of the JSON array `[id]`. */
function encodeCursor(id: number): string {
  return btoa(JSON.stringify([id]))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function decodeCursor(cursor: string): number | null {
  try {
    const parsed: unknown = JSON.parse(atob(cursor.replace(/-/g, '+').replace(/_/g, '/')));
    if (!Array.isArray(parsed) || parsed.length !== 1) return null;
    const id: unknown = parsed[0];
    return typeof id === 'number' && Number.isInteger(id) ? id : null;
  } catch {
    return null;
  }
}

/**
 * Keyset pagination over rows that are already in their final order. The cursor names the last
 * row of the previous page, so rows inserted meanwhile never shift a page.
 */
export function paginate<T extends { id: number }>(rows: T[], request: Request): Response {
  const params = new URL(request.url).searchParams;

  const rawLimit = params.get('limit');
  const limit = rawLimit === null ? DEFAULT_LIMIT : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return validationError([{ field: 'limit', issue: `Must be between 1 and ${MAX_LIMIT}.` }]);
  }

  let start = 0;
  const cursor = params.get('cursor');
  if (cursor !== null) {
    const lastId = decodeCursor(cursor);
    const index = rows.findIndex((row) => row.id === lastId);
    if (lastId === null || index === -1) {
      return apiError(400, 'invalid_cursor', 'The cursor is not valid.');
    }
    start = index + 1;
  }

  const items = rows.slice(start, start + limit);
  const last = items[items.length - 1];
  const hasMore = start + limit < rows.length;
  return HttpResponse.json<Page<T>>({
    items,
    next_cursor: hasMore && last ? encodeCursor(last.id) : null,
  });
}

/** 409 for a write in an archived project: it is read-only (SPEC 3.4.2, "Archived projects"). */
export function projectArchived(): Response {
  return apiError(
    409,
    'project_archived',
    'This project is archived and can no longer be changed.',
  );
}

/**
 * End the open claims in a project, or only the one of `reviewerId`: the project was archived,
 * or the reviewer is no longer one. As when a lease runs out, the assignment becomes `expired`,
 * keeps its draft, and its slot goes back to the pool.
 */
export function endClaims(projectId: number, reviewerId?: number): void {
  for (const assignment of db.assignments) {
    if (assignment.project_id !== projectId || assignment.status !== 'claimed') continue;
    if (reviewerId !== undefined && assignment.reviewer_id !== reviewerId) continue;
    assignment.status = 'expired';
    const item = db.items.find((candidate) => candidate.id === assignment.item_id);
    if (item) item.slots_taken -= 1;
  }
}
