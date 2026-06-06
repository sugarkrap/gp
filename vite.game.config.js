import { defineConfig } from 'vite';
import angular from '@analogjs/vite-plugin-angular';
import { resolve } from 'path';

export default defineConfig({
  base: './',
  plugins: [
    angular({
      tsconfig: resolve(__dirname, 'tsconfig.app.json'),
      jit: true,
    }),
  ],
  optimizeDeps: {
    include: ['@angular/compiler'],
  },
  build: {
    outDir: 'dist-game',
    rollupOptions: {
      input: resolve(__dirname, 'index.game.html'),
    },
  },
  publicDir: 'assets',
});
