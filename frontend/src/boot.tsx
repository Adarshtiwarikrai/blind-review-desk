import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';

interface BootOptions {
  /** Whether the API is played by the in-browser mock (`VITE_API_MOCK=1`). */
  mock: boolean;
  /** Starts the mock service worker; rejects when the browser will not register it. */
  startMock: () => Promise<unknown>;
}

/**
 * Shown instead of the app when it was built to run on the mock API and the mock cannot start.
 * Rendering the app anyway would send every request to a server that does not exist and show
 * a page of unexplained errors; rendering nothing (what happened before) is worse.
 */
function MockUnavailable({ reason }: { reason: string }) {
  return (
    <main style={{ maxWidth: '40rem', margin: '4rem auto', padding: '0 1rem' }}>
      <h1>The demo API could not start</h1>
      <div role="alert">
        <p>
          This build of Kappa Desk runs on an API simulated inside the browser by a service worker,
          and the browser did not let it start.
        </p>
        <ul>
          <li>
            Open the page on <code>http://localhost</code> or over HTTPS: browsers refuse service
            workers on any other address.
          </li>
          <li>Leave private browsing, where some browsers turn service workers off.</li>
          <li>
            Or run the app against the real API: stop this server and run <code>make up</code>.
          </li>
        </ul>
        <p>
          What the browser reported: <code>{reason}</code>
        </p>
      </div>
    </main>
  );
}

export async function boot(container: HTMLElement, { mock, startMock }: BootOptions) {
  const root = createRoot(container);
  if (mock) {
    try {
      await startMock();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      root.render(<MockUnavailable reason={reason} />);
      return;
    }
  }
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
