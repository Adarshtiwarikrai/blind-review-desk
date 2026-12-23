import { HttpResponse } from 'msw';

import { CSRF_HEADER, CSRF_HEADER_VALUE } from '../../api/client';
import type { ApiErrorBody, ApiErrorDetail } from '../../api/types';
import { db } from '../fixtures/db';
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
  return apiError(400, 'bad_request', 'The request body is not valid JSON.');
}
