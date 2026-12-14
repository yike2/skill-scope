// Bundles the CLI into one file for the release tarball (docs/tech/cli.md 1.2).
//
// Usage: node packages/cli/build.mjs [outDir]   (default packages/cli/dist)
import { chmodSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const cliRoot = fileURLToPath(new URL('./', import.meta.url));
const outDir = process.argv[2] === undefined ? join(cliRoot, 'dist') : resolve(process.argv[2]);

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const { version } = readJson(join(cliRoot, 'package.json'));
const { engines } = readJson(join(cliRoot, '..', '..', 'package.json'));

const bundle = join(outDir, 'skill-scope.js');
try {
  await build({
    entryPoints: [join(cliRoot, 'src', 'bin.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile: bundle,
    logLevel: 'warning',
    banner: {
      js: [
        // Hides the node:sqlite ExperimentalWarning, as the root skill-scope script does.
        '#!/usr/bin/env -S node --disable-warning=ExperimentalWarning',
        // A real require for the CommonJS ws code, which requires Node built-ins.
        "import { createRequire } from 'node:module';",
        'const require = createRequire(import.meta.url);',
      ].join('\n'),
    },
  });
} catch (error) {
  // esbuild has already printed its own errors; print anything else.
  if (!Array.isArray(error?.errors)) console.error(error);
  process.exit(1);
}
chmodSync(bundle, 0o755);

copyFileSync(join(cliRoot, 'node_modules', 'ws', 'LICENSE'), join(outDir, 'ws-LICENSE'));

const manifest = {
  name: 'skill-scope',
  version,
  description: 'Evaluates Skills, Subagents and Rule Files in real coding-agent Sessions',
  type: 'module',
  bin: { 'skill-scope': 'skill-scope.js' },
  engines: { node: engines.node },
  files: ['skill-scope.js', 'ws-LICENSE'],
};
writeFileSync(join(outDir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
