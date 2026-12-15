import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { UPDATE_HINT, USAGE } from './args.ts';

const CLI_ROOT = fileURLToPath(new URL('../', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const BUILD_SCRIPT = join(CLI_ROOT, 'build.mjs');
const SHEBANG = '#!/usr/bin/env -S node --disable-warning=ExperimentalWarning';
const EMPTY_STORE = 'No graded Sessions yet. Run "skill-scope grade" first.\n';
const NOTHING_GRADED = 'Saved 0 Sessions.\nEstimated cost: $0.00 of the $5.00 cap.\n';

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

/** The version in `packages/cli/package.json`, read with fs (never hard-coded). */
function packageVersion(): string {
  const { version } = readJson(join(CLI_ROOT, 'package.json'));
  if (typeof version !== 'string') throw new Error('no version in packages/cli/package.json');
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  return version;
}

/** `engines.node` of the root `package.json`. */
function enginesNode(): string {
  const { engines } = readJson(join(REPO_ROOT, 'package.json')) as { engines?: { node?: unknown } };
  if (typeof engines?.node !== 'string') throw new Error('no engines.node in package.json');
  return engines.node;
}

/** Runs a file and resolves with its exit code and output; never rejects. */
function spawn(
  file: string,
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv },
): Promise<Run> {
  return new Promise((resolve) => {
    execFile(file, args, { ...options, timeout: 25_000 }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === 'number' ? error.code : -1;
      resolve({ code, stdout, stderr });
    });
  });
}

// Temp folders, all outside the repo: the build output, the build's cwd, and the cwd and HOME of
// the bundle runs (no node_modules, no .claude).
const roots: string[] = [];
let out: string;
let runDir: string;
let build: Run = { code: -1, stdout: '', stderr: 'build did not run' };

async function tempRoot(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'cli-build-'));
  roots.push(path);
  return path;
}

beforeAll(async () => {
  out = await tempRoot();
  const buildCwd = await tempRoot();
  runDir = await tempRoot();
  build = await spawn(process.execPath, [BUILD_SCRIPT, out], { cwd: buildCwd });
}, 30_000);

afterAll(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

/** The path of a built file, after asserting it exists. */
function built(name: string): string {
  const path = join(out, name);
  expect(existsSync(path), `${name} missing (build exited ${build.code}: ${build.stderr})`).toBe(
    true,
  );
  return path;
}

/**
 * Runs the bundle directly (through its shebang), with cwd and HOME set to `runDir` and an env of
 * only PATH and HOME, so no inherited NODE_OPTIONS or NODE_NO_WARNINGS can hide a warning.
 */
function runBundle(args: string[], pathFirst?: string): Promise<Run> {
  const bundle = built('skill-scope.js');
  const path = [
    ...(pathFirst === undefined ? [] : [pathFirst]),
    dirname(process.execPath),
    process.env.PATH ?? '',
  ].join(delimiter);
  return spawn(bundle, args, { cwd: runDir, env: { PATH: path, HOME: runDir } });
}

describe('build.mjs', () => {
  it('BUILD-01 the build exits 0 and writes exactly the three files', () => {
    expect(build.code, `build stderr: ${build.stderr}`).toBe(0);
    expect(readdirSync(out).sort()).toEqual(['package.json', 'skill-scope.js', 'ws-LICENSE']);
  });

  it('BUILD-02 the bundle starts with the shebang and is executable by its owner', () => {
    const bundle = built('skill-scope.js');
    expect(readFileSync(bundle, 'utf8').split('\n')[0]).toBe(SHEBANG);
    expect(statSync(bundle).mode & 0o100).not.toBe(0);
  });

  it('BUILD-03 package.json is the installed package, with no dependencies or scripts', () => {
    const manifest = readJson(built('package.json'));
    expect(manifest).toStrictEqual({
      name: 'skill-scope',
      version: packageVersion(),
      description: 'Evaluates Skills, Subagents and Rule Files in real coding-agent Sessions',
      type: 'module',
      bin: { 'skill-scope': 'skill-scope.js' },
      engines: { node: enginesNode() },
      files: ['skill-scope.js', 'ws-LICENSE'],
    });
  });

  it('BUILD-04 ws-LICENSE is the licence of ws', () => {
    const copied = readFileSync(built('ws-LICENSE'), 'utf8');
    expect(copied).toBe(readFileSync(join(CLI_ROOT, 'node_modules', 'ws', 'LICENSE'), 'utf8'));
  });
});

describe('the bundle, run outside the repo', () => {
  it('BUILD-05 --version prints the version', { timeout: 30_000 }, async () => {
    const version = packageVersion();
    expect(await runBundle(['--version'])).toEqual({
      code: 0,
      stdout: `${version}\n`,
      stderr: '',
    });
  });

  it('BUILD-06 --help prints the usage', { timeout: 30_000 }, async () => {
    expect(await runBundle(['--help'])).toEqual({ code: 0, stdout: USAGE, stderr: '' });
  });

  it(
    'BUILD-07 report on a new store: the empty-store line, no ExperimentalWarning',
    {
      timeout: 30_000,
    },
    async () => {
      expect(await runBundle(['report', '--db', join(runDir, 'x.db')])).toEqual({
        code: 0,
        stdout: EMPTY_STORE,
        stderr: '',
      });
    },
  );

  it(
    'BUILD-08 grade with no Sessions saves 0 and calls no model',
    { timeout: 30_000 },
    async () => {
      expect(existsSync(join(runDir, '.claude'))).toBe(false);
      expect(await runBundle(['grade', '--model', 'haiku', '--db', join(runDir, 'x.db')])).toEqual({
        code: 0,
        stdout: NOTHING_GRADED,
        stderr: '',
      });
    },
  );

  it('BUILD-09 -v is an unknown command', { timeout: 30_000 }, async () => {
    const result = await runBundle(['-v']);
    expect(result).toEqual({
      code: 2,
      stdout: '',
      stderr: `skill-scope: unknown command\n${USAGE}${UPDATE_HINT}\n`,
    });
    expect(result.stderr).toContain('releases/latest');
    expect(result.stderr).not.toContain('ExperimentalWarning');
  });

  it(
    'BUILD-10 grade without --model and with no Sessions saves 0 and calls no model',
    { timeout: 30_000 },
    async () => {
      expect(existsSync(join(runDir, '.claude'))).toBe(false);
      // A fake claude first on PATH: it leaves a marker if anything runs it.
      const bin = await tempRoot();
      const marker = join(bin, 'claude-was-called');
      const fake = join(bin, 'claude');
      await writeFile(fake, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`);
      await chmod(fake, 0o755);

      expect(await runBundle(['grade', '--db', join(runDir, 'y.db')], bin)).toEqual({
        code: 0,
        stdout: NOTHING_GRADED,
        stderr: '',
      });
      expect(existsSync(marker)).toBe(false);
    },
  );
});
