/** Mock of user administration (docs/SPEC.md section 3.4, `/users`): admins only. */
import { http, HttpResponse } from 'msw';

import type { ApiErrorDetail, User } from '../../api/types';
import { db, nextId } from '../fixtures/db';
import { MOCK_PASSWORD, type MockUser } from '../fixtures/users';
import {
  apiError,
  authenticate,
  forbidden,
  malformed,
  notFound,
  paginate,
  readObject,
  validationError,
} from './support';

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function toUser({ id, email, display_name, is_admin }: MockUser): User {
  return { id, email, display_name, is_admin };
}

function admin(request: Request): MockUser | Response {
  const user = authenticate(request);
  if (user instanceof Response) return user;
  return user.is_admin ? user : forbidden();
}

/** Validate the fields that are present; `null` counts as absent, as in `UserUpdate`. */
function fieldErrors(body: Record<string, unknown>): ApiErrorDetail[] {
  const details: ApiErrorDetail[] = [];
  const { email, display_name, password, is_admin } = body;
  const given = (value: unknown) => value !== undefined && value !== null;

  if (given(email) && !(typeof email === 'string' && email.length <= 254 && EMAIL.test(email))) {
    details.push({ field: 'email', issue: 'Must be an email address.' });
  }
  if (
    given(display_name) &&
    !(typeof display_name === 'string' && display_name.length >= 1 && display_name.length <= 80)
  ) {
    details.push({ field: 'display_name', issue: 'Must be between 1 and 80 characters.' });
  }
  if (
    given(password) &&
    !(typeof password === 'string' && password.length >= 10 && password.length <= 128)
  ) {
    details.push({ field: 'password', issue: 'Must be between 10 and 128 characters.' });
  }
  if (given(is_admin) && typeof is_admin !== 'boolean') {
    details.push({ field: 'is_admin', issue: 'Must be true or false.' });
  }
  return details;
}

function unknownFields(body: Record<string, unknown>, known: string[]): ApiErrorDetail[] {
  return Object.keys(body)
    .filter((field) => !known.includes(field))
    .map((field) => ({ field, issue: 'Unknown field.' }));
}

export const userHandlers = [
  http.get('*/api/v1/users', ({ request }) => {
    const caller = admin(request);
    if (caller instanceof Response) return caller;
    const q = (new URL(request.url).searchParams.get('q') ?? '').toLowerCase();
    const rows = db.users
      .filter(
        (user) =>
          q === '' ||
          user.email.toLowerCase().startsWith(q) ||
          user.display_name.toLowerCase().startsWith(q),
      )
      .sort((a, b) => a.id - b.id)
      .map(toUser);
    return paginate(rows, request);
  }),

  http.post('*/api/v1/users', async ({ request }) => {
    const caller = admin(request);
    if (caller instanceof Response) return caller;
    const body = await readObject(request);
    if (!body) return malformed();

    const details = [
      ...unknownFields(body, ['email', 'display_name', 'password', 'is_admin']),
      ...['email', 'display_name', 'password']
        .filter((field) => body[field] === undefined || body[field] === null)
        .map((field) => ({ field, issue: 'Field required.' })),
      ...fieldErrors(body),
    ];
    if (details.length > 0) return validationError(details);

    const email = String(body.email).toLowerCase();
    if (db.users.some((user) => user.email.toLowerCase() === email)) {
      return apiError(409, 'email_taken', 'An account with this email already exists.');
    }
    const user: MockUser = {
      id: nextId(),
      email,
      display_name: String(body.display_name),
      is_admin: body.is_admin === true,
      password: typeof body.password === 'string' ? body.password : MOCK_PASSWORD,
      failed_logins: 0,
      locked_until: null,
    };
    db.users.push(user);
    return HttpResponse.json<User>(toUser(user), { status: 201 });
  }),

  http.patch('*/api/v1/users/:userId', async ({ request, params }) => {
    const caller = admin(request);
    if (caller instanceof Response) return caller;
    const body = await readObject(request);
    if (!body) return malformed();
    const user = db.users.find((candidate) => candidate.id === Number(params.userId));
    if (!user) return notFound();

    const details = [
      ...unknownFields(body, ['display_name', 'password', 'is_admin']),
      ...fieldErrors(body),
    ];
    if (details.length > 0) return validationError(details);
    if (user.id === caller.id && body.is_admin === false) {
      return apiError(
        409,
        'cannot_demote_self',
        'You cannot remove your own administrator rights.',
      );
    }

    if (typeof body.display_name === 'string') user.display_name = body.display_name;
    if (typeof body.is_admin === 'boolean') user.is_admin = body.is_admin;
    if (typeof body.password === 'string') {
      user.password = body.password;
      // A reset lets a locked-out user in again.
      user.failed_logins = 0;
      user.locked_until = null;
    }
    return HttpResponse.json<User>(toUser(user));
  }),
];
