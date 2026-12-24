import { afterEach, beforeAll } from 'vitest';

import { server } from '../../../mocks/server';

export interface SeenRequest {
  method: string;
  path: string;
  /** The parsed JSON body, or `undefined` when the request has none. */
  body: unknown;
}

/**
 * Every request the app makes during a test of this file, in order, with its JSON body: what a
 * test needs to assert the exact payload of a call, or that a call was never made. Call it once
 * at the top of a test file.
 */
export function recordRequests(): SeenRequest[] {
  const seen: SeenRequest[] = [];
  beforeAll(() => {
    server.events.on('request:start', ({ request }) => {
      const entry: SeenRequest = {
        method: request.method,
        path: new URL(request.url).pathname.replace('/api/v1', ''),
        body: undefined,
      };
      seen.push(entry);
      void request
        .clone()
        .text()
        .then((text) => {
          if (text !== '') entry.body = JSON.parse(text) as unknown;
        });
    });
  });
  afterEach(() => {
    seen.length = 0;
  });
  return seen;
}
