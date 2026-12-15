import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { grade, MODEL_NOT_AVAILABLE, pickDefaultModel } from '@skill-scope/grader';
import type {
  GradedSession,
  GradeOptions,
  GradeOutput,
  ModelCall,
  SkillResult,
  SkippedSession,
} from '@skill-scope/grader';
import type { Session, Warning } from '@skill-scope/session-reader';
import { openSqliteStorage } from '@skill-scope/store';
import type { SqliteStorage } from '@skill-scope/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { progressLine } from './grade.ts';
import { main } from './main.ts';
import type { CliIo } from './main.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// Far in the past, so a run that dropped `now` would select nothing.
const NOW = new Date('2020-06-01T12:00:00Z');

// Text that must never be printed.
const LOG_MARKER = 'SESSION-CONTENT-MARKER';
const MODEL_MARKER = 'MODEL-OUTPUT-MARKER';
const ERROR_MARKER = 'ERROR-MESSAGE-MARKER';
const MARKERS = [LOG_MARKER, MODEL_MARKER, ERROR_MARKER];

// Escape sequences that must not reach the terminal: erase screen, and an OSC 52 clipboard write
// ended by BEL.
const CSI = '\x1b[2J';
const OSC = '\x1b]52;c;aGk=\x07';
// Any control character other than \n and \t.
const CONTROL = /[^\P{Cc}\t\n]/u;

// The cost line of a run that spent nothing, under the default $5 cap.
const COST0 = 'Estimated cost: $0.00 of the $5.00 cap.\n';
// The sentence after the cost line of a run that stopped at the cap.
const STOPPED =
  ' The run stopped at the cap; the Session in progress finished, so the cost can go over the cap by one Session.';

// Temp folders and extra stores the tests create; closed and removed after each test.
const roots: string[] = [];
const stores: SqliteStorage[] = [];
// The temp folder for Session logs and the store.
let root: string;
// `<root>/store/skill-scope.db`: the folder does not exist until the store is opened.
let dbPath: string;

