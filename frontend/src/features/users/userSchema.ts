import { z } from 'zod';

/** Limits of `UserCreate` and `UserUpdate` in docs/openapi.json, with messages for the form. */
export const displayName = z
  .string()
  .trim()
  .min(1, 'Enter a name.')
  .max(80, 'Enter at most 80 characters.');

export const email = z
  .string()
  .trim()
  .min(1, 'Enter an email address.')
  .max(254, 'Enter at most 254 characters.')
  .regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, 'Enter an email address, like name@example.org.');

export const password = z
  .string()
  .min(10, 'Enter at least 10 characters.')
  .max(128, 'Enter at most 128 characters.');

export const PASSWORD_HINT = '10 to 128 characters. Tell the user: it is not shown again.';
