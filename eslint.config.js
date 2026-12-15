import js from '@eslint/js';
import nextPlugin from '@next/eslint-plugin-next';
import reactHooks from 'eslint-plugin-react-hooks';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      'docs/**',
      '.claude/skills/lucian-uxui/**',
      '**/.next/**',
      'apps/web/next-env.d.ts',
      'reports/**',
      '.stryker-tmp/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  // Plain Node scripts (hooks, repo scripts) use these Node globals.
  {
    files: ['**/*.mjs'],
    languageOptions: { globals: { process: 'readonly', console: 'readonly', URL: 'readonly' } },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    plugins: {
      ...nextPlugin.configs['core-web-vitals'].plugins,
      ...reactHooks.configs.flat.recommended.plugins,
    },
    rules: {
      ...nextPlugin.configs['core-web-vitals'].rules,
      ...reactHooks.configs.flat.recommended.rules,
    },
    settings: { next: { rootDir: 'apps/web/' } },
  },
  // Written by the shadcn CLI (docs/tech/web.md 4.1) and kept as it ships.
  {
    files: ['apps/web/hooks/use-mobile.ts'],
    rules: { 'react-hooks/set-state-in-effect': 'off' },
  },
  prettier,
);
