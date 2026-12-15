import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import type { GradedSession, GradeOptions, GradeOutput, SkippedSession } from '@skill-scope/grader';
import type { Session } from '@skill-scope/session-reader';
import type * as StoreModule from '@skill-scope/store';
import type { SqliteStorage } from '@skill-scope/store';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DaemonConfig } from './config.ts';
import {
  deferred,
  ERROR_MARKER,
  PLANTED,
  plainOutput,
  plantedOutput,
  refusePick,
  SESSION_MARKER,
  startFakeServer,
  storeAll,
  TOKEN,
  uploadedIds,
  waitUntil,
} from './daemon-test-helpers.ts';
import type { Deferred, FakeServer, RecordedUpload, UploadAnswer } from './daemon-test-helpers.ts';
import {
  checkGradingOptions,
  FAILED_MESSAGES,
  parseServerMessage,
  runGradeRequest,
} from './grading-request.ts';
import type { DaemonMessage } from './grading-request.ts';
import { main } from './main.ts';
import type { CliIo } from './main.ts';

// Store-close seam: every store the code under test opens records its close() calls.
// `releaseThrows`: the next releaseGradingLock throws once and leaves the lock row in place.
const seam = vi.hoisted(() => ({ opened: [] as { closes: number }[], releaseThrows: false }));

