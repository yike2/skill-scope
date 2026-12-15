import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import type { GradedSession, GradeOutput } from '@skill-scope/grader';
import type { Session } from '@skill-scope/session-reader';
import type * as StoreModule from '@skill-scope/store';
import type { SqliteStorage } from '@skill-scope/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { main } from './main.ts';
import type { CliIo } from './main.ts';

type Call = 'acquire' | 'release' | 'close' | 'save';

/** Faults for the next store `main` opens; each throws an Error with ERROR_MARKER and the code. */
interface Faults {
  acquire?: string;
  release?: string;
  close?: string;
  /** The `nth` call to `save` (1-based) throws. */
  save?: { nth: number; code: string };
}

// Shared with the mock factory, which is hoisted above the imports.
const control = vi.hoisted(() => ({
  /** One entry per recorded call on a store `main` opened, in call order. */
  calls: [] as { store: number; call: string }[],
  /** How many stores `main` opened. */
  opened: 0,
  next: {} as Faults,
}));

vi.mock('@skill-scope/store', async (importOriginal) => {
  const actual = await importOriginal<typeof StoreModule>();
  const fail = (code: string): Error => Object.assign(new Error('ERROR-MESSAGE-MARKER'), { code });
  return {
    ...actual,
    openSqliteStorage: (path: string): SqliteStorage => {
      const real = actual.openSqliteStorage(path);
      const store = control.opened;
      control.opened += 1;
      const faults = control.next;
      control.next = {};
      const record = (call: Call): void => {
        control.calls.push({ store, call });
      };
      let saves = 0;
      return {
        ...real,
        acquireGradingLock: () => {
          record('acquire');
          if (faults.acquire !== undefined) throw fail(faults.acquire);
          return real.acquireGradingLock();
        },
        releaseGradingLock: () => {
          record('release');
          real.releaseGradingLock();
          if (faults.release !== undefined) throw fail(faults.release);
        },
        close: () => {
          record('close');
          real.close();
          if (faults.close !== undefined) throw fail(faults.close);
        },
        save: async (output) => {
          if (faults.save === undefined) return real.save(output);
          record('save');
          saves += 1;
          if (saves === faults.save.nth) throw fail(faults.save.code);
          return real.save(output);
        },
      };
    },
  };
});

// Helper stores are real and never recorded or made to throw.
const { openSqliteStorage: openReal } =
  await vi.importActual<typeof StoreModule>('@skill-scope/store');

const HOUR = 3_600_000;
// Far in the past, so a run that dropped `now` would select nothing.
const NOW = new Date('2020-06-01T12:00:00Z');
const ERROR_MARKER = 'ERROR-MESSAGE-MARKER';

// Temp folders and helper stores; closed and removed after each test.
const roots: string[] = [];
const stores: SqliteStorage[] = [];
let root: string;
let dbPath: string;

beforeEach(async () => {
  control.calls = [];
  control.opened = 0;
  control.next = {};
  root = await tempRoot();
  dbPath = join(root, 'store', 'skill-scope.db');
  vi.stubEnv('HOME', await tempRoot());
});

afterEach(async () => {
  for (const store of stores.splice(0)) {
    try {
      store.close();
    } catch {
      // Already closed by the test.
    }
  }
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function tempRoot(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'cli-main-'));
  roots.push(path);
  return path;
}

/** A real helper store on `dbPath`, closed after the test. */
function open(): SqliteStorage {
  const store = openReal(dbPath);
  stores.push(store);
  return store;
}

/** Faults for the store `main` opens next. */
function failNext(faults: Faults): void {
  control.next = { ...faults };
}

/** The calls on the one store `main` opened, in order. */
function mainCalls(): string[] {
  expect(control.opened).toBe(1);
  return control.calls.filter(({ store }) => store === 0).map(({ call }) => call);
}

/** A new real store on `dbPath` can take the lock (then releases it and closes). */
function expectLockFree(): void {
  const store = openReal(dbPath);
  try {
    expect(store.acquireGradingLock()).toBe(true);
    store.releaseGradingLock();
  } finally {
    store.close();
  }
}

