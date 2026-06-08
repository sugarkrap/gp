import { defineConfig } from 'vite';
import angular from '@analogjs/vite-plugin-angular';
import ViteYaml from '@modyfi/vite-plugin-yaml';
import { resolve } from 'path';

export default defineConfig({
  // Base path for production builds — change if deploying to a subdirectory
  base: './',
  plugins: [
    ViteYaml(),
    angular({
      tsconfig: resolve(__dirname, 'tsconfig.app.json'),
      jit: true,
    }),
  ],
  optimizeDeps: {
    include: ['@angular/compiler'],
  },
  server: {
    hmr: { overlay: true },
    watch: {
      usePolling: false,
      ignored: ['**/src/api/generated-asset-types.ts'],
    },
    proxy: {
      "/api": "http://localhost:3001",
    },
  },
  publicDir: 'assets',
});
