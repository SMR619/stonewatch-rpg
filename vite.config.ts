import { defineConfig } from 'vite';

// Relative base so the same build works on itch.io, GitHub Pages and inside Electron.
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist',
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 2000,
    // index.html is the game; fight.html opens straight into the practice fight.
    rollupOptions: { input: ['index.html', 'fight.html'] },
  },
  server: { port: 5173 },
});
