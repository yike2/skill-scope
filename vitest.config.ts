import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // The shadcn files in apps/web import '@/...' (apps/web/tsconfig.json paths).
  resolve: { alias: { '@/': fileURLToPath(new URL('./apps/web/', import.meta.url)) } },
  test: {
    include: [
      'packages/*/src/**/*.test.ts',
      'apps/*/src/**/*.test.ts',
      'apps/*/components/**/*.test.{ts,tsx}',
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['packages/*/src/**', 'apps/*/src/**', 'apps/*/components/**'],
      exclude: ['**/*.test.{ts,tsx}', 'apps/*/components/ui/**'],
      thresholds: {
        lines: 70,
        functions: 70,
        branches: 70,
        statements: 70,
      },
    },
  },
});
