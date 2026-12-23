import type { ApiErrorDetail } from './types';

interface ApiErrorInit {
  status: number;
  code: string;
  message: string;
  details?: ApiErrorDetail[];
  requestId?: string;
  body?: unknown;
}

/**
 * Every failed request surfaces as an `ApiError`, whether the server answered with the error
 * envelope, answered with something else, or could not be reached at all (`status` 0).
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: ApiErrorDetail[];
  readonly requestId: string | undefined;
  /**
   * The parsed response body, whatever its shape. Most callers never need it; it exists for the
   * few endpoints that answer an error status with a payload of their own (a rejected import
   * returns its line report with 422).
   */
  readonly body: unknown;

  constructor({ status, code, message, details = [], requestId, body }: ApiErrorInit) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
    this.body = body;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseDetails(value: unknown): ApiErrorDetail[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) =>
    isRecord(entry) && typeof entry.field === 'string' && typeof entry.issue === 'string'
      ? [{ field: entry.field, issue: entry.issue }]
      : [],
  );
}

/** Build an `ApiError` from a response body, tolerating bodies that are not the envelope. */
export function toApiError(status: number, body: unknown): ApiError {
  const error = isRecord(body) ? body.error : undefined;
  if (isRecord(error) && typeof error.code === 'string' && typeof error.message === 'string') {
    return new ApiError({
      status,
      code: error.code,
      message: error.message,
      details: parseDetails(error.details),
      requestId: typeof error.request_id === 'string' ? error.request_id : undefined,
      body,
    });
  }
  return new ApiError({
    status,
    code: 'unexpected_response',
    message: `The server answered ${status} without an error description.`,
    body,
  });
}
