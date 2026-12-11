import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      // Shared packages are consumed from source in the browser build.
      '@hms/contracts': src('../../packages/contracts/src/index.ts'),
      '@hms/permissions': src('../../packages/permissions/src/index.ts'),
    },
  },
  server: {
    port: 5174,
    strictPort: true,
    // Local development: same-origin API calls through the dev server (production uses VITE_API_URL).
    proxy: { '/api': process.env.API_PROXY_TARGET ?? 'http://localhost:3000' },
  },
  preview: { port: 5174, strictPort: true },
});