vi.mock('@skill-scope/store', async (importOriginal) => {
  const actual = await importOriginal<typeof StoreModule>();
  return {
    ...actual,
    openSqliteStorage: (path: string): SqliteStorage => {
      const store = actual.openSqliteStorage(path);
      const record = { closes: 0 };
      seam.opened.push(record);
      return {
        ...store,
        releaseGradingLock: () => {
          if (seam.releaseThrows) {
            seam.releaseThrows = false;
            throw Object.assign(new Error('ERROR-MESSAGE-MARKER'), { code: 'SQLITE_IOERR' });
          }
          store.releaseGradingLock();
        },
        close: () => {
          record.closes += 1;
          store.close();
        },
      };
    },
  };
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = new Date('2020-06-01T12:00:00Z');
const VALID = { model: 'sonnet', days: 7, skipChangedWithinMinutes: 30, limit: 20 };
const HTTP_FAILED = /^Upload failed \(HTTP \d+\)$/;

// The real store module, for stores the tests open themselves (not recorded by the seam).
let real: typeof StoreModule;
const roots: string[] = [];
const stores: SqliteStorage[] = [];
const servers: FakeServer[] = [];
let home: string;
let root: string;
let server: FakeServer;

beforeAll(async () => {
  real = await vi.importActual<typeof StoreModule>('@skill-scope/store');
});

beforeEach(async () => {
  home = await tempRoot();
  root = await tempRoot();
  vi.stubEnv('HOME', home);
  server = await fakeServer();
  seam.opened.length = 0;
  seam.releaseThrows = false;
});

afterEach(async () => {
  for (const store of stores.splice(0)) {
    try {
      store.close();
    } catch {
      // Already closed by the test.
    }
  }
  // Every case that reached a fake server sent only bodies that pass the server's shape check.
  const ended = servers.splice(0);
  await Promise.all(ended.map((s) => s.close()));
  for (const s of ended) expect(s.violations).toEqual([]);
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function tempRoot(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'cli-request-'));
  roots.push(path);
  return path;
}

async function fakeServer(): Promise<FakeServer> {
  const s = await startFakeServer();
  servers.push(s);
  return s;
}

function dbPath(): string {
  return join(home, '.skill-scope', 'skill-scope.db');
}

/** A store the test opens on the default path; closed after the test. */
function openReal(path = dbPath()): SqliteStorage {
  const store = real.openSqliteStorage(path);
  stores.push(store);
  return store;
}

function config(uploadModelText = false, url = server.url): DaemonConfig {
  return { server: url, token: TOKEN, uploadModelText };
}

/** Whether the grading lock of the default store is free; takes and releases it to check. */
function lockIsFree(): boolean {
  const store = openReal();
  const free = store.acquireGradingLock();
  if (free) store.releaseGradingLock();
  return free;
}

function expectStoresClosed(): void {
  for (const record of seam.opened) expect(record.closes).toBe(1);
}

/** Writes `<root>/project/<id>.jsonl`, last changed `ageMs` before NOW. */
async function log(sessionId: string, ageMs: number): Promise<string> {
  const dir = join(root, 'project');
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${sessionId}.jsonl`);
  await writeFile(path, `{"type":"user","text":"${SESSION_MARKER}"}\n`);
  const mtime = new Date(NOW.getTime() - ageMs);
  await utimes(path, mtime, mtime);
  return path;
}

function session(sessionId: string): Session {
  return {
    agent: 'claude-code',
    sessionId,
    metadata: {},
    events: [
      { type: 'user', timestamp: '2020-06-01T10:00:00Z', text: SESSION_MARKER, meta: false },
    ],
    unlinkedSubagents: [],
    warnings: [],
  };
}

function skipped(sessionId: string): SkippedSession {
  return {
    status: 'skipped',
    sessionId,
    reason: 'session_too_long',
    chars: 500_001,
    limit: 400_000,
  };
}

/** A graded output whose only result is a grader_failed Skill result, with a made-up cost. */
function graderFailed(sessionId: string, cost = 0.125): GradedSession {
  return {
    status: 'graded',
    sessionId,
    grader: { model: 'made-up-model', promptVersion: 'v-test' },
    usage: [],
    estimatedCostUsd: cost,
    results: [
      {
        target: { kind: 'skill', name: 'tdd' },
        reason: '',
        invocation: 'cannot_judge',
        execution: 'cannot_judge',
        evidence: [],
        cannotJudgeCause: 'grader_failed',
        failure: 'invalid output',
      },
    ],
  };
}

type Behaviour =
  'graded' | 'skipped' | 'grade_rejects' | 'read_rejects' | 'planted' | 'costly' | 'grader_failed';

interface Fakes {
  steps: NonNullable<CliIo['steps']>;
  listCalls: number;
  readPaths: string[];
  gradeCalls: [string, GradeOptions][];
  pickCalls: number;
}

function fakes(
  paths: string[],
  behaviour: Record<string, Behaviour> = {},
  options: {
    listing?: unknown;
    wait?: Deferred<void>;
    costs?: Record<string, number>;
    /** What pickModel answers (an Error rejects). Default: refusePick. */
    pick?: string | Error;
  } = {},
): Fakes {
  const fake: Fakes = {
    listCalls: 0,
    readPaths: [],
    gradeCalls: [],
    pickCalls: 0,
    steps: {
      now: NOW,
      pickModel: async () => {
        fake.pickCalls += 1;
        const { pick } = options;
        if (pick === undefined) return refusePick();
        if (typeof pick !== 'string') throw pick;
        return pick;
      },
      listSessions: async () => {
        fake.listCalls += 1;
        if (options.listing !== undefined) throw options.listing;
        return {
          sessions: paths.map((path) => ({ sessionId: basename(path, '.jsonl'), path })),
          warnings: [],
        };
      },
      readSession: async (path) => {
        fake.readPaths.push(path);
        const id = basename(path, '.jsonl');
        if (behaviour[id] === 'read_rejects') throw new Error(ERROR_MARKER);
        return session(id);
      },
      gradeSession: async (s, gradeOptions): Promise<GradeOutput> => {
        fake.gradeCalls.push([s.sessionId, gradeOptions]);
        if (options.wait !== undefined) await options.wait.promise;
        switch (behaviour[s.sessionId] ?? 'graded') {
          case 'skipped':
            return skipped(s.sessionId);
          case 'grade_rejects':
            throw new Error(ERROR_MARKER);
          case 'planted':
            return plantedOutput(s.sessionId, join(home, 'proj', 'CLAUDE.md'));
          case 'costly':
            return { ...plainOutput(s.sessionId), estimatedCostUsd: options.costs?.[s.sessionId] };
          case 'grader_failed':
            return graderFailed(s.sessionId, options.costs?.[s.sessionId]);
          default:
            return plainOutput(s.sessionId);
        }
      },
    },
  };
  return fake;
}

function noStepCalled(fake: Fakes): void {
  expect(fake.listCalls).toBe(0);
  expect(fake.readPaths).toEqual([]);
  expect(fake.gradeCalls).toEqual([]);
}

interface RequestResult {
  sent: DaemonMessage[];
  stdout: string;
  stderr: string;
}

/** Runs one request; every message sent is also put on the server's timeline. */
async function request(
  options: unknown,
  fake: Fakes,
  cfg: DaemonConfig = config(),
  requestId = 'r1',
): Promise<RequestResult> {
  const result: RequestResult = { sent: [], stdout: '', stderr: '' };
  await runGradeRequest(
    { requestId, options },
    cfg,
    (message) => {
      result.sent.push(message);
      server.timeline.push(message.type);
    },
    {
      stdout: (t) => (result.stdout += t),
      stderr: (t) => (result.stderr += t),
      steps: fake.steps,
    },
  );
  return result;
}

/** Every `failed` error is fixed and 1–200 characters, and no `done` follows a `failed`. */
function expectFixedFailures(sent: DaemonMessage[]): void {
  let failedSeen = false;
  for (const message of sent) {
    if (message.type === 'done') expect(failedSeen).toBe(false);
    if (message.type !== 'failed') continue;
    failedSeen = true;
    const fixed =
      (FAILED_MESSAGES as readonly string[]).includes(message.error) ||
      HTTP_FAILED.test(message.error);
    expect(fixed).toBe(true);
    expect(message.error.length).toBeGreaterThanOrEqual(1);
    expect(message.error.length).toBeLessThanOrEqual(200);
  }
}

function failed(error: string, requestId = 'r1'): DaemonMessage {
  return { type: 'failed', requestId, error } as DaemonMessage;
}

function progress(done: number, total: number, requestId = 'r1'): DaemonMessage {
  return { type: 'progress', requestId, done, total };
}

/** `progress(0, total)` … `progress(total, total)`. */
function progressRun(total: number): DaemonMessage[] {
  return Array.from({ length: total + 1 }, (_, done) => progress(done, total));
}

describe('parseServerMessage', () => {
  it('REQ-01 a grade message gives its requestId and options as given', () => {
    const options = { model: 'x', days: '7', extra: true };
    expect(parseServerMessage(JSON.stringify({ type: 'grade', requestId: 'r1', options }))).toEqual(
      { requestId: 'r1', options },
    );
    for (const requestId of ['a', 'b'.repeat(100)]) {
      expect(
        parseServerMessage(JSON.stringify({ type: 'grade', requestId, options: VALID })),
      ).toEqual({ requestId, options: VALID });
    }
    expect(parseServerMessage(JSON.stringify({ type: 'grade', requestId: 'r1' }))).toEqual({
      requestId: 'r1',
      options: undefined,
    });
  });

  it.each([
    ['not JSON', '{not json'],
    ['an array', '[]'],
    ['null', 'null'],
    ['a number', '42'],
    ['a string', '"grade"'],
    ['no type', JSON.stringify({ requestId: 'r1', options: VALID })],
    ['type started', JSON.stringify({ type: 'started', requestId: 'r1' })],
    ['type done', JSON.stringify({ type: 'done', requestId: 'r1' })],
    ['type ping', JSON.stringify({ type: 'ping' })],
    ['an unknown type', JSON.stringify({ type: 'run', requestId: 'r1', options: VALID })],
    ['no requestId', JSON.stringify({ type: 'grade', options: VALID })],
    ['a number requestId', JSON.stringify({ type: 'grade', requestId: 1, options: VALID })],
    ['an empty requestId', JSON.stringify({ type: 'grade', requestId: '', options: VALID })],
    [
      'a requestId of 101 characters',
      JSON.stringify({ type: 'grade', requestId: 'r'.repeat(101), options: VALID }),
    ],
  ])('REQ-02 %s is ignored', (_name, text) => {
    expect(parseServerMessage(text)).toBeUndefined();
  });
});

describe('checkGradingOptions', () => {
  it.each([
    VALID,
    { model: 'sonnet', days: 1, skipChangedWithinMinutes: 0, limit: 1 },
    {
      model: 'sonnet',
      days: Number.MAX_SAFE_INTEGER,
      skipChangedWithinMinutes: Number.MAX_SAFE_INTEGER,
      limit: Number.MAX_SAFE_INTEGER,
    },
    { ...VALID, model: 'a' },
    { ...VALID, model: 'claude-sonnet-5-5' },
    { ...VALID, model: 'x.y:z_w-1' },
    { ...VALID, model: 'm'.repeat(100) },
  ])('REQ-03 accepted as given: %j', (options) => {
    expect(checkGradingOptions(options)).toEqual(options);
  });

  const { model: _m, ...noModel } = VALID;
  const { days: _d, ...noDays } = VALID;
  const { skipChangedWithinMinutes: _s, ...noSkip } = VALID;
  const { limit: _l, ...noLimit } = VALID;
  void [_m, _d, _s, _l];
  const REFUSED: [string, unknown][] = [
    ['null', null],
    ['an array', []],
    ['a string', 'x'],
    ['undefined', undefined],
    ['no days', noDays],
    ['no skipChangedWithinMinutes', noSkip],
    ['no limit', noLimit],
    ['an extra key', { ...VALID, extra: 1 }],
    ['a maxCostUsd key', { ...VALID, maxCostUsd: 1000 }],
    ['two keys', { days: 7, limit: 20 }],
    ['the three limits and maxCostUsd', { ...noModel, maxCostUsd: 5 }],
    ['model null', { ...VALID, model: null }],
    ['days 0', { ...VALID, days: 0 }],
    ['days -1', { ...VALID, days: -1 }],
    ['days 1.5', { ...VALID, days: 1.5 }],
    ["days '7'", { ...VALID, days: '7' }],
    ['days NaN', { ...VALID, days: NaN }],
    ['days Infinity', { ...VALID, days: Infinity }],
    ['days MAX_SAFE_INTEGER + 1', { ...VALID, days: Number.MAX_SAFE_INTEGER + 1 }],
    ['skip -1', { ...VALID, skipChangedWithinMinutes: -1 }],
    ['skip 0.5', { ...VALID, skipChangedWithinMinutes: 0.5 }],
    ["skip '30'", { ...VALID, skipChangedWithinMinutes: '30' }],
    ['limit 0', { ...VALID, limit: 0 }],
    ["limit '20'", { ...VALID, limit: '20' }],
    ["model ''", { ...VALID, model: '' }],
    ["model ' sonnet'", { ...VALID, model: ' sonnet' }],
    ["model '-x'", { ...VALID, model: '-x' }],
    ["model '.x'", { ...VALID, model: '.x' }],
    ["model 'a b'", { ...VALID, model: 'a b' }],
    ["model 'a;b'", { ...VALID, model: 'a;b' }],
    ["model 'a/b'", { ...VALID, model: 'a/b' }],
    ["model 'ä'", { ...VALID, model: 'ä' }],
    ["model 'a\\n'", { ...VALID, model: 'a\n' }],
    ['model of 101 characters', { ...VALID, model: 'm'.repeat(101) }],
    ['model 1', { ...VALID, model: 1 }],
  ];

  it.each(REFUSED)('REQ-04 refused: %s', (_name, options) => {
    expect(checkGradingOptions(options)).toBeUndefined();
  });

  it('REQ-33 accepted: the three limits without a model, answered with no model key', () => {
    const answer = checkGradingOptions(noModel);

    expect(answer).toEqual({ days: 7, skipChangedWithinMinutes: 30, limit: 20 });
    expect(answer !== undefined && 'model' in answer).toBe(false);
  });
});

describe('FAILED_MESSAGES', () => {
  it('REQ-05 every entry is 1–200 characters with no path, home or token', () => {
    for (const message of [...FAILED_MESSAGES, 'Upload failed (HTTP 599)']) {
      expect(message.length).toBeGreaterThanOrEqual(1);
      expect(message.length).toBeLessThanOrEqual(200);
      expect(message).not.toMatch(/[/~]|ssr_/);
    }
  });
});

describe('runGradeRequest: a full run', () => {
  it('REQ-10 started, upload, done with the counts of this run', async () => {
    const paths = [
      await log('g1', 1 * HOUR),
      await log('long', 2 * HOUR),
      await log('bad', 3 * HOUR),
      await log('old', 8 * DAY),
      await log('fresh', 10 * MINUTE),
    ];
    const fake = fakes(paths, { long: 'skipped', bad: 'grade_rejects' });

    const result = await request(VALID, fake);

    expect(result.sent).toEqual([
      { type: 'started', requestId: 'r1' },
      ...progressRun(3),
      {
        type: 'done',
        requestId: 'r1',
        counts: { graded: 1, skipped: 1, failed: 1, estimatedCostUsd: 0 },
      },
    ]);
    expect(server.timeline).toEqual([
      'started',
      'progress',
      'progress',
      'progress',
      'progress',
      'upload',
      'done',
    ]);
    expect(uploadedIds(server).flat().sort()).toEqual(['g1', 'long']);
    expect(result.stdout).toBe(
      'Grading request r1: done (1 graded, 1 skipped, 1 failed, 2 uploaded).\n',
    );
    expect(result.stderr).toBe('');
    expect(fake.readPaths.map((p) => basename(p, '.jsonl')).sort()).toEqual(['bad', 'g1', 'long']);
    expect(server.violations).toEqual([]);
    expectStoresClosed();
  });

  it('REQ-11 each option reaches runGrading', async () => {
    const m30 = await log('m30', 30 * MINUTE);
    const m60 = await log('m60', 60 * MINUTE);
    const h5 = await log('h5', 5 * HOUR);
    const d2 = await log('d2', 2 * DAY);
    const d4 = await log('d4', 4 * DAY);
    const fake = fakes([d4, d2, h5, m60, m30]);

    const result = await request(
      { model: 'claude-x', days: 3, skipChangedWithinMinutes: 45, limit: 2 },
      fake,
    );

    expect(fake.readPaths).toEqual([m60, h5]);
    expect(fake.gradeCalls).toEqual([
      ['m60', { model: 'claude-x', onNoCost: expect.any(Function) }],
      ['h5', { model: 'claude-x', onNoCost: expect.any(Function) }],
    ]);
    expect(result.sent.at(-1)).toEqual({
      type: 'done',
      requestId: 'r1',
      counts: { graded: 2, skipped: 0, failed: 0, estimatedCostUsd: 0 },
    });
    expectStoresClosed();
  });

  it('REQ-12 outputs of earlier CLI runs on the default store are uploaded; marked ones are not', async () => {
    const cliFake = fakes([await log('cli-1', 2 * HOUR)]);
    const io = { stdout: () => {}, stderr: () => {}, steps: cliFake.steps };
    expect(await main(['grade', '--model', 'haiku'], io)).toBe(0);
    const seed = openReal();
    await seed.save(plainOutput('cli-0'));
    await seed.markUploaded(server.url, ['cli-0']);
    seed.close();
    seam.opened.length = 0;
    const fake = fakes([await log('new-1', 1 * HOUR)]);

    await request(VALID, fake);

    expect(uploadedIds(server).flat().sort()).toEqual(['cli-1', 'new-1']);
    expectStoresClosed();
  });

  it('REQ-13 outputs graded into another --db are never uploaded', async () => {
    const other = join(root, 'other', 'skill-scope.db');
    const cliFake = fakes([await log('cli-other', 2 * HOUR)]);
    const io = { stdout: () => {}, stderr: () => {}, steps: cliFake.steps };
    expect(await main(['grade', '--model', 'haiku', '--db', other], io)).toBe(0);
    seam.opened.length = 0;
    const fake = fakes([await log('new-1', 1 * HOUR)]);

    await request(VALID, fake);

    expect(uploadedIds(server)).toEqual([['new-1']]);
    expectStoresClosed();
  });

  it('REQ-25 done carries the estimated cost of this run, not that of the uploaded outputs', async () => {
    const seed = openReal();
    await seed.save({ ...plainOutput('prev'), estimatedCostUsd: 0.125 });
    seed.close();
    const paths = [
      await log('c1', 1 * HOUR),
      await log('c2', 2 * HOUR),
      await log('prev', 3 * HOUR),
      await log('long', 4 * HOUR),
      await log('bad', 5 * HOUR),
      await log('unread', 6 * HOUR),
      await log('old', 8 * DAY),
      await log('fresh', 10 * MINUTE),
    ];
    const fake = fakes(
      paths,
      { c1: 'costly', c2: 'costly', long: 'skipped', bad: 'grade_rejects', unread: 'read_rejects' },
      { costs: { c1: 0.25, c2: 0.5 } },
    );

    const result = await request(VALID, fake);

    expect(result.sent).toEqual([
      { type: 'started', requestId: 'r1' },
      ...progressRun(5),
      {
        type: 'done',
        requestId: 'r1',
        counts: { graded: 2, skipped: 1, failed: 2, estimatedCostUsd: 0.75 },
      },
    ]);
    expect(fake.gradeCalls.map(([id]) => id)).not.toContain('prev');
    expect(uploadedIds(server).flat().sort()).toEqual(['c1', 'c2', 'long', 'prev']);
    const uploaded = new Map<string, Record<string, unknown>>();
    for (const upload of server.uploads) {
      for (const output of (upload.body as { outputs: Record<string, unknown>[] }).outputs) {
        uploaded.set(String(output.sessionId), output);
      }
    }
    expect(uploaded.get('c1')?.estimatedCostUsd).toBe(0.25);
    expect(uploaded.get('c2')?.estimatedCostUsd).toBe(0.5);
    expect(uploaded.get('prev')?.estimatedCostUsd).toBe(0.125);
    expect(Object.keys(uploaded.get('long') ?? {})).not.toContain('estimatedCostUsd');
    expect(server.violations).toEqual([]);
    expect(result.stdout).toBe(
      'Grading request r1: done (2 graded, 1 skipped, 2 failed, 4 uploaded).\n',
    );
    expectStoresClosed();
  });

  it('REQ-26 a Session whose results are all grader_failed adds its cost but is never uploaded', async () => {
    const fake = fakes(
      [await log('c1', 1 * HOUR), await log('gf', 2 * HOUR)],
      { c1: 'costly', gf: 'grader_failed' },
      { costs: { c1: 0.25 } },
    );

    const result = await request(VALID, fake);

    expect(result.sent.at(-1)).toEqual({
      type: 'done',
      requestId: 'r1',
      counts: { graded: 1, skipped: 0, failed: 1, estimatedCostUsd: 0.375 },
    });
    expect(uploadedIds(server).flat()).toEqual(['c1']);
    expect(await openReal().isGraded('gf')).toBe(false);
    expect(result.stderr).not.toContain('could not upload');
    expect(JSON.stringify(result.sent)).not.toContain('gf');
    expectStoresClosed();
  });
});

describe('runGradeRequest: the default spending cap', () => {
  /** The ids of the given paths, in order. */
  function ids(paths: string[]): string[] {
    return paths.map((p) => basename(p, '.jsonl'));
  }

  /** c1..c4, newest first, costs 3, 2.5, 1, 1 (as in REQ-27). */
  async function fourCostly(): Promise<{ paths: string[]; fake: Fakes }> {
    const paths = [
      await log('c1', 1 * HOUR),
      await log('c2', 2 * HOUR),
      await log('c3', 3 * HOUR),
      await log('c4', 4 * HOUR),
    ];
    const fake = fakes(
      paths,
      { c1: 'costly', c2: 'costly', c3: 'costly', c4: 'costly' },
      { costs: { c1: 3, c2: 2.5, c3: 1, c4: 1 } },
    );
    return { paths, fake };
  }

  it('REQ-27 the $5 cap leaves the rest unread, not failed, and says so on stdout', async () => {
    const seed = openReal();
    await seed.save({ ...plainOutput('prev'), estimatedCostUsd: 4 });
    await seed.markUploaded(server.url, ['prev']);
    seed.close();
    const paths = [
      await log('c1', 1 * HOUR),
      await log('c2', 2 * HOUR),
      await log('prev', 2.5 * HOUR),
      await log('c3', 3 * HOUR),
      await log('c4', 4 * HOUR),
      await log('old', 8 * DAY),
      await log('fresh', 10 * MINUTE),
    ];
    const fake = fakes(
      paths,
      { c1: 'costly', c2: 'costly', c3: 'costly', c4: 'costly' },
      { costs: { c1: 3, c2: 2.5, c3: 1, c4: 1 } },
    );

    const result = await request(VALID, fake);

    expect(fake.readPaths).toEqual([paths[0], paths[1]]);
    expect(fake.gradeCalls.map(([id]) => id)).toEqual(['c1', 'c2']);
    expect(result.sent).toEqual([
      { type: 'started', requestId: 'r1' },
      progress(0, 4),
      progress(1, 4),
      progress(4, 4),
      {
        type: 'done',
        requestId: 'r1',
        counts: { graded: 2, skipped: 0, failed: 0, estimatedCostUsd: 5.5 },
      },
    ]);
    expect(uploadedIds(server).flat().sort()).toEqual(['c1', 'c2']);
    const store = openReal();
    expect(await store.isGraded('c3')).toBe(false);
    expect(await store.isGraded('c4')).toBe(false);
    expect(JSON.stringify(result.sent)).not.toMatch(/c3|c4/);
    expect(result.stdout).toBe(
      'Grading request r1: done (2 graded, 0 skipped, 0 failed, 2 uploaded); ' +
        '2 Sessions not started at the $5.00 cap, left for a later run.\n',
    );
    expect(result.stderr).toBe('');
    expectStoresClosed();
    expect(lockIsFree()).toBe(true);
  });

  it('REQ-28 an exact $5.00 reaches the cap; $4.99 does not; singular clause', async () => {
    const paths = [
      await log('a', 1 * HOUR),
      await log('b', 2 * HOUR),
      await log('c', 3 * HOUR),
      await log('d', 4 * HOUR),
      await log('e', 5 * HOUR),
    ];
    const fake = fakes(
      paths,
      { a: 'costly', b: 'costly', c: 'costly', d: 'costly' },
      { costs: { a: 2, b: 2.99, c: 0.01, d: 1 } },
    );

    const result = await request({ ...VALID, limit: 4 }, fake);

    expect(ids(fake.readPaths)).toEqual(['a', 'b', 'c']);
    expect(result.sent.at(-1)).toEqual({
      type: 'done',
      requestId: 'r1',
      counts: { graded: 3, skipped: 0, failed: 0, estimatedCostUsd: 5 },
    });
    expect(result.stdout).toBe(
      'Grading request r1: done (3 graded, 0 skipped, 0 failed, 3 uploaded); ' +
        '1 Session not started at the $5.00 cap, left for a later run.\n',
    );
    expect(result.stderr).toBe('');
    expectStoresClosed();
    expect(lockIsFree()).toBe(true);
  });

  it('REQ-29 Sessions left out by the cap are graded by a later request', async () => {
    const { paths, fake } = await fourCostly();

    const first = await request(VALID, fake);

    expect(ids(fake.readPaths)).toEqual(['c1', 'c2']);
    expect(first.stdout).toBe(
      'Grading request r1: done (2 graded, 0 skipped, 0 failed, 2 uploaded); ' +
        '2 Sessions not started at the $5.00 cap, left for a later run.\n',
    );
    const later = fakes(
      paths,
      { c1: 'costly', c2: 'costly', c3: 'costly', c4: 'costly' },
      { costs: { c3: 0.25, c4: 0.25 } },
    );

    const second = await request(VALID, later, config(), 'r2');

    expect(ids(later.readPaths)).toEqual(['c3', 'c4']);
    expect(later.gradeCalls.map(([id]) => id)).toEqual(['c3', 'c4']);
    expect(second.sent.at(-1)).toEqual({
      type: 'done',
      requestId: 'r2',
      counts: { graded: 2, skipped: 0, failed: 0, estimatedCostUsd: 0.5 },
    });
    expect(second.stdout).toBe(
      'Grading request r2: done (2 graded, 0 skipped, 0 failed, 2 uploaded).\n',
    );
    expect(uploadedIds(server).flat().sort()).toEqual(['c1', 'c2', 'c3', 'c4']);
    expectStoresClosed();
    expect(lockIsFree()).toBe(true);
  });

  it("REQ-30 a grader_failed Session's cost counts toward the cap while it counts as failed", async () => {
    const fake = fakes(
      [
        await log('c1', 1 * HOUR),
        await log('gf', 2 * HOUR),
        await log('c3', 3 * HOUR),
        await log('c4', 4 * HOUR),
      ],
      { c1: 'costly', gf: 'grader_failed' },
      { costs: { c1: 3, gf: 2.5 } },
    );

    const result = await request(VALID, fake);

    expect(ids(fake.readPaths)).toEqual(['c1', 'gf']);
    expect(result.sent.at(-1)).toEqual({
      type: 'done',
      requestId: 'r1',
      counts: { graded: 1, skipped: 0, failed: 1, estimatedCostUsd: 5.5 },
    });
    expect(uploadedIds(server).flat()).toEqual(['c1']);
    const store = openReal();
    for (const id of ['gf', 'c3', 'c4']) expect(await store.isGraded(id)).toBe(false);
    expect(result.stdout).toBe(
      'Grading request r1: done (1 graded, 0 skipped, 1 failed, 1 uploaded); ' +
        '2 Sessions not started at the $5.00 cap, left for a later run.\n',
    );
    expect(result.stderr).toBe('');
    expectStoresClosed();
    expect(lockIsFree()).toBe(true);
  });

  it('REQ-31 over the cap with no Session left is not a left-out run', async () => {
    const fake = fakes(
      [await log('a', 1 * HOUR), await log('b', 2 * HOUR)],
      { a: 'costly', b: 'costly' },
      { costs: { a: 3, b: 2.5 } },
    );

    const result = await request(VALID, fake);

    expect(ids(fake.readPaths)).toEqual(['a', 'b']);
    expect(result.sent.at(-1)).toEqual({
      type: 'done',
      requestId: 'r1',
      counts: { graded: 2, skipped: 0, failed: 0, estimatedCostUsd: 5.5 },
    });
    expect(result.stdout).toBe(
      'Grading request r1: done (2 graded, 0 skipped, 0 failed, 2 uploaded).\n',
    );
    expectStoresClosed();
    expect(lockIsFree()).toBe(true);
  });

  it('REQ-32 a run that hits the cap and then fails to upload prints only the failed line', async () => {
    server.onUpload = () => ({ status: 500 });
    const { fake } = await fourCostly();

    const result = await request(VALID, fake);

    expect(result.sent).toEqual([
      { type: 'started', requestId: 'r1' },
      progress(0, 4),
      progress(1, 4),
      progress(4, 4),
      failed('Upload failed (HTTP 500)'),
    ]);
    expect(result.stdout).toBe('Grading request r1: failed (Upload failed (HTTP 500)).\n');
    expect(ids(fake.readPaths)).toEqual(['c1', 'c2']);
    expect((await openReal().listNotUploaded(server.url)).map((o) => o.sessionId).sort()).toEqual([
      'c1',
      'c2',
    ]);
    expectFixedFailures(result.sent);
    expectStoresClosed();
    expect(lockIsFree()).toBe(true);
  });
});

const INVALID: [string, unknown][] = [
  ['days 0', { ...VALID, days: 0 }],
  ['skipChangedWithinMinutes -1', { ...VALID, skipChangedWithinMinutes: -1 }],
  ['limit 0', { ...VALID, limit: 0 }],
  ['days 1.5', { ...VALID, days: 1.5 }],
  ['days MAX_SAFE_INTEGER + 1', { ...VALID, days: Number.MAX_SAFE_INTEGER + 1 }],
  ['a string number', { ...VALID, limit: '20' }],
  ['an extra key', { ...VALID, extra: 1 }],
  ['a missing key', { model: 'sonnet', days: 7, limit: 20 }],
  ['a bad model', { ...VALID, model: '-x' }],
  ['options absent', undefined],
  ['options null', null],
  ["options 'x'", 'x'],
  ['options []', []],
];

describe('runGradeRequest: refused before grading', () => {
  it.each(INVALID)(
    'REQ-14 invalid options (%s) are refused before anything is opened',
    async (_name, options) => {
      const fake = fakes([await log('g1', 1 * HOUR)]);

      const result = await request(options, fake);

      expect(result.sent).toEqual([failed('Invalid grading options')]);
      noStepCalled(fake);
      expect(existsSync(dbPath())).toBe(false);
      expect(server.uploads).toEqual([]);
      expect(result.stdout).toBe('Grading request r1: failed (Invalid grading options).\n');
      expectFixedFailures(result.sent);
      expectStoresClosed();
    },
  );

  it('REQ-15 a lock held in this process refuses the request and stays held', async () => {
    const holder = openReal();
    expect(holder.acquireGradingLock()).toBe(true);
    const fake = fakes([await log('g1', 1 * HOUR)]);

    const result = await request(VALID, fake);

    expect(result.sent).toEqual([failed('Another grading run is using this database')]);
    noStepCalled(fake);
    expect(server.uploads).toEqual([]);
    expect(openReal().acquireGradingLock()).toBe(false);
    holder.releaseGradingLock();
    expect(lockIsFree()).toBe(true);
    expectFixedFailures(result.sent);
    expectStoresClosed();
  });

  it("REQ-16 a second request while one runs is refused and leaves the first one's lock", async () => {
    const wait = deferred();
    const first = fakes([await log('g1', 1 * HOUR)], {}, { wait });
    const firstSent: DaemonMessage[] = [];
    const running = runGradeRequest(
      { requestId: 'r1', options: VALID },
      config(),
      (m) => firstSent.push(m),
      {
        stdout: () => {},
        stderr: () => {},
        steps: first.steps,
      },
    );
    await waitUntil(() => first.gradeCalls.length === 1, running);
    expect(firstSent).toEqual([{ type: 'started', requestId: 'r1' }, progress(0, 1)]);
    const second = fakes([await log('g2', 1 * HOUR)]);

    const result = await request(VALID, second, config(), 'r2');

    expect(result.sent).toEqual([failed('Another grading run is using this database', 'r2')]);
    noStepCalled(second);
    expect(openReal().acquireGradingLock()).toBe(false);
    wait.resolve();
    await running;
    expect(firstSent.map((m) => m.type)).toEqual(['started', 'progress', 'progress', 'done']);
    expect(lockIsFree()).toBe(true);
    expectStoresClosed();
  });

  it('REQ-17 a store that cannot be opened is refused with the fixed message', async () => {
    mkdirSync(join(home, '.skill-scope'));
    writeFileSync(dbPath(), 'not a database');
    const fake = fakes([await log('g1', 1 * HOUR)]);

    const result = await request(VALID, fake);

    expect(result.sent).toEqual([failed('Could not open the local store')]);
    noStepCalled(fake);
    expectFixedFailures(result.sent);
    expectStoresClosed();
  });
});

describe('runGradeRequest: failures after started', () => {
  it('REQ-18 grading that fails sends Grading failed and frees the lock', async () => {
    const fake = fakes([], {}, { listing: new Error(ERROR_MARKER) });

    const result = await request(VALID, fake);

    expect(result.sent).toEqual([{ type: 'started', requestId: 'r1' }, failed('Grading failed')]);
    expect(server.uploads).toEqual([]);
    expect(lockIsFree()).toBe(true);
    for (const text of [JSON.stringify(result.sent), result.stdout, result.stderr]) {
      expect(text).not.toContain(ERROR_MARKER);
    }
    expectFixedFailures(result.sent);
    expectStoresClosed();
  });

  it.each([
    ['401', 'Upload failed: token refused'],
    ['500', 'Upload failed (HTTP 500)'],
    ['closed', 'Upload failed: server not reachable'],
  ])(
    'REQ-19 an upload answered %s sends failed, frees the lock, keeps outputs pending',
    async (kind, message) => {
      let url = server.url;
      if (kind === 'closed') {
        // close() frees the port; the OS is unlikely to hand a freed ephemeral port out again
        // this soon, so the call meets a refused connection.
        const closed = await startFakeServer();
        await closed.close();
        url = closed.url;
      } else {
        server.onUpload = () => ({ status: Number(kind) });
      }
      const fake = fakes([await log('g1', 1 * HOUR)]);

      const result = await request(VALID, fake, config(false, url));

      expect(result.sent).toEqual([
        { type: 'started', requestId: 'r1' },
        ...progressRun(1),
        failed(message),
      ]);
      expect(result.stdout).toBe(`Grading request r1: failed (${message}).\n`);
      expect(lockIsFree()).toBe(true);
      expect((await openReal().listNotUploaded(url)).map((o) => o.sessionId)).toEqual(['g1']);
      expectFixedFailures(result.sent);
      expectStoresClosed();
    },
  );

  it('REQ-20 never-uploadable outputs are warned about and the request still ends with done', async () => {
    const seed = openReal();
    await seed.save(plainOutput('big', 'x'.repeat(5 * 1_048_576 + 10)));
    await seed.save(plainOutput('bad'));
    await seed.save(plainOutput('ok'));
    seed.close();
    server.onUpload = (upload: RecordedUpload): UploadAnswer =>
      upload.ids.includes('bad') ? { status: 400 } : storeAll(upload);
    const fake = fakes([await log('g1', 1 * HOUR)]);

    const result = await request(VALID, fake);

    expect(result.sent.at(-1)).toEqual({
      type: 'done',
      requestId: 'r1',
      counts: { graded: 1, skipped: 0, failed: 0, estimatedCostUsd: 0 },
    });
    expect(result.stderr).toBe(
      'skill-scope: could not upload the output of Session big; it stays local\n' +
        'skill-scope: could not upload the output of Session bad; it stays local\n',
    );
    expect(result.stdout).toBe(
      'Grading request r1: done (1 graded, 0 skipped, 0 failed, 2 uploaded).\n',
    );
    expect(JSON.stringify(result.sent)).not.toMatch(/big|bad/);
    expectFixedFailures(result.sent);
    expectStoresClosed();
  });

  it('REQ-21 the warning is written also when the upload then fails', async () => {
    const seed = openReal();
    await seed.save(plainOutput('big', 'x'.repeat(5 * 1_048_576 + 10)));
    seed.close();
    server.onUpload = () => ({ status: 401 });
    const fake = fakes([await log('g1', 1 * HOUR)]);

    const result = await request(VALID, fake);

    expect(result.stderr).toContain(
      'skill-scope: could not upload the output of Session big; it stays local\n',
    );
    expect(result.sent).toEqual([
      { type: 'started', requestId: 'r1' },
      ...progressRun(1),
      failed('Upload failed: token refused'),
    ]);
    expectFixedFailures(result.sent);
    expectStoresClosed();
  });
});

describe('runGradeRequest: nothing leaves through messages or output', () => {
  it.each([false, true])(
    'REQ-22 no Session text, path or token in messages or output (consent %s)',
    async (consent) => {
      const paths = [
        await log('p1', 1 * HOUR),
        await log('p2', 2 * HOUR),
        await log('r', 3 * HOUR),
      ];
      const fake = fakes(paths, { p1: 'planted', p2: 'planted', r: 'read_rejects' });

      const result = await request(VALID, fake, config(consent));

      expect(result.sent.at(-1)?.type).toBe('done');
      const printed = [JSON.stringify(result.sent), result.stdout, result.stderr];
      for (const text of printed) {
        for (const marker of [SESSION_MARKER, PLANTED, ERROR_MARKER, home, TOKEN]) {
          expect(text).not.toContain(marker);
        }
      }
      expect(server.uploads.length).toBeGreaterThan(0);
      for (const upload of server.uploads) {
        expect(upload.raw).not.toContain(home);
        if (!consent) expect(upload.raw).not.toContain(PLANTED);
      }
      expect(server.violations).toEqual([]);
      expectStoresClosed();
    },
  );
});

describe('runGradeRequest: failed messages', () => {
  it(
    'REQ-23 every failed error of REQ-14 to REQ-21 is fixed and 1–200 characters',
    { timeout: 20_000 },
    async () => {
      const all: DaemonMessage[][] = [];
      /** Runs one scenario under a fresh HOME. */
      async function scenario(
        setup: () => Promise<{ options: unknown; fake: Fakes; cfg?: DaemonConfig }>,
      ) {
        home = await tempRoot();
        vi.stubEnv('HOME', home);
        server.onUpload = storeAll;
        const { options, fake, cfg } = await setup();
        all.push((await request(options, fake, cfg)).sent);
      }

      await scenario(async () => ({ options: { ...VALID, days: 0 }, fake: fakes([]) }));
      await scenario(async () => {
        expect(openReal().acquireGradingLock()).toBe(true);
        return { options: VALID, fake: fakes([]) };
      });
      await scenario(async () => {
        mkdirSync(join(home, '.skill-scope'));
        writeFileSync(dbPath(), 'not a database');
        return { options: VALID, fake: fakes([]) };
      });
      await scenario(async () => ({
        options: VALID,
        fake: fakes([], {}, { listing: new Error(ERROR_MARKER) }),
      }));
      for (const status of [401, 500]) {
        await scenario(async () => {
          server.onUpload = () => ({ status });
          return { options: VALID, fake: fakes([await log(`s${status}`, HOUR)]) };
        });
      }
      await scenario(async () => {
        // close() frees the port; the OS is unlikely to hand a freed ephemeral port out again
        // this soon, so the call meets a refused connection.
        const closed = await startFakeServer();
        await closed.close();
        return {
          options: VALID,
          fake: fakes([await log('unreachable', HOUR)]),
          cfg: config(false, closed.url),
        };
      });
      await scenario(async () => {
        const seed = openReal();
        await seed.save(plainOutput('big', 'x'.repeat(5 * 1_048_576 + 10)));
        seed.close();
        server.onUpload = () => ({ status: 401 });
        return { options: VALID, fake: fakes([await log('after-big', HOUR)]) };
      });

      const errors = all.flat().flatMap((m) => (m.type === 'failed' ? [m.error] : []));
      expect(errors).toEqual([
        'Invalid grading options',
        'Another grading run is using this database',
        'Could not open the local store',
        'Grading failed',
        'Upload failed: token refused',
        'Upload failed (HTTP 500)',
        'Upload failed: server not reachable',
        'Upload failed: token refused',
      ]);
      for (const sent of all) expectFixedFailures(sent);
    },
  );
});

describe('runGradeRequest: a lock release that throws', () => {
  it('REQ-24 sends only failed Local store error, prints the usual line and never rejects', async () => {
    seam.releaseThrows = true;
    const fake = fakes([await log('g1', 1 * HOUR)]);

    // request() awaits runGradeRequest, so a rejection fails here.
    const result = await request(VALID, fake);

    expect(seam.releaseThrows).toBe(false);
    expect(result.sent).toEqual([
      { type: 'started', requestId: 'r1' },
      ...progressRun(1),
      failed('Local store error'),
    ]);
    expect(result.stdout).toBe('Grading request r1: failed (Local store error).\n');
    for (const text of [JSON.stringify(result.sent), result.stdout, result.stderr]) {
      expect(text).not.toContain(ERROR_MARKER);
      expect(text).not.toContain('SQLITE_IOERR');
    }
    expect(FAILED_MESSAGES).toContain('Local store error');
    expectFixedFailures(result.sent);
    expectStoresClosed();
  });
});

describe('runGradeRequest: the default model', () => {
  const THREE = { days: 7, skipChangedWithinMinutes: 30, limit: 20 };
  const NO_DEFAULT = 'No model available: haiku and sonnet were refused';

  it('REQ-34 three keys run with the picked model', async () => {
    const fake = fakes(
      [await log('g1', 1 * HOUR), await log('g2', 2 * HOUR)],
      {},
      { pick: 'haiku' },
    );

    const result = await request(THREE, fake);

    expect(fake.pickCalls).toBe(1);
    expect(fake.gradeCalls).toEqual([
      ['g1', { model: 'haiku', onNoCost: expect.any(Function) }],
      ['g2', { model: 'haiku', onNoCost: expect.any(Function) }],
    ]);
    expect(result.sent.at(-1)).toEqual({
      type: 'done',
      requestId: 'r1',
      counts: { graded: 2, skipped: 0, failed: 0, estimatedCostUsd: 0 },
    });
    expect(lockIsFree()).toBe(true);
    expectStoresClosed();
  });

  it('REQ-35 four keys with model haiku keep it and never pick', async () => {
    const fake = fakes([await log('g1', 1 * HOUR)], {}, { pick: 'sonnet' });

    await request({ ...THREE, model: 'haiku' }, fake);

    expect(fake.pickCalls).toBe(0);
    expect(fake.gradeCalls.map(([, options]) => options.model)).toEqual(['haiku']);
  });

  it('REQ-36 NO_DEFAULT_MODEL sends the fixed failed message and frees the lock', async () => {
    const pick = Object.assign(new Error(ERROR_MARKER), { code: 'NO_DEFAULT_MODEL' });
    const fake = fakes([await log('g1', 1 * HOUR)], {}, { pick });

    const result = await request(THREE, fake);

    expect((FAILED_MESSAGES as readonly string[]).includes(NO_DEFAULT)).toBe(true);
    expect(result.sent).toEqual([
      { type: 'started', requestId: 'r1' },
      progress(0, 1),
      failed(NO_DEFAULT),
    ]);
    expect(result.stdout).toBe(`Grading request r1: failed (${NO_DEFAULT}).\n`);
    expect(server.uploads).toEqual([]);
    expect(lockIsFree()).toBe(true);
    expectFixedFailures(result.sent);
    expectStoresClosed();
  });

  it('REQ-37 any other pick rejection sends Grading failed', async () => {
    const pick = Object.assign(new Error(ERROR_MARKER), { code: 'MODEL_CHECK_FAILED' });
    const fake = fakes([await log('g1', 1 * HOUR)], {}, { pick });

    const result = await request(THREE, fake);

    expect(result.sent).toEqual([
      { type: 'started', requestId: 'r1' },
      progress(0, 1),
      failed('Grading failed'),
    ]);
    expect(lockIsFree()).toBe(true);
    for (const text of [JSON.stringify(result.sent), result.stdout, result.stderr]) {
      expect(text).not.toContain(ERROR_MARKER);
    }
    expectStoresClosed();
  });

  it('REQ-38 three keys selecting nothing make no check and end with done', async () => {
    const fake = fakes(
      [await log('old', 8 * DAY), await log('fresh', 10 * MINUTE)],
      {},
      {
        pick: 'haiku',
      },
    );

    const result = await request(THREE, fake);

    expect(fake.pickCalls).toBe(0);
    expect(result.sent).toEqual([
      { type: 'started', requestId: 'r1' },
      {
        type: 'done',
        requestId: 'r1',
        counts: { graded: 0, skipped: 0, failed: 0, estimatedCostUsd: 0 },
      },
    ]);
  });
});

describe('runGradeRequest: progress', () => {
  it('REQ-39 a run of 2 sends started, three progress messages, then done; one stdout line, nothing on stderr', async () => {
    const fake = fakes([await log('g1', 1 * HOUR), await log('g2', 2 * HOUR)]);

    const result = await request(VALID, fake);

    expect(result.sent).toEqual([
      { type: 'started', requestId: 'r1' },
      progress(0, 2),
      progress(1, 2),
      progress(2, 2),
      {
        type: 'done',
        requestId: 'r1',
        counts: { graded: 2, skipped: 0, failed: 0, estimatedCostUsd: 0 },
      },
    ]);
    expect(result.stdout).toBe(
      'Grading request r1: done (2 graded, 0 skipped, 0 failed, 2 uploaded).\n',
    );
    expect(result.stderr).toBe('');
  });

  it('REQ-40 every progress message has exactly four keys and two growing safe integers, and no Session text', async () => {
    const paths = [
      await log('g1', 1 * HOUR),
      await log('long', 2 * HOUR),
      await log('unread', 3 * HOUR),
      await log('bad', 4 * HOUR),
      await log('old', 8 * DAY),
      await log('fresh', 10 * MINUTE),
    ];
    const fake = fakes(paths, { long: 'skipped', unread: 'read_rejects', bad: 'grade_rejects' });

    const result = await request(VALID, fake);

    const sent = result.sent.filter((m) => m.type === 'progress');
    expect(sent).toHaveLength(5);
    let last = -1;
    for (const message of sent) {
      expect(Object.keys(message).sort()).toEqual(['done', 'requestId', 'total', 'type']);
      const { done, total } = message as { done: number; total: number };
      expect(Number.isSafeInteger(done) && Number.isSafeInteger(total)).toBe(true);
      expect(total).toBe(4);
      expect(done).toBeGreaterThanOrEqual(Math.max(last, 0));
      expect(done).toBeLessThanOrEqual(total);
      last = done;
    }
    expect(sent.at(-1)).toEqual(progress(4, 4));
    const text = JSON.stringify(sent);
    for (const part of ['g1', 'long', 'unread', 'bad', root, SESSION_MARKER]) {
      expect(text).not.toContain(part);
    }
  });

  it('REQ-41 the $5 cap after 2 of 4 reports 0/4, 1/4, then 4/4', async () => {
    const paths = [
      await log('c1', 1 * HOUR),
      await log('c2', 2 * HOUR),
      await log('c3', 3 * HOUR),
      await log('c4', 4 * HOUR),
    ];
    const fake = fakes(
      paths,
      { c1: 'costly', c2: 'costly', c3: 'costly', c4: 'costly' },
      { costs: { c1: 3, c2: 2.5, c3: 1, c4: 1 } },
    );

    const result = await request(VALID, fake);

    expect(result.sent.filter((m) => m.type === 'progress')).toEqual([
      progress(0, 4),
      progress(1, 4),
      progress(4, 4),
    ]);
  });
});
