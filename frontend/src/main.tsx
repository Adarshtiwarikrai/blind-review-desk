import { boot } from './boot';
import './styles/tokens.css';
import './styles/global.css';

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element');

void boot(container, {
  mock: import.meta.env.VITE_API_MOCK === '1',
  startMock: async () => {
    // The flag is a build-time constant, so this early return lets the bundler drop the import
    // below, and with it the whole mock (about 108 kB gzip), from a build for the real API.
    if (import.meta.env.VITE_API_MOCK !== '1') return;
    const { worker } = await import('./mocks/browser');
    await worker.start({ onUnhandledRequest: 'bypass' });
  },
});
