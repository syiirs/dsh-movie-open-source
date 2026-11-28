import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const catalogRatingFile = path.resolve(__dirname, '../../data/catalog-score-sources.json');
const catalogRatingIndex = existsSync(catalogRatingFile) ? JSON.parse(readFileSync(catalogRatingFile, 'utf8')) : {};

export default defineConfig({
  base: './',
  define: { __CATALOG_RATING_INDEX__: JSON.stringify(catalogRatingIndex) },
  plugins: [
    vue(),
    viteSingleFile(),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      '@shared': path.resolve(__dirname, '../../packages/shared/src/index.ts'),
    },
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false,
    sourcemap: false,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
  server: {
    port: 5289,
    proxy: { '/api': 'http://127.0.0.1:5288' },
  },
});
