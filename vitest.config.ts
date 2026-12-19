import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@texpane/core': path.join(root, 'packages/core/src/index.ts'),
      '@texpane/editor': path.join(root, 'packages/editor/src/index.ts')
    }
  },
  test: {
    include: ['packages/**/test/**/*.test.ts', 'tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 45000,
    hookTimeout: 45000,
    fileParallelism: false,
    pool: 'forks'
  }
});
