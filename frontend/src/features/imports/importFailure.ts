import { isApiError } from '../../api/errors';
import { errorMessage } from '../../components/ErrorState';

function asSentence(text: string): string {
  const trimmed = text.trim();
  const capitalised = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  return /[.!?]$/.test(capitalised) ? capitalised : `${capitalised}.`;
}

/**
 * Why an upload was refused, in words the user can act on.
 *
 * Most refusals carry a usable `message`. Two do not (docs/SPEC.md section 3.4.1):
 * - a 422 without a report keeps the generic "Some fields are invalid." as its message and
 *   puts the actual reason in `details` (a file with no lines);
 * - `payload_too_large` comes from the transport-level size cap, which knows nothing about
 *   imports; to the user it is the same thing as `file_too_large`.
 */
export function importFailureReason(error: unknown): string {
  if (!isApiError(error)) return errorMessage(error);
  if (error.code === 'payload_too_large') {
    return 'The file is larger than 5 MB. Split it into smaller files.';
  }
  if (error.status === 422 && error.details.length > 0) {
    return error.details.map((detail) => asSentence(detail.issue)).join(' ');
  }
  return error.message;
}
