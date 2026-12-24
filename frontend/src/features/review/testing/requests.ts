import { afterEach, beforeAll } from 'vitest';

import { server } from '../../../mocks/server';

export interface SeenRequest {
  method: string;
  /** Path below `/api/v1`. */
  path: string;
  /** The query string, to read with `URLSearchParams`; empty when there is none. */
  search: string;
  /** The parsed JSON body, or `undefined` when the request has none. */
  body: unknown;
}

export interface RequestLog {
  /** Every request of the current test, in the order they were sent. */
  all: SeenRequest[];
  /** Requests still on their way to an answer. */
  pending: () => number;
  /** The requests to one endpoint, for example `to('PUT', /\/draft$/)`. */
  to: (method: string, path: RegExp | string) => SeenRequest[];
}

/**
 * Records every request the app makes during the tests of a file, with its JSON body: what a
 * test needs to assert the exact payload of a call, or that a call was never made. Call it once
 * at the top of a test file.
 */
export function recordRequests(): RequestLog {
  const all: SeenRequest[] = [];
  const inFlight = new Set<string>();

  beforeAll(() => {
    server.events.on('request:start', ({ request, requestId }) => {
      const entry: SeenRequest = {
        method: request.method,
        path: new URL(request.url).pathname.replace('/api/v1', ''),
        search: new URL(request.url).search,
        body: undefined,
      };
      all.push(entry);
      inFlight.add(requestId);
      void request
        .clone()
        .text()
        .then((text) => {
          if (text !== '') entry.body = JSON.parse(text) as unknown;
        });
    });
    server.events.on('request:end', ({ requestId }) => {
      inFlight.delete(requestId);
    });
  });
  afterEach(() => {
    all.length = 0;
    inFlight.clear();
  });

  return {
    all,
    pending: () => inFlight.size,
    to: (method, path) =>
      all.filter(
        (request) =>
          request.method === method &&
          (typeof path === 'string' ? request.path === path : path.test(request.path)),
      ),
  };
}
