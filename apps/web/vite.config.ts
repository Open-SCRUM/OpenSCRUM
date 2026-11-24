import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // `@/` is the web app's src folder; the shadcn/ui components import through it.
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  server: {
    // In development the API server runs separately; in production it serves
    // the built app itself, so the same relative URLs work in both.
    proxy: {
      '/api': 'http://localhost:3000',
      '/ws': { target: 'ws://localhost:3000', ws: true },
    },
  },
});
