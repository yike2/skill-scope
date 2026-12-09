import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { USAGE } from './args.ts';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** Runs `pnpm skill-scope --help` from the repo root with the inherited environment. */
function runHelp(): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      'pnpm',
      ['skill-scope', '--help'],
      { cwd: REPO_ROOT, timeout: 25_000 },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === 'number' ? error.code : -1;
        resolve({ code, stdout, stderr });
      },
    );
  });
}

describe('bin', () => {
  it('BIN-01 the root script runs bin.ts and prints the usage', { timeout: 30_000 }, async () => {
    const { code, stdout, stderr } = await runHelp();

    expect(code).toBe(0);
    expect(stdout).toContain(USAGE);
    expect(stderr).not.toContain('ExperimentalWarning');
  });
});
