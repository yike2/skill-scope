// PostToolUse hook for Edit and Write: format the edited file with Prettier, then lint it with
// ESLint. Lint errors go back to Claude (exit 2) so it fixes them before going on. Anything else
// (bad input, a file outside the repo, a tool that cannot start, a Prettier parse error) is
// skipped quietly, so the hook never blocks an edit by itself.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';

const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();

let file;
try {
  file = JSON.parse(readFileSync(0, 'utf8')).tool_input?.file_path;
} catch {
  process.exit(0);
}
if (typeof file !== 'string') process.exit(0);

const rel = relative(root, file);
if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) process.exit(0);

// Run the repo's own binaries with this Node: no PATH lookup, works the same on Windows.
// Before `pnpm install` they are missing; skip them then.
const run = (bin, args) => {
  const path = join(root, 'node_modules', bin);
  if (!existsSync(path)) return { status: null };
  return spawnSync(process.execPath, [path, ...args], { cwd: root, encoding: 'utf8' });
};

run('prettier/bin/prettier.cjs', ['--write', '--ignore-unknown', rel]);

if (/\.(ts|tsx|js|mjs|cjs)$/.test(rel)) {
  const lint = run('eslint/bin/eslint.js', ['--no-warn-ignored', rel]);
  if (lint.status === 1) {
    process.stderr.write(`ESLint found problems in ${rel}:\n${lint.stdout}${lint.stderr}`);
    process.exit(2);
  }
}
