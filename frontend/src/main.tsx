import { boot } from './boot';
import './styles/tokens.css';
import './styles/global.css';

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element');

void boot(container, {
  mock: import.meta.env.VITE_API_MOCK === '1',
  startMock: async () => {
    // Imported on demand so the mock stays out of a build that talks to the real API.
    const { worker } = await import('./mocks/browser');
    await worker.start({ onUnhandledRequest: 'bypass' });
  },
});