/** Writes `<root>/project-a/<sessionId>.jsonl`, last changed `ageMs` before NOW. */
async function log(sessionId: string, ageMs: number): Promise<string> {
  const dir = join(root, 'project-a');
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${sessionId}.jsonl`);
  await writeFile(path, '{"type":"user","text":"SESSION-CONTENT-MARKER"}\n');
  const mtime = new Date(NOW.getTime() - ageMs);
  await utimes(path, mtime, mtime);
  return path;
}

function session(sessionId: string): Session {
  return {
    agent: 'claude-code',
    sessionId,
    metadata: {},
    events: [],
    unlinkedSubagents: [],
    warnings: [],
  };
}

function graded(sessionId: string): GradedSession {
  return {
    status: 'graded',
    sessionId,
    grader: { model: 'haiku', promptVersion: '1' },
    usage: [],
    results: [
      {
        target: { kind: 'skill', name: 'tdd' },
        reason: 'The agent wrote the tests first.',
        invocation: 'used_as_needed',
        execution: 'followed',
        evidence: [[0]],
      },
    ],
  };
}

interface Fakes {
  steps: NonNullable<CliIo['steps']>;
  called: () => boolean;
}

/** Fake steps: `paths` are listed; ids in `unreadable` reject on read; others are graded. */
function fakes({
  paths = [],
  unreadable = [],
  listingCode,
  pickCode,
}: {
  paths?: string[];
  unreadable?: string[];
  listingCode?: string;
  pickCode?: string;
} = {}): Fakes {
  let called = false;
  return {
    called: () => called,
    steps: {
      now: NOW,
      // Rejects with `pickCode`, or `pickModel called`: no test reaches the real claude CLI.
      pickModel: async () => {
        called = true;
        throw Object.assign(
          new Error(ERROR_MARKER),
          pickCode === undefined ? {} : { code: pickCode },
        );
      },
      listSessions: async () => {
        called = true;
        if (listingCode !== undefined) {
          throw Object.assign(new Error(ERROR_MARKER), { code: listingCode });
        }
        return {
          sessions: paths.map((path) => ({ sessionId: basename(path, '.jsonl'), path })),
          warnings: [],
        };
      },
      readSession: async (path) => {
        called = true;
        const sessionId = basename(path, '.jsonl');
        if (unreadable.includes(sessionId)) throw new Error(ERROR_MARKER);
        return session(sessionId);
      },
      gradeSession: async (s): Promise<GradeOutput> => {
        called = true;
        return graded(s.sessionId);
      },
    },
  };
}

/** Starts `main` on `dbPath` with the fake steps; `code` is the promise `main` returned. */
function run(
  fake: Fakes,
  args: string[] = ['grade', '--model', 'haiku', '--db', dbPath],
  stderrIsTTY?: boolean,
): { code: Promise<number>; stdout: () => string; stderr: () => string } {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
    steps: fake.steps,
    ...(stderrIsTTY === undefined ? {} : { stderrIsTTY }),
  };
  return {
    code: main(args, io),
    stdout: () => out.join(''),
    stderr: () => err.join(''),
  };
}

describe('main: the grading lock is released and the store closed', () => {
  it('MAIN-01 success', async () => {
    const fake = fakes({ paths: [await log('a', 1 * HOUR)] });

    const result = run(fake);

    await expect(result.code).resolves.toBe(0);
    expect(mainCalls()).toEqual(['acquire', 'release', 'close']);
    expectLockFree();
  });

  it('MAIN-02 a failed Session', async () => {
    const fake = fakes({ paths: [await log('d', 1 * HOUR)], unreadable: ['d'] });

    const result = run(fake);

    await expect(result.code).resolves.toBe(1);
    expect(mainCalls()).toEqual(['acquire', 'release', 'close']);
    expectLockFree();
  });

  it('MAIN-03 a fatal error from runGrading', async () => {
    const result = run(fakes({ listingCode: 'ENOENT' }));

    await expect(result.code).resolves.toBe(1);
    expect(result.stderr()).toBe('skill-scope: grade failed (ENOENT)\n');
    expect(mainCalls()).toEqual(['acquire', 'release', 'close']);
    expectLockFree();
  });

  it('MAIN-04 saving fails mid-run; earlier Sessions stay saved', async () => {
    const fake = fakes({ paths: [await log('a', 1 * HOUR), await log('b', 2 * HOUR)] });
    failNext({ save: { nth: 2, code: 'ERR_SQLITE_ERROR' } });

    const result = run(fake);

    await expect(result.code).resolves.toBe(1);
    expect(result.stderr()).toBe('skill-scope: grade failed (ERR_SQLITE_ERROR)\n');
    expect(result.stdout()).toBe('');
    expect(result.stderr()).not.toContain(ERROR_MARKER);
    const lockCalls = mainCalls().filter((call) => call !== 'save');
    expect(lockCalls).toEqual(['acquire', 'release', 'close']);
    const store = open();
    expect(await store.isGraded('a')).toBe(true);
    expect(await store.isGraded('b')).toBe(false);
    expectLockFree();
  });

  it('MAIN-05 a refused lock (exit 3) closes the store without releasing', async () => {
    const holder = open();
    expect(holder.acquireGradingLock()).toBe(true);

    const result = run(fakes({ paths: [await log('a', 1 * HOUR)] }));

    await expect(result.code).resolves.toBe(3);
    expect(mainCalls()).toEqual(['acquire', 'close']);
    expect(open().acquireGradingLock()).toBe(false);
  });

  it('MAIN-06 acquireGradingLock throws', async () => {
    const fake = fakes({ paths: [await log('a', 1 * HOUR)] });
    failNext({ acquire: 'ERR_SQLITE_ERROR' });

    const result = run(fake);

    await expect(result.code).resolves.toBe(1);
    expect(result.stderr()).toBe('skill-scope: grade failed (ERR_SQLITE_ERROR)\n');
    expect(mainCalls()).toEqual(['acquire', 'close']);
    expect(fake.called()).toBe(false);
  });

  it('MAIN-07 releaseGradingLock throws after a successful run', async () => {
    const fake = fakes({ paths: [await log('a', 1 * HOUR)] });
    failNext({ release: 'ERR_SQLITE_ERROR' });

    const result = run(fake);

    await expect(result.code).resolves.toBe(1);
    expect(result.stdout()).toBe(
      'Saved 1 Session (1 graded, 0 skipped).\nEstimated cost: $0.00 of the $5.00 cap.\n',
    );
    expect(result.stderr()).toBe('skill-scope: grade failed (ERR_SQLITE_ERROR)\n');
    expect(mainCalls()).toEqual(['acquire', 'release', 'close']);
  });

  it('MAIN-08 close throws after a successful run', async () => {
    const fake = fakes({ paths: [await log('a', 1 * HOUR)] });
    failNext({ close: 'ERR_INVALID_STATE' });

    const result = run(fake);

    await expect(result.code).resolves.toBe(1);
    expect(result.stdout()).toBe(
      'Saved 1 Session (1 graded, 0 skipped).\nEstimated cost: $0.00 of the $5.00 cap.\n',
    );
    expect(result.stderr()).toBe('skill-scope: grade failed (ERR_INVALID_STATE)\n');
    expect(mainCalls().filter((call) => call === 'close')).toHaveLength(1);
  });
});

/** The version in `packages/cli/package.json`, read with fs (never hard-coded). */
function packageVersion(): string {
  const { version } = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  ) as { version: unknown };
  if (typeof version !== 'string') throw new Error('no version in packages/cli/package.json');
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  return version;
}

/** Calls `main` with no steps and returns its exit code and everything it printed. */
async function runArgs(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(args, {
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
  });
  return { code, stdout: out.join(''), stderr: err.join('') };
}

describe('main: --version', () => {
  it('MAIN-09 prints the version and a newline, nothing else, and exits 0', async () => {
    const version = packageVersion();

    const result = await runArgs(['--version']);

    expect(result).toEqual({ code: 0, stdout: `${version}\n`, stderr: '' });
  });

  it('MAIN-10 opens no store and writes nothing under HOME', async () => {
    const home = process.env.HOME;
    if (home === undefined) throw new Error('HOME is not set');
    const db = join(root, 'x.db');

    const plain = await runArgs(['--version']);
    const withDb = await runArgs(['--version', '--db', db]);

    expect(plain.code).toBe(0);
    expect(withDb.code).toBe(0);
    expect(control.opened).toBe(0);
    expect(existsSync(db)).toBe(false);
    expect(readdirSync(home)).toEqual([]);
  });
});

describe('main: the default model and the update hint', () => {
  it('MAIN-11 NO_DEFAULT_MODEL: the fixed line, exit 1, the lock released and the store closed', async () => {
    const fake = fakes({ paths: [await log('a', 1 * HOUR)], pickCode: 'NO_DEFAULT_MODEL' });

    const result = run(fake, ['grade', '--db', dbPath]);

    await expect(result.code).resolves.toBe(1);
    expect(result.stderr()).toBe(
      'skill-scope: neither haiku nor sonnet is available to your Claude Code; choose a model with --model\n',
    );
    expect(result.stdout()).toBe('');
    expect(mainCalls()).toEqual(['acquire', 'release', 'close']);
    expectLockFree();
  });

  it('MAIN-12 main itself never writes the update hint', async () => {
    const usage = await runArgs(['bogus']);
    const fatal = run(fakes({ listingCode: 'ENOENT' }));
    await expect(fatal.code).resolves.toBe(1);
    const holder = open();
    expect(holder.acquireGradingLock()).toBe(true);
    const locked = run(fakes());
    await expect(locked.code).resolves.toBe(3);
    holder.releaseGradingLock();

    expect(usage.code).toBe(2);
    for (const stderr of [usage.stderr, fatal.stderr(), locked.stderr()]) {
      expect(stderr).not.toContain('releases/latest');
      expect(stderr).not.toContain('if this keeps failing');
    }
  });
});

describe('main: progress lines', () => {
  it('MAIN-13 stderrIsTTY reaches grade through main', async () => {
    const fake = fakes({ paths: [await log('a', 1 * HOUR)] });

    const result = run(fake, undefined, true);

    await expect(result.code).resolves.toBe(0);
    expect(result.stderr()).toBe('[----------] 0 of 1\n[##########] 1 of 1\n');
  });

  it('MAIN-14 a refused default model leaves only the first progress line before the fixed line', async () => {
    const fake = fakes({ paths: [await log('a', 1 * HOUR)], pickCode: 'NO_DEFAULT_MODEL' });

    const result = run(fake, ['grade', '--db', dbPath], true);

    await expect(result.code).resolves.toBe(1);
    expect(result.stderr()).toBe(
      '[----------] 0 of 1\n' +
        'skill-scope: neither haiku nor sonnet is available to your Claude Code; choose a model with --model\n',
    );
    expectLockFree();
  });
});
