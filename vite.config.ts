import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

// Set GITHUB_PAGES=true (or BASE_PATH=/repo/) when building for a project page.
// For a user/org page (<user>.github.io) leave it unset.
const repo = process.env.GITHUB_REPOSITORY?.split('/')[1];
const base =
  process.env.BASE_PATH ?? (process.env.GITHUB_PAGES ? `/${repo ?? 'quizforge'}/` : '/');

export default defineConfig({
  plugins: [react()],
  base,
  define: {
    // StegCloak (used by the Gimkit adapter) is CommonJS and expects Node globals.
    global: 'globalThis',
  },
  resolve: {
    alias: {
      // The Node build of lzutf8 pulls readable-stream; the UMD build is browser-safe.
      lzutf8: resolve(__dirname, 'node_modules/lzutf8/build/production/lzutf8.min.js'),
      buffer: 'buffer/',
      events: 'events/',
      process: 'process/browser',
      stream: 'stream-browserify',
      util: 'util/',
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    target: 'es2020',
    chunkSizeWarningLimit: 1200,
  },
  server: {
    port: 5173,
  },
});
