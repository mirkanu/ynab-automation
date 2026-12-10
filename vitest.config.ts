import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    environment: 'node',
    // The Cloudflare Worker in worker/ has its own dependencies and its own
    // test suite; it is not part of the application's suite.
    exclude: ['**/node_modules/**', '**/dist/**', 'worker/**'],
  },
});
