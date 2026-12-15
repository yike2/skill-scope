import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { UPDATE_HINT, USAGE } from './args.ts';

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

// Temp HOME folders, so no run reads the real ~/.skill-scope or ~/.claude; removed after each test.
const homes: string[] = [];

afterEach(async () => {
  await Promise.all(homes.splice(0).map((h) => rm(h, { recursive: true, force: true })));
});

/** Runs `pnpm skill-scope <args>` from the repo root with HOME in a fresh temporary folder. */
async function runBin(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const home = await mkdtemp(join(tmpdir(), 'cli-bin-'));
  homes.push(home);
  return new Promise((resolve) => {
    execFile(
      'pnpm',
      ['--silent', 'skill-scope', ...args],
      { cwd: REPO_ROOT, timeout: 25_000, env: { ...process.env, HOME: home } },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === 'number' ? error.code : -1;
        resolve({ code, stdout, stderr });
      },
    );
  });
}

const VALUE_MARKER = 'REJECTED-VALUE-MARKER';
const NOT_CONNECTED =
  'skill-scope: not connected; run "skill-scope connect --server <url>" first\n';

describe('bin: the update hint', () => {
  it.each([
    ['an unknown command', [VALUE_MARKER], 'unknown command'],
    ['grade --limit 0', ['grade', '--limit', '0'], '--limit must be an integer ≥ 1'],
  ])(
    'BIN-02 a usage error (%s) exits 2 and ends stderr with the hint once',
    { timeout: 30_000 },
    async (_name, args, problem) => {
      const { code, stdout, stderr } = await runBin(args);

      expect(code).toBe(2);
      expect(stdout).toBe('');
      expect(stderr).toContain('releases/latest');
      expect(stderr).toBe(`skill-scope: ${problem}\n${USAGE}${UPDATE_HINT}\n`);
      expect(stderr.split('releases/latest')).toHaveLength(2);
      expect(stderr).not.toContain(VALUE_MARKER);
    },
  );

  it(
    'BIN-03 daemon with no config exits 1 and ends stderr with the hint',
    { timeout: 30_000 },
    async () => {
      const { code, stdout, stderr } = await runBin(['daemon']);

      expect(code).toBe(1);
      expect(stdout).toBe('');
      expect(stderr).toContain('releases/latest');
      expect(stderr).toBe(`${NOT_CONNECTED}${UPDATE_HINT}\n`);
    },
  );

  it.each([[['--help']], [['--version']], [['report', '--db', '<temp>']]])(
    'BIN-04 exit 0 (%j) prints no hint',
    { timeout: 30_000 },
    async (args) => {
      const db = join(await mkdtemp(join(tmpdir(), 'cli-bin-db-')), 'x.db');
      homes.push(join(db, '..'));
      const { code, stdout, stderr } = await runBin(args.map((a) => (a === '<temp>' ? db : a)));

      expect(code).toBe(0);
      expect(stdout).not.toContain('releases/latest');
      expect(stderr).not.toContain('releases/latest');
    },
  );
});
