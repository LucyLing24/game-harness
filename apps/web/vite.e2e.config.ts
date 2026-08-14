import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Vite config used ONLY by Playwright — points at the mock bridge on
// 19173 and serves the web app on 19174. This keeps the E2E run
// completely orthogonal to the user's local dev servers (5173/7173).
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 19174,
    strictPort: true,
    proxy: {
      '/api': 'http://127.0.0.1:19173',
      '/ws': { target: 'ws://127.0.0.1:19173', ws: true },
    },
  },
});
