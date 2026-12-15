import base from './vitest.config.ts';

// The tests `pnpm mutation` runs (stryker.config.json): no component tests, as no mutated file is a component.
export default {
  ...base,
  test: { ...base.test, include: ['packages/*/src/**/*.test.ts', 'apps/*/src/**/*.test.ts'] },
};
