import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';

import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, expect } from 'vitest';

import { resetDb } from '../mocks/fixtures/db';
import { server } from '../mocks/server';
import { checkMockedResponse, takeContractViolations } from './contract';

// The jsdom environment replaces Node's FormData, File and Blob with its own, which Node's fetch
// (the one MSW intercepts) does not recognise: a jsdom FormData body is sent as the string
// "[object FormData]". Upload tests therefore use the native classes, as a browser would.
const urlEncoded = new Request('http://localhost/', {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: 'a=1',
});
Object.assign(globalThis, {
  FormData: (await urlEncoded.formData()).constructor,
  File: NodeFile,
  Blob: NodeBlob,
});

// A request without a handler is a test bug: fail loudly instead of hitting the network.
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));

// Every mocked answer must be one the backend could have given (docs/openapi.json), whether it
// comes from the shared handlers or from a handler a test installed. This is what keeps the
// mock from drifting away from the real API without anyone noticing.
server.events.on('response:mocked', ({ request, response }) => {
  checkMockedResponse(request, response);
});

afterEach(async () => {
  const violations = await takeContractViolations();

  cleanup();
  server.resetHandlers();
  resetDb();

  expect(violations.join('\n'), 'mock answers that break the API contract').toBe('');
});

afterAll(() => server.close());
