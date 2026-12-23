import { http, HttpResponse } from 'msw';

import type { Me } from '../../api/hooks/auth';
import type { User } from '../../api/types';
import { db, setSession } from '../fixtures/db';
import type { MockUser } from '../fixtures/users';
import {
  apiError,
  authenticate,
  csrfFailure,
  malformed,
  readObject,
  validationError,
} from './support';

const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;

function toUser({ id, email, display_name, is_admin }: MockUser): User {
  return { id, email, display_name, is_admin };
}

export const authHandlers = [
  http.post('*/api/v1/auth/login', async ({ request }) => {
    const failure = csrfFailure(request);
    if (failure) return failure;
    const body = await readObject(request);
    if (!body) return malformed();

    const { email, password } = body;
    const details = [];
    if (typeof email !== 'string' || email.trim() === '') {
      details.push({ field: 'email', issue: 'Enter your email address.' });
    }
    if (typeof password !== 'string' || password === '') {
      details.push({ field: 'password', issue: 'Enter your password.' });
    }
    if (typeof email !== 'string' || typeof password !== 'string' || details.length > 0) {
      return validationError(details);
    }

    const invalid = apiError(401, 'invalid_credentials', 'Email or password is incorrect.');
    const user = db.users.find(
      (candidate) => candidate.email.toLowerCase() === email.trim().toLowerCase(),
    );
    if (!user) return invalid;

    if (user.locked_until !== null && user.locked_until > Date.now()) {
      return apiError(
        429,
        'account_locked',
        `Too many failed sign-in attempts. Try again in ${LOCK_MINUTES} minutes.`,
      );
    }
    if (user.password !== password) {
      user.failed_logins += 1;
      if (user.failed_logins >= MAX_FAILED_LOGINS) {
        user.locked_until = Date.now() + LOCK_MINUTES * 60_000;
      }
      return invalid;
    }

    user.failed_logins = 0;
    user.locked_until = null;
    setSession(user.id);
    return HttpResponse.json<User>(toUser(user));
  }),

  http.post('*/api/v1/auth/logout', ({ request }) => {
    const user = authenticate(request);
    if (user instanceof Response) return user;
    setSession(null);
    return new HttpResponse(null, { status: 204 });
  }),

  http.get('*/api/v1/auth/me', ({ request }) => {
    const user = authenticate(request);
    if (user instanceof Response) return user;
    return HttpResponse.json<Me>({
      ...toUser(user),
      memberships: db.members
        .filter((member) => member.user_id === user.id)
        .map(({ project_id, role }) => ({ project_id, role })),
    });
  }),
];
