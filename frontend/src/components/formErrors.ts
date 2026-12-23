import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';

import { isApiError } from '../api/errors';

/**
 * Copy the `details` of an API validation error onto the form fields they name.
 *
 * `fields` lists the form's field names; a detail for any other field is left for the caller to
 * show as a form-level message. Returns whether at least one field received a message.
 */
export function applyFieldErrors<T extends FieldValues>(
  error: unknown,
  setError: UseFormSetError<T>,
  fields: readonly Path<T>[],
): boolean {
  if (!isApiError(error)) return false;
  let applied = false;
  for (const detail of error.details) {
    const field = fields.find((name) => name === detail.field);
    if (!field) continue;
    setError(field, { type: 'server', message: detail.issue }, { shouldFocus: !applied });
    applied = true;
  }
  return applied;
}
