import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Inside docker compose the API is reachable as `api`; override when running Vite elsewhere.
const apiTarget = process.env.VITE_PROXY_TARGET ?? 'http://api:8000';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: apiTarget, changeOrigin: true },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: { modules: { classNameStrategy: 'non-scoped' } },
    restoreMocks: true,
    // Page tests drive whole forms through user-event; on a busy machine (CI runners, a
    // laptop running the stack) the slowest take several times their usual 2 s.
    testTimeout: 20_000,
  },
});