beforeEach(async () => {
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
  const path = await mkdtemp(join(tmpdir(), 'cli-grade-'));
  roots.push(path);
  return path;
}

/** Opens an extra store on `path`, closed after the test. */
function open(path: string): SqliteStorage {
  const store = openSqliteStorage(path);
  stores.push(store);
  return store;
}

/** Writes `<root>/project-a/<sessionId>.jsonl`, last changed `ageMs` before NOW. */
async function log(sessionId: string, ageMs: number): Promise<string> {
  const dir = join(root, 'project-a');
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${sessionId}.jsonl`);
  await writeFile(path, `{"type":"user","text":"${LOG_MARKER}"}\n`);
  const mtime = new Date(NOW.getTime() - ageMs);
  await utimes(path, mtime, mtime);
  return path;
}

/** A listed path with no file behind it. */
function missingPath(): string {
  return join(root, 'project-a', 'gone.jsonl');
}

/** A read Session carrying log text in an event and in a warning, as real ones can. */
function session(sessionId: string): Session {
  return {
    agent: 'claude-code',
    sessionId,
    metadata: {},
    events: [
      {
        type: 'user',
        timestamp: '2020-06-01T10:00:00Z',
        text: `${LOG_MARKER} prompt`,
        meta: false,
      },
    ],
    unlinkedSubagents: [],
    warnings: [{ line: 1, reason: `unknown record type ${LOG_MARKER}` }],
  };
}

function skillResult(): SkillResult {
  return {
    target: { kind: 'skill', name: 'tdd' },
    reason: `The agent wrote the tests first. ${MODEL_MARKER}`,
    invocation: 'used_as_needed',
    execution: 'followed',
    evidence: [[0]],
  };
}

function failedSkillResult(): SkillResult {
  return {
    target: { kind: 'skill', name: 'grilling' },
    reason: `The Grader could not judge this Skill. ${MODEL_MARKER}`,
    invocation: 'cannot_judge',
    execution: 'cannot_judge',
    evidence: [],
    cannotJudgeCause: 'grader_failed',
    failure: `invalid output ${MODEL_MARKER}`,
  };
}

function graded(sessionId: string, results = [skillResult()]): GradedSession {
  return {
    status: 'graded',
    sessionId,
    grader: { model: 'haiku', promptVersion: '1' },
    usage: [],
    results,
  };
}

function skipped(sessionId: string): SkippedSession {
  return {
    status: 'skipped',
    sessionId,
    reason: 'session_too_long',
    chars: 500_000,
    limit: 400_000,
  };
}

type Behaviour = 'graded' | 'skipped' | 'grader_failed' | 'read_rejects' | 'grade_rejects';

interface FakeOptions {
  paths?: string[];
  warnings?: Warning[];
  /** When set, `listSessions` rejects with `reject`. */
  listing?: { reject: unknown };
  /** Per Session id; default `graded`. */
  behaviour?: Record<string, Behaviour>;
  /** The `estimatedCostUsd` of a graded output, per Session id; no key: no field. */
  cost?: Record<string, number>;
  /** How many times the fake Grader calls `options.onNoCost` for a Session id. */
  noCost?: Record<string, number>;
  /** What `pickModel` answers (an Error rejects). Default: it rejects `pickModel called`. */
  pick?: string | Error;
}

interface Fakes {
  steps: NonNullable<CliIo['steps']>;
  listCalls: number;
  readPaths: string[];
  gradeCalls: [string, GradeOptions][];
  pickCalls: number;
}

function fakes({
  paths = [],
  warnings = [],
  listing,
  behaviour = {},
  cost = {},
  noCost = {},
  pick = new Error('pickModel called'),
}: FakeOptions = {}): Fakes {
  const fake: Fakes = {
    listCalls: 0,
    readPaths: [],
    gradeCalls: [],
    pickCalls: 0,
    steps: {
      now: NOW,
      pickModel: async () => {
        fake.pickCalls += 1;
        if (typeof pick !== 'string') throw pick;
        return pick;
      },
      listSessions: async () => {
        fake.listCalls += 1;
        if (listing) throw listing.reject;
        return {
          sessions: paths.map((path) => ({ sessionId: basename(path, '.jsonl'), path })),
          warnings,
        };
      },
      readSession: async (path) => {
        fake.readPaths.push(path);
        const sessionId = basename(path, '.jsonl');
        if (behaviour[sessionId] === 'read_rejects') throw new Error(ERROR_MARKER);
        return session(sessionId);
      },
      gradeSession: async (s, options): Promise<GradeOutput> => {
        fake.gradeCalls.push([s.sessionId, options]);
        for (let i = 0; i < (noCost[s.sessionId] ?? 0); i++) options.onNoCost?.();
        const usd = cost[s.sessionId];
        const withCost = (output: GradedSession): GradedSession =>
          usd === undefined ? output : { ...output, estimatedCostUsd: usd };
        switch (behaviour[s.sessionId] ?? 'graded') {
          case 'skipped':
            return skipped(s.sessionId);
          case 'grader_failed':
            return withCost(graded(s.sessionId, [failedSkillResult()]));
          case 'grade_rejects':
            throw new Error(ERROR_MARKER);
          default:
            return withCost(graded(s.sessionId));
        }
      },
    },
  };
  return fake;
}

/** Calls `main` with the fake steps and returns its exit code and everything it printed. */
async function run(
  args: string[],
  fake: Fakes,
  stderrIsTTY?: boolean,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
    steps: fake.steps,
    ...(stderrIsTTY === undefined ? {} : { stderrIsTTY }),
  };
  const code = await main(args, io);
  return { code, stdout: out.join(''), stderr: err.join('') };
}

/** `grade --model haiku --db <dbPath>` plus `extra`. */
function gradeArgs(...extra: string[]): string[] {
  return ['grade', '--model', 'haiku', ...extra, '--db', dbPath];
}

/** `grade --db <dbPath>` with no --model, plus `extra`. */
function defaultArgs(...extra: string[]): string[] {
  return ['grade', ...extra, '--db', dbPath];
}

function noStepCalled(fake: Fakes): void {
  expect(fake.listCalls).toBe(0);
  expect(fake.readPaths).toEqual([]);
  expect(fake.gradeCalls).toEqual([]);
}

describe('summary and exit code', () => {
  it('GRADE-01 graded and skipped Sessions, plural, no failures, no warnings', async () => {
    const a = await log('a', 1 * HOUR);
    const b = await log('b', 2 * HOUR);
    const c = await log('c', 3 * HOUR);
    const fake = fakes({ paths: [c, a, b], behaviour: { b: 'skipped' } });

    const result = await run(gradeArgs(), fake);

    expect(result).toEqual({
      code: 0,
      stdout: 'Saved 3 Sessions (2 graded, 1 skipped).\n' + COST0,
      stderr: '',
    });
    expect(fake.readPaths).toEqual([a, b, c]);
    const store = open(dbPath);
    for (const id of ['a', 'b', 'c']) expect(await store.isGraded(id)).toBe(true);
  });

  it('GRADE-02 one saved Session is singular', async () => {
    const a = await log('a', 1 * HOUR);

    const result = await run(gradeArgs(), fakes({ paths: [a], behaviour: { a: 'skipped' } }));

    expect(result.stdout).toBe('Saved 1 Session (0 graded, 1 skipped).\n' + COST0);
    expect(result.code).toBe(0);
  });

  it('GRADE-03 failed Sessions are listed newest first and the run exits 1', async () => {
    const paths = [
      await log('a', 1 * HOUR),
      await log('d', 2 * HOUR),
      await log('e', 3 * HOUR),
      await log('f', 4 * HOUR),
      await log('b', 5 * HOUR),
    ];
    const fake = fakes({
      paths,
      behaviour: { d: 'read_rejects', e: 'grade_rejects', f: 'grader_failed', b: 'skipped' },
    });

    const result = await run(gradeArgs(), fake);

    expect(result).toEqual({
      code: 1,
      stdout:
        'Saved 2 Sessions (1 graded, 1 skipped).\n' +
        'Failed 3 Sessions:\n' +
        '- d read_failed\n' +
        '- e grade_failed\n' +
        '- f grade_failed\n' +
        COST0,
      stderr: '',
    });
    expect(fake.gradeCalls.map(([id]) => id)).not.toContain('d');
    const store = open(dbPath);
    for (const id of ['d', 'e', 'f']) expect(await store.isGraded(id)).toBe(false);
    for (const id of ['a', 'b']) expect(await store.isGraded(id)).toBe(true);
  });

  it('GRADE-04 only failures, singular', async () => {
    const d = await log('d', 1 * HOUR);

    const result = await run(gradeArgs(), fakes({ paths: [d], behaviour: { d: 'read_rejects' } }));

    expect(result.stdout).toBe('Saved 0 Sessions.\nFailed 1 Session:\n- d read_failed\n' + COST0);
    expect(result.code).toBe(1);
  });

  it('GRADE-05 filtered-out logs are not read and a selected log is', async () => {
    const old = await log('old', 8 * DAY);
    const fresh = await log('fresh', 10 * MINUTE);
    const g = await log('g', 2 * HOUR);
    const h = await log('h', 3 * HOUR);
    const seed = open(dbPath);
    await seed.save(graded('g'));
    seed.close();
    const fake = fakes({ paths: [old, fresh, g, h] });

    const result = await run(gradeArgs(), fake);

    expect(fake.readPaths).toEqual([h]);
    expect(fake.gradeCalls.map(([id]) => id)).toEqual(['h']);
    expect(result).toEqual({
      code: 0,
      stdout: 'Saved 1 Session (1 graded, 0 skipped).\n' + COST0,
      stderr: '',
    });
  });

  it('GRADE-06 nothing listed', async () => {
    const result = await run(gradeArgs(), fakes());

    expect(result).toEqual({ code: 0, stdout: 'Saved 0 Sessions.\n' + COST0, stderr: '' });
  });
});

describe('options reach runGrading and the Grader', () => {
  it('GRADE-07 the model and the three limits', async () => {
    const m45 = await log('m45', 45 * MINUTE);
    const m90 = await log('m90', 90 * MINUTE);
    const h3 = await log('h3', 3 * HOUR);
    const h5 = await log('h5', 5 * HOUR);
    const d3 = await log('d3', 3 * DAY);
    const fake = fakes({ paths: [d3, h5, h3, m90, m45] });

    const result = await run(
      [
        'grade',
        '--model',
        'sonnet',
        '--days',
        '2',
        '--skip-changed-within',
        '60',
        '--limit',
        '2',
        '--db',
        dbPath,
      ],
      fake,
    );

    expect(fake.readPaths).toEqual([m90, h3]);
    expect(fake.gradeCalls).toEqual([
      ['m90', { model: 'sonnet', onNoCost: expect.any(Function) }],
      ['h3', { model: 'sonnet', onNoCost: expect.any(Function) }],
    ]);
    expect(result.stdout).toBe('Saved 2 Sessions (2 graded, 0 skipped).\n' + COST0);
    expect(result.code).toBe(0);
    expect(await open(dbPath).isGraded('h5')).toBe(false);
  });

  it('GRADE-08 the default days and skip-changed-within reach runGrading', async () => {
    const m10 = await log('m10', 10 * MINUTE);
    const m40 = await log('m40', 40 * MINUTE);
    const d6 = await log('d6', 6 * DAY);
    const d8 = await log('d8', 8 * DAY);
    const fake = fakes({ paths: [d8, d6, m40, m10] });

    await run(gradeArgs(), fake);

    expect(fake.readPaths).toEqual([m40, d6]);
    expect(fake.gradeCalls).toHaveLength(2);
    for (const [, options] of fake.gradeCalls) {
      expect(options).toEqual({ model: 'haiku', onNoCost: expect.any(Function) });
    }
  });

  it('GRADE-11 a Session saved in one run is not graded in a second run on the same --db', async () => {
    const a = await log('a', 1 * HOUR);
    const fake = fakes({ paths: [a] });

    const first = await run(gradeArgs(), fake);
    expect(first.stdout).toBe('Saved 1 Session (1 graded, 0 skipped).\n' + COST0);
    expect(first.code).toBe(0);
    const gradedBefore = fake.gradeCalls.length;

    const second = await run(gradeArgs(), fake);
    expect(second.stdout).toBe('Saved 0 Sessions.\n' + COST0);
    expect(second.code).toBe(0);
    expect(fake.gradeCalls).toHaveLength(gradedBefore);
  });
});

describe('warnings', () => {
  it('GRADE-12 listing and selection warnings, in the order returned, on stderr only', async () => {
    const a = await log('a', 1 * HOUR);
    const fake = fakes({
      paths: [a, missingPath()],
      warnings: [
        { reason: 'cannot read project folder: EACCES' },
        { line: 12, reason: 'cannot read line' },
      ],
    });

    const result = await run(gradeArgs(), fake);

    expect(result.stderr).toBe(
      'Warnings (3):\n' +
        '- cannot read project folder: EACCES\n' +
        '- cannot read line\n' +
        `- ${missingPath()}: cannot read last-modified time (ENOENT)\n`,
    );
    expect(result.stdout).toBe('Saved 1 Session (1 graded, 0 skipped).\n' + COST0);
    expect(result.code).toBe(0);
  });

  it('GRADE-13 one warning', async () => {
    const fake = fakes({ warnings: [{ reason: 'cannot read project folder: EACCES' }] });

    const result = await run(gradeArgs(), fake);

    expect(result).toEqual({
      code: 0,
      stdout: 'Saved 0 Sessions.\n' + COST0,
      stderr: 'Warnings (1):\n- cannot read project folder: EACCES\n',
    });
  });

  it('GRADE-14 failures and warnings go to their own streams', async () => {
    const d = await log('d', 1 * HOUR);
    const fake = fakes({ paths: [d, missingPath()], behaviour: { d: 'read_rejects' } });

    const result = await run(gradeArgs(), fake);

    expect(result).toEqual({
      code: 1,
      stdout: 'Saved 0 Sessions.\nFailed 1 Session:\n- d read_failed\n' + COST0,
      stderr: `Warnings (1):\n- ${missingPath()}: cannot read last-modified time (ENOENT)\n`,
    });
  });
});

describe('never printed', () => {
  it('GRADE-15 no Session content, model output or error message', async () => {
    const paths = [
      await log('a', 1 * HOUR),
      await log('b', 2 * HOUR),
      await log('d', 3 * HOUR),
      await log('e', 4 * HOUR),
      await log('f', 5 * HOUR),
    ];
    const fake = fakes({
      paths,
      behaviour: { b: 'skipped', d: 'read_rejects', e: 'grade_rejects', f: 'grader_failed' },
    });

    const result = await run(gradeArgs(), fake);

    expect(result.code).toBe(1);
    for (const marker of MARKERS) {
      expect(result.stdout).not.toContain(marker);
      expect(result.stderr).not.toContain(marker);
    }
  });
});

describe('fatal errors', () => {
  it('GRADE-16 a listing rejection with a string code prints only the code', async () => {
    const fake = fakes({
      listing: { reject: Object.assign(new Error(ERROR_MARKER), { code: 'ENOENT' }) },
    });

    const result = await run(gradeArgs(), fake);

    expect(result).toEqual({ code: 1, stdout: '', stderr: 'skill-scope: grade failed (ENOENT)\n' });
    expect(fake.readPaths).toEqual([]);
  });

  it.each([
    [
      'an Error with the code only in its cause',
      new Error(`cannot read projects folder ${ERROR_MARKER}`, { cause: { code: 'EACCES' } }),
      'EACCES',
    ],
    [
      'a non-string code and a cause code',
      Object.assign(new Error(ERROR_MARKER), { code: 13, cause: { code: 'EACCES' } }),
      'EACCES',
    ],
    [
      'its own code and a cause code',
      Object.assign(new Error(ERROR_MARKER), { code: 'ENOENT', cause: { code: 'EACCES' } }),
      'ENOENT',
    ],
    ['an Error with no code', new Error(ERROR_MARKER), 'unknown'],
    ['a non-string cause code', new Error(ERROR_MARKER, { cause: { code: 13 } }), 'unknown'],
    ['a cause that is not an object', new Error(ERROR_MARKER, { cause: 'EACCES' }), 'unknown'],
    ['a string, not an Error', ERROR_MARKER, 'unknown'],
    ['null', null, 'unknown'],
  ])('GRADE-17 the error code rule: %s', async (_name, reject, code) => {
    const result = await run(gradeArgs(), fakes({ listing: { reject } }));

    expect(result).toEqual({
      code: 1,
      stdout: '',
      stderr: `skill-scope: grade failed (${code})\n`,
    });
  });

  it('GRADE-18 a store that cannot be opened prints only the code', async () => {
    const dir = join(root, 'dir');
    await mkdir(dir);
    const fake = fakes();

    const result = await run(['grade', '--model', 'haiku', '--db', dir], fake);

    expect(result).toEqual({ code: 1, stdout: '', stderr: 'skill-scope: grade failed (EISDIR)\n' });
    noStepCalled(fake);
  });
});

describe('usage errors open nothing', () => {
  it.each([
    ['--days 0', (db: string) => ['grade', '--model', 'haiku', '--days', '0', '--db', db]],
    ['--bogus', (db: string) => ['grade', '--model', 'haiku', '--bogus', '--db', db]],
  ])(
    'GRADE-19 a usage error (%s) calls no step and creates no database file',
    async (_name, args) => {
      const fake = fakes();

      const result = await run(args(dbPath), fake);

      expect(result.code).toBe(2);
      noStepCalled(fake);
      expect(existsSync(dbPath)).toBe(false);
      expect(existsSync(join(root, 'store'))).toBe(false);
    },
  );
});

describe('grading lock', () => {
  it('GRADE-20 a held lock refuses the run with exit 3 and calls no step', async () => {
    const holder = open(dbPath);
    expect(holder.acquireGradingLock()).toBe(true);
    const a = await log('a', 1 * HOUR);
    const fake = fakes({ paths: [a] });

    const result = await run(gradeArgs(), fake);

    expect(result).toEqual({
      code: 3,
      stdout: '',
      stderr: 'skill-scope: another grading run is using this database\n',
    });
    noStepCalled(fake);
    const third = open(dbPath);
    expect(third.acquireGradingLock()).toBe(false);
    expect(await third.isGraded('a')).toBe(false);
  });

  it('GRADE-21 a stale lock is taken over', async () => {
    openSqliteStorage(dbPath).close();
    const exited = spawnSync(process.execPath, ['-e', '']).pid;
    expect(exited).toBeDefined();
    expect(exited).not.toBe(process.pid);
    const db = new DatabaseSync(dbPath);
    try {
      db.prepare('INSERT INTO grading_lock (id, pid) VALUES (1, ?)').run(exited ?? 0);
    } finally {
      db.close();
    }
    const a = await log('a', 1 * HOUR);
    const fake = fakes({ paths: [a] });

    const result = await run(gradeArgs(), fake);

    expect(result.code).toBe(0);
    expect(result.stdout).toBe('Saved 1 Session (1 graded, 0 skipped).\n' + COST0);
    expect(fake.readPaths).toEqual([a]);
  });
});

describe('control characters', () => {
  it('GRADE-22 a failed Session id holding escape sequences prints without control characters (stdout)', async () => {
    const id = `${CSI}${OSC}`;
    const path = await log(id, 1 * HOUR);
    const fake = fakes({ paths: [path], behaviour: { [id]: 'read_rejects' } });

    const result = await run(gradeArgs(), fake);

    // Fixture guard: the raw id reached the pipeline and was rejected by the read.
    expect(path).toContain('\x1b');
    expect(path).toContain('\x07');
    expect(fake.readPaths).toEqual([path]);
    expect(fake.gradeCalls).toEqual([]);

    expect(result).toEqual({
      code: 1,
      stdout: 'Saved 0 Sessions.\nFailed 1 Session:\n- [2J]52;c;aGk= read_failed\n' + COST0,
      stderr: '',
    });
    expect(result.stdout).not.toMatch(CONTROL);
  });

  it('GRADE-24 a failed Session id holding Unicode format characters prints without them', async () => {
    const id = 'a\u202Eb\u2066c';
    const path = await log(id, 1 * HOUR);
    const fake = fakes({ paths: [path], behaviour: { [id]: 'read_rejects' } });

    const result = await run(gradeArgs(), fake);

    // Fixture guard: the raw id reached the pipeline and was rejected by the read.
    expect(fake.readPaths).toEqual([path]);
    expect(result).toEqual({
      code: 1,
      stdout: 'Saved 0 Sessions.\nFailed 1 Session:\n- abc read_failed\n' + COST0,
      stderr: '',
    });
    expect(result.stdout).not.toMatch(/\p{Cf}/u);
  });

  it('GRADE-25 a failed Session id holding ZWJ and ZWNJ prints with them kept', async () => {
    const id = 'a\u200Db\u200Cc';
    const path = await log(id, 1 * HOUR);
    const fake = fakes({ paths: [path], behaviour: { [id]: 'read_rejects' } });

    const result = await run(gradeArgs(), fake);

    // Fixture guard: the raw id reached the pipeline and was rejected by the read.
    expect(fake.readPaths).toEqual([path]);
    expect(result).toEqual({
      code: 1,
      stdout: 'Saved 0 Sessions.\nFailed 1 Session:\n- a\u200Db\u200Cc read_failed\n' + COST0,
      stderr: '',
    });
  });

  it('GRADE-26 a failed Session id holding every bidi control prints without them', async () => {
    const bidi = '\u061C\u200E\u200F\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069';
    const id = `a${bidi}b`;
    const path = await log(id, 1 * HOUR);
    const fake = fakes({ paths: [path], behaviour: { [id]: 'read_rejects' } });

    const result = await run(gradeArgs(), fake);

    expect(fake.readPaths).toEqual([path]);
    expect(result).toEqual({
      code: 1,
      stdout: 'Saved 0 Sessions.\nFailed 1 Session:\n- ab read_failed\n' + COST0,
      stderr: '',
    });
  });

  it('GRADE-23 a selection warning path holding escape sequences prints without control characters (stderr)', async () => {
    const raw = join(root, 'project-a', `${CSI}${OSC}.jsonl`);

    // Fixture guard: the only control characters in the warning come from the listed name.
    expect(raw).toContain('\x1b');
    expect(raw).toContain('\x07');
    expect(root).not.toMatch(CONTROL);

    const result = await run(gradeArgs(), fakes({ paths: [raw] }));

    expect(result).toEqual({
      code: 0,
      stdout: 'Saved 0 Sessions.\n' + COST0,
      stderr: `Warnings (1):\n- ${join(root, 'project-a', '[2J]52;c;aGk=.jsonl')}: cannot read last-modified time (ENOENT)\n`,
    });
    expect(result.stderr).not.toMatch(CONTROL);
  });
});

describe('spending cap and estimated cost', () => {
  it('GRADE-24 --max-cost 3 stops the run at the cap and lists the Session not started', async () => {
    const a = await log('a', 1 * HOUR);
    const b = await log('b', 2 * HOUR);
    const c = await log('c', 3 * HOUR);
    const fake = fakes({ paths: [a, b, c], cost: { a: 2, b: 2, c: 2 } });

    const result = await run(gradeArgs('--max-cost', '3'), fake);

    expect(result).toEqual({
      code: 0,
      stdout:
        'Saved 2 Sessions (2 graded, 0 skipped).\n' +
        'Not started 1 Session, left for a later run:\n' +
        '- c\n' +
        'Estimated cost: $4.00 of the $3.00 cap.' +
        STOPPED +
        '\n',
      stderr: '',
    });
    expect(fake.readPaths).toEqual([a, b]);
    expect(await open(dbPath).isGraded('c')).toBe(false);
  });

  it('GRADE-33 a run over the cap with nothing left prints no Not started part and no stopped sentence', async () => {
    const a = await log('a', 1 * HOUR);
    const b = await log('b', 2 * HOUR);

    const result = await run(
      gradeArgs('--max-cost', '3'),
      fakes({ paths: [a, b], cost: { a: 2, b: 2 } }),
    );

    expect(result).toEqual({
      code: 0,
      stdout: 'Saved 2 Sessions (2 graded, 0 skipped).\nEstimated cost: $4.00 of the $3.00 cap.\n',
      stderr: '',
    });
  });

  it('GRADE-25 without --max-cost the default $5 cap stops the run', async () => {
    const paths = [
      await log('a', 1 * HOUR),
      await log('b', 2 * HOUR),
      await log('c', 3 * HOUR),
      await log('d', 4 * HOUR),
    ];
    const fake = fakes({ paths, cost: { a: 3, b: 3, c: 3, d: 3 } });

    const result = await run(gradeArgs(), fake);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Not started 2 Sessions, left for a later run:\n- c\n- d\n');
    expect(result.stdout).toContain('Estimated cost: $6.00 of the $5.00 cap.' + STOPPED + '\n');
  });

  it('GRADE-26 costs under the default cap print only the cost line', async () => {
    const a = await log('a', 1 * HOUR);
    const b = await log('b', 2 * HOUR);

    const result = await run(gradeArgs(), fakes({ paths: [a, b], cost: { a: 1, b: 1.5 } }));

    expect(result).toEqual({
      code: 0,
      stdout: 'Saved 2 Sessions (2 graded, 0 skipped).\nEstimated cost: $2.50 of the $5.00 cap.\n',
      stderr: '',
    });
  });

  it('GRADE-27 an output without estimatedCostUsd counts as 0', async () => {
    const a = await log('a', 1 * HOUR);
    const b = await log('b', 2 * HOUR);

    const result = await run(gradeArgs(), fakes({ paths: [a, b], cost: { a: 1.25 } }));

    expect(result.stdout).toContain('\nEstimated cost: $1.25 of the $5.00 cap.\n');
  });

  it('GRADE-28 two answers without a cost print the no-cost line after the cost line', async () => {
    const a = await log('a', 1 * HOUR);

    const result = await run(gradeArgs(), fakes({ paths: [a], noCost: { a: 2 } }));

    expect(
      result.stdout.endsWith(
        'Estimated cost: $0.00 of the $5.00 cap.\n2 model answers gave no cost; counted as $0.00.\n',
      ),
    ).toBe(true);
  });

  it('GRADE-29 one answer without a cost is singular', async () => {
    const a = await log('a', 1 * HOUR);

    const result = await run(gradeArgs(), fakes({ paths: [a], noCost: { a: 1 } }));

    expect(result.stdout).toBe(
      'Saved 1 Session (1 graded, 0 skipped).\n' +
        COST0 +
        '1 model answer gave no cost; counted as $0.00.\n',
    );
  });

  it('GRADE-30 a stopped run with a failed Session exits 1 and prints Failed before Not started', async () => {
    const a = await log('a', 1 * HOUR);
    const b = await log('b', 2 * HOUR);
    const c = await log('c', 3 * HOUR);
    const fake = fakes({
      paths: [a, b, c],
      behaviour: { a: 'read_rejects' },
      cost: { b: 3, c: 3 },
    });

    const result = await run(gradeArgs('--max-cost=3'), fake);

    expect(result).toEqual({
      code: 1,
      stdout:
        'Saved 1 Session (1 graded, 0 skipped).\n' +
        'Failed 1 Session:\n' +
        '- a read_failed\n' +
        'Not started 1 Session, left for a later run:\n' +
        '- c\n' +
        'Estimated cost: $3.00 of the $3.00 cap.' +
        STOPPED +
        '\n',
      stderr: '',
    });
  });

  it('GRADE-31 a not-started Session id holding escape sequences prints without control characters', async () => {
    const id = '\u001b[2J\u001b]52;c;aGk=\u0007';
    const a = await log('a', 1 * HOUR);
    const path = await log(id, 2 * HOUR);
    const fake = fakes({ paths: [a, path], cost: { a: 1 } });

    const result = await run(gradeArgs('--max-cost=1'), fake);

    // Fixture guard: the raw id reached the pipeline.
    expect(path).toContain('\u001b');
    expect(path).toContain('\u0007');
    expect(fake.readPaths).toEqual([a]);

    expect(result.stdout.split('\n')).toContain('- [2J]52;c;aGk=');
    expect(result.stdout).not.toMatch(CONTROL);
  });

  it('GRADE-32 onNoCost reaches the output through core and the real Grader', async () => {
    const paths = [await log('a', 1 * HOUR), await log('b', 2 * HOUR), await log('c', 3 * HOUR)];
    const fake = fakes({ paths });
    let calls = 0;
    // One Rule File call per Session, newest first: no cost for a's call, 2 for the others.
    const callModel: ModelCall = () => {
      calls += 1;
      const output = {
        reason: 'The file was kept.',
        instructions: [
          { quote: 'Run the tests.', reason: 'Kept.', adherence: 'followed', evidence: [[0]] },
        ],
      };
      return Promise.resolve(
        calls === 1 ? { output, usage: [] } : { output, usage: [], costUsd: 2 },
      );
    };
    const { readSession } = fake.steps;
    if (readSession === undefined) throw new Error('fakes() sets readSession');
    fake.steps.readSession = async (path) => ({
      ...(await readSession(path)),
      ruleFiles: [
        {
          path: '/repo/CLAUDE.md',
          content: 'Run the tests.',
          timestamp: NOW.toISOString(),
          eventIndex: 0,
        },
      ],
    });
    fake.steps.gradeSession = (s, options) => grade(s, { ...options, callModel });

    const result = await run(gradeArgs('--max-cost=2'), fake);

    expect(calls).toBe(2);
    expect(fake.readPaths).toEqual(paths.slice(0, 2));
    expect(result.stdout).toContain('Saved 2 Sessions (2 graded, 0 skipped).\n');
    expect(result.stdout).toContain('Not started 1 Session, left for a later run:\n- c\n');
    expect(result.stdout).toContain('Estimated cost: $2.00 of the $2.00 cap.' + STOPPED + '\n');
    expect(result.stdout.endsWith('\n1 model answer gave no cost; counted as $0.00.\n')).toBe(true);
    expect(await open(dbPath).isGraded('c')).toBe(false);
  });
});

describe('the default model', () => {
  const HAIKU_LINE = 'Grader model: haiku.\n';
  const SONNET_LINE = 'Grader model: sonnet (haiku is not available to your Claude Code).\n';
  const NO_DEFAULT =
    'skill-scope: neither haiku nor sonnet is available to your Claude Code; choose a model with --model\n';

  it('GRADE-34 without --model the picked haiku grades every Session and is printed before the cost', async () => {
    const paths = [await log('a', 1 * HOUR), await log('b', 2 * HOUR)];
    const fake = fakes({ paths, pick: 'haiku' });

    const result = await run(defaultArgs(), fake);

    expect(result).toEqual({
      code: 0,
      stdout: 'Saved 2 Sessions (2 graded, 0 skipped).\n' + HAIKU_LINE + COST0,
      stderr: '',
    });
    expect(fake.pickCalls).toBe(1);
    expect(fake.gradeCalls).toEqual([
      ['a', { model: 'haiku', onNoCost: expect.any(Function) }],
      ['b', { model: 'haiku', onNoCost: expect.any(Function) }],
    ]);
  });

  it('GRADE-35 a picked sonnet says haiku is not available', async () => {
    const fake = fakes({ paths: [await log('a', 1 * HOUR)], pick: 'sonnet' });

    const result = await run(defaultArgs(), fake);

    expect(result.stdout).toBe('Saved 1 Session (1 graded, 0 skipped).\n' + SONNET_LINE + COST0);
    expect(result.code).toBe(0);
    expect(fake.gradeCalls.map(([, options]) => options.model)).toEqual(['sonnet']);
  });

  it('GRADE-36 an explicit --model haiku is never picked over and prints no model line', async () => {
    const fake = fakes({ paths: [await log('a', 1 * HOUR)], pick: 'sonnet' });

    const result = await run(gradeArgs(), fake);

    expect(fake.pickCalls).toBe(0);
    expect(fake.gradeCalls.map(([, options]) => options.model)).toEqual(['haiku']);
    expect(result.stdout).not.toContain('Grader model');
    expect(result.code).toBe(0);
  });

  it('GRADE-37 neither haiku nor sonnet: the fixed line, exit 1, the lock free, nothing saved', async () => {
    const pick = Object.assign(new Error(ERROR_MARKER), { code: 'NO_DEFAULT_MODEL' });
    const fake = fakes({ paths: [await log('a', 1 * HOUR)], pick });

    const result = await run(defaultArgs(), fake);

    expect(result).toEqual({ code: 1, stdout: '', stderr: NO_DEFAULT });
    expect(fake.gradeCalls).toEqual([]);
    const store = open(dbPath);
    expect(store.acquireGradingLock()).toBe(true);
    store.releaseGradingLock();
    expect(await store.isGraded('a')).toBe(false);
  });

  it('GRADE-38 a failed check prints only its code and saves nothing', async () => {
    const pick = Object.assign(new Error(ERROR_MARKER), { code: 'MODEL_CHECK_FAILED' });
    const fake = fakes({ paths: [await log('a', 1 * HOUR)], pick });

    const result = await run(defaultArgs(), fake);

    expect(result).toEqual({
      code: 1,
      stdout: '',
      stderr: 'skill-scope: grade failed (MODEL_CHECK_FAILED)\n',
    });
    expect(await open(dbPath).isGraded('a')).toBe(false);
  });

  it('GRADE-39 without --model, a run that selects nothing makes no check and prints no model line', async () => {
    const old = await log('old', 8 * DAY);
    const fresh = await log('fresh', 10 * MINUTE);
    const done = await log('done', 2 * HOUR);
    const seed = open(dbPath);
    await seed.save(graded('done'));
    seed.close();
    const fake = fakes({ paths: [old, fresh, done], pick: 'haiku' });

    const result = await run(defaultArgs(), fake);

    expect(result).toEqual({ code: 0, stdout: 'Saved 0 Sessions.\n' + COST0, stderr: '' });
    expect(fake.pickCalls).toBe(0);
    expect(fake.readPaths).toEqual([]);
  });

  it('GRADE-40 through the real pick and Grader, a refused haiku stores sonnet as the Grader model', async () => {
    const fake = fakes({ paths: [await log('a', 1 * HOUR)] });
    const checks: string[] = [];
    const graded: string[] = [];
    const callModel: ModelCall = (request) => {
      if (request.prompt === 'ok') {
        checks.push(request.model);
        if (request.model === 'haiku') return Promise.reject(new Error(MODEL_NOT_AVAILABLE));
        return Promise.resolve({ output: { ok: true }, usage: [] });
      }
      graded.push(request.model);
      const output = {
        reason: 'The file was kept.',
        instructions: [
          { quote: 'Run the tests.', reason: 'Kept.', adherence: 'followed', evidence: [[0]] },
        ],
      };
      return Promise.resolve({ output, usage: [], costUsd: 0 });
    };
    const { readSession } = fake.steps;
    if (readSession === undefined) throw new Error('fakes() sets readSession');
    fake.steps.readSession = async (path) => ({
      ...(await readSession(path)),
      ruleFiles: [
        {
          path: '/repo/CLAUDE.md',
          content: 'Run the tests.',
          timestamp: NOW.toISOString(),
          eventIndex: 0,
        },
      ],
    });
    fake.steps.pickModel = () => pickDefaultModel(callModel);
    fake.steps.gradeSession = (s, options) => grade(s, { ...options, callModel });

    const result = await run(defaultArgs(), fake);

    expect(checks).toEqual(['haiku', 'sonnet']);
    expect(graded).toEqual(['sonnet']);
    expect(result.stdout).toBe('Saved 1 Session (1 graded, 0 skipped).\n' + SONNET_LINE + COST0);
    const [output] = await open(dbPath).listNotUploaded('https://example.invalid');
    expect(output?.status === 'graded' ? output.grader.model : undefined).toBe('sonnet');
  });
});

describe('progress lines', () => {
  const LINES_OF_2 = '[----------] 0 of 2\n[#####-----] 1 of 2\n[##########] 2 of 2\n';

  /** `grade --model haiku --db <root>/<name>.db`, a fresh store per name. */
  function argsOn(name: string, ...extra: string[]): string[] {
    return ['grade', '--model', 'haiku', ...extra, '--db', join(root, `${name}.db`)];
  }

  it.each([
    [0, 2, '[----------] 0 of 2'],
    [1, 2, '[#####-----] 1 of 2'],
    [2, 2, '[##########] 2 of 2'],
    [1, 3, '[###-------] 1 of 3'],
    [2, 3, '[######----] 2 of 3'],
    [0, 1, '[----------] 0 of 1'],
    [1, 1, '[##########] 1 of 1'],
    [19, 20, '[#########-] 19 of 20'],
    [20, 20, '[##########] 20 of 20'],
  ])('GRADE-41 progressLine({ done: %i, total: %i }) is %s', (done, total, line) => {
    expect(progressLine({ done, total })).toBe(line);
  });

  it('GRADE-42 the bar is always 10 characters, floor(done * 10 / total) # then -, full only at done = total', () => {
    for (let total = 1; total <= 25; total++) {
      for (let done = 0; done <= total; done++) {
        const line = progressLine({ done, total });
        const filled = Math.floor((done * 10) / total);
        const bar = '#'.repeat(filled) + '-'.repeat(10 - filled);
        expect(line, `${done} of ${total}`).toBe(`[${bar}] ${done} of ${total}`);
        expect(line.includes('[##########]'), `${done} of ${total}`).toBe(done === total);
      }
    }
  });

  it('GRADE-43 with stderr a terminal, a run of 2 prints three lines and the same stdout as without', async () => {
    const paths = [await log('a', 1 * HOUR), await log('b', 2 * HOUR)];

    const tty = await run(argsOn('tty'), fakes({ paths }), true);
    const piped = await run(argsOn('piped'), fakes({ paths }));

    expect(tty.stderr).toBe(LINES_OF_2);
    expect(tty.stdout).toBe(piped.stdout);
    expect(tty.stdout).toBe('Saved 2 Sessions (2 graded, 0 skipped).\n' + COST0);
    expect(tty.code).toBe(0);
  });

  it('GRADE-44 progress lines come before the warnings', async () => {
    const a = await log('a', 1 * HOUR);
    const fake = fakes({
      paths: [a],
      warnings: [{ reason: 'cannot read project folder: EACCES' }],
    });

    const result = await run(gradeArgs(), fake, true);

    expect(result.stderr).toBe(
      '[----------] 0 of 1\n[##########] 1 of 1\n' +
        'Warnings (1):\n- cannot read project folder: EACCES\n',
    );
  });

  it('GRADE-45 a cap that leaves 1 of 3 prints 0 of 3, 1 of 3, then 3 of 3', async () => {
    const paths = [await log('a', 1 * HOUR), await log('b', 2 * HOUR), await log('c', 3 * HOUR)];
    const fake = fakes({ paths, cost: { a: 2, b: 2, c: 2 } });

    const result = await run(gradeArgs('--max-cost', '3'), fake, true);

    expect(result.stderr).toBe('[----------] 0 of 3\n[###-------] 1 of 3\n[##########] 3 of 3\n');
    expect(fake.readPaths).toEqual([paths[0], paths[1]]);
  });

  it('GRADE-46 a Session that fails to read still advances the line', async () => {
    const paths = [await log('d', 1 * HOUR), await log('a', 2 * HOUR)];

    const result = await run(gradeArgs(), fakes({ paths, behaviour: { d: 'read_rejects' } }), true);

    expect(result.stderr).toBe(LINES_OF_2);
    expect(result.code).toBe(1);
  });

  it('GRADE-47 the lines print only when stderr is a terminal, not when it is not', async () => {
    const paths = [await log('a', 1 * HOUR), await log('b', 2 * HOUR)];

    const tty = await run(argsOn('tty'), fakes({ paths }), true);
    const notTty = await run(argsOn('not-tty'), fakes({ paths }), false);

    expect(tty.stderr).toBe(LINES_OF_2);
    expect(notTty.stderr).toBe('');
  });

  it('GRADE-48 nothing selected prints no progress line, also on a terminal', async () => {
    const old = await log('old', 8 * DAY);
    const fresh = await log('fresh', 10 * MINUTE);
    const g = await log('g', 2 * HOUR);
    const seed = open(dbPath);
    await seed.save(graded('g'));
    seed.close();
    const fake = fakes({ paths: [old, fresh, g] });

    const result = await run(gradeArgs(), fake, true);

    expect(fake.readPaths).toEqual([]);
    expect(result).toEqual({ code: 0, stdout: 'Saved 0 Sessions.\n' + COST0, stderr: '' });
  });

  it('GRADE-49 progress lines hold only the bar and two numbers', async () => {
    const paths = [
      await log('a', 1 * HOUR),
      await log('b', 2 * HOUR),
      await log('d', 3 * HOUR),
      await log('e', 4 * HOUR),
    ];
    const fake = fakes({
      paths,
      behaviour: { b: 'skipped', d: 'read_rejects', e: 'grade_rejects' },
    });

    const result = await run(gradeArgs(), fake, true);

    const lines = result.stderr.split('\n').filter((line) => line !== '');
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).toMatch(/^\[[#-]{10}\] \d+ of \d+$/);
      expect(line).not.toContain('\r');
      expect(line).not.toContain('\x1b');
      for (const part of [root, 'project-a', '.jsonl', ...MARKERS])
        expect(line).not.toContain(part);
    }
  });
});
