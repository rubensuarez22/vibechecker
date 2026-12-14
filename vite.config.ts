import { defineConfig } from 'vite';

// La web se sirve desde el servidor local (src/server/server.ts): `/` e `/assets/*`, sin CDN.
export default defineConfig({
  root: 'web',
  base: '/',
  build: {
    outDir: '../dist/web',
    emptyOutDir: true,
    assetsDir: 'assets',
    modulePreload: { polyfill: false },
    // Cytoscape + fcose pesan ~600 kB sin comprimir; es una herramienta local
    chunkSizeWarningLimit: 1200,
  },
});
