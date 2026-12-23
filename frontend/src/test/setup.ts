import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';

import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterAll, afterEach, beforeAll } from 'vitest';

import { resetDb } from '../mocks/fixtures/db';
import { server } from '../mocks/server';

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

afterEach(() => {
  cleanup();
  server.resetHandlers();
  resetDb();
});

afterAll(() => server.close());
