import { defineConfig } from 'vite';

// Relative base so the same build works on itch.io, GitHub Pages and inside Electron.
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist',
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 2000,
  },
  server: { port: 5173 },
});
