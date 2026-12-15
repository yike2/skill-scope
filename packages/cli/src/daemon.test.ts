import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import type { GradeOptions, GradeOutput } from '@skill-scope/grader';
import type { Session } from '@skill-scope/session-reader';
import type * as StoreModule from '@skill-scope/store';
import type { SqliteStorage } from '@skill-scope/store';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { defaultConfigPath, writeConfig } from './config.ts';
import { runDaemonCommand } from './daemon.ts';
import {
  deferred,
  ERROR_MARKER,
  macrotasks,
  PLANTED,
  plainOutput,
  plantedOutput,
  refusePick,
  SESSION_MARKER,
  startFakeServer,
  TOKEN,
  waitUntil,
} from './daemon-test-helpers.ts';
import type { Deferred, FakeConnection, FakeServer } from './daemon-test-helpers.ts';
import { FAILED_MESSAGES } from './grading-request.ts';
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

const HOUR = 3_600_000;
const NOW = new Date('2020-06-01T12:00:00Z');
const VALID = { model: 'sonnet', days: 7, skipChangedWithinMinutes: 30, limit: 20 };
const HTTP_FAILED = /^Upload failed \(HTTP \d+\)$/;
// Any control character other than \n and \t.
const CONTROL = /[^\P{Cc}\t\n]/u;

const NOT_CONNECTED =
  'skill-scope: not connected; run "skill-scope connect --server <url>" first\n';
const INVALID_CONFIG =
  'skill-scope: the connection settings are invalid; run "skill-scope connect --server <url>" again\n';
const REVOKED =
  'skill-scope: this Runtime was revoked; create a new token on the Runtimes page and run "skill-scope connect" again\n';
const REPLACED = 'skill-scope: another daemon connected with this token; this one stops\n';
const TOKEN_REFUSED =
  'skill-scope: the server refused the token; create a new token on the Runtimes page and run "skill-scope connect" again\n';
const IGNORED = 'skill-scope: ignored a message that is not a grading request\n';

let real: typeof StoreModule;
const roots: string[] = [];
const stores: SqliteStorage[] = [];
const servers: FakeServer[] = [];
let home: string;
let root: string;
let server: FakeServer;
// Set after each test, so a daemon still running stops reconnecting.
let stopped = false;

beforeAll(async () => {
  real = await vi.importActual<typeof StoreModule>('@skill-scope/store');
});

beforeEach(async () => {
  stopped = false;
  home = await tempRoot();
  root = await tempRoot();
  vi.stubEnv('HOME', home);
  server = await fakeServer();
  seam.opened.length = 0;
  seam.releaseThrows = false;
});

afterEach(async () => {
  stopped = true;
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
  const path = await mkdtemp(join(tmpdir(), 'cli-daemon-'));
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

function openReal(): SqliteStorage {
  const store = real.openSqliteStorage(dbPath());
  stores.push(store);
  return store;
}

function lockIsFree(): boolean {
  const store = openReal();
  const free = store.acquireGradingLock();
  if (free) store.releaseGradingLock();
  return free;
}

function expectStoresClosed(): void {
  for (const record of seam.opened) expect(record.closes).toBe(1);
}

/** Writes the daemon config pointing at the fake server. */
function connectTo(s: FakeServer = server, uploadModelText = false): void {
  writeConfig(defaultConfigPath(), { server: s.url, token: TOKEN, uploadModelText });
}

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

interface Steps {
  steps: NonNullable<CliIo['steps']>;
  gradeCalls: [string, GradeOptions][];
}

/** Fake steps over these logs; `wait` holds every gradeSession; `planted` ids return planted outputs. */
function steps(
  paths: string[],
  options: {
    wait?: Deferred<void>;
    planted?: string[];
    readRejects?: string[];
    /** What pickModel answers; default refusePick. */
    pick?: string;
  } = {},
): Steps {
  const { pick } = options;
  const fake: Steps = {
    gradeCalls: [],
    steps: {
      now: NOW,
      pickModel: pick === undefined ? refusePick : () => Promise.resolve(pick),
      listSessions: async () => ({
        sessions: paths.map((path) => ({ sessionId: basename(path, '.jsonl'), path })),
        warnings: [],
      }),
      readSession: async (path) => {
        const id = basename(path, '.jsonl');
        if (options.readRejects?.includes(id)) throw new Error(ERROR_MARKER);
        return session(id);
      },
      gradeSession: async (s, gradeOptions): Promise<GradeOutput> => {
        fake.gradeCalls.push([s.sessionId, gradeOptions]);
        if (options.wait !== undefined) await options.wait.promise;
        return options.planted?.includes(s.sessionId)
          ? plantedOutput(s.sessionId, join(home, 'proj', 'CLAUDE.md'))
          : plainOutput(s.sessionId);
      },
    },
  };
  return fake;
}

interface DaemonRun {
  promise: Promise<number>;
  settled: boolean;
  stdout: string;
  stderr: string;
  /** stdout when the promise settled. */
  stdoutAtEnd?: string;
  delays: number[];
}

/** Starts runDaemonCommand (or main(['daemon']) with `viaMain`) with recording io. */
function startDaemon(extra: Partial<CliIo> = {}, viaMain = false): DaemonRun {
  const run: DaemonRun = {
    promise: Promise.resolve(0),
    settled: false,
    stdout: '',
    stderr: '',
    delays: [],
  };
  const io: CliIo = {
    stdout: (t) => (run.stdout += t),
    stderr: (t) => (run.stderr += t),
    sleep: (ms) => {
      run.delays.push(ms);
      // Never resolves once the test ended or after too many attempts, so nothing spins.
      return stopped || run.delays.length > 30 ? new Promise(() => {}) : Promise.resolve();
    },
    ...extra,
  };
  run.promise = viaMain ? main(['daemon'], io) : runDaemonCommand(io);
  run.promise.then(
    () => {
      run.settled = true;
      run.stdoutAtEnd = run.stdout;
    },
    () => {
      run.settled = true;
    },
  );
  return run;
}

/** Closes the connection with `code` once `condition(messages)` holds. */
function closeWhen(
  connection: FakeConnection,
  condition: (messages: Record<string, unknown>[]) => boolean,
  code = 4401,
): void {
  const check = (): void => {
    if (condition(connection.messages)) connection.ws.close(code);
  };
  connection.ws.on('message', check);
}

function grade(requestId = 'r1', options: unknown = VALID): string {
  return JSON.stringify({ type: 'grade', requestId, options });
}

function count(text: string, part: string): number {
  return text.split(part).length - 1;
}

/** No token, home path or planted text on stdout or stderr. */
function expectClean(run: DaemonRun): void {
  for (const text of [run.stdout, run.stderr]) {
    for (const marker of [TOKEN, home, SESSION_MARKER, PLANTED, ERROR_MARKER]) {
      expect(text).not.toContain(marker);
    }
  }
}

/** Every `failed` the server received is a fixed message of 1–200 characters. */
function expectFixedFailures(s: FakeServer): void {
  for (const connection of s.connections) {
    for (const message of connection.messages) {
      if (message.type !== 'failed') continue;
      const error = String(message.error);
      const fixed =
        (FAILED_MESSAGES as readonly string[]).includes(error) || HTTP_FAILED.test(error);
      expect(fixed).toBe(true);
      expect(error.length).toBeGreaterThanOrEqual(1);
      expect(error.length).toBeLessThanOrEqual(200);
    }
  }
}

/**
 * Waits up to `ms` for `condition`; if it does not hold by then, closes `connection` with 4401 so
 * the daemon stops and the test fails on its assertions rather than on a timeout.
 */
async function waitOrRevoke(
  condition: () => boolean,
  run: DaemonRun,
  connection: () => FakeConnection | undefined,
  ms = 2000,
): Promise<void> {
  try {
    await waitUntil(condition, run.promise, ms);
  } catch {
    connection()?.ws.close(4401);
  }
}

describe('config', () => {
  it('DMN-01 no config exits 1 via main and connects nowhere', async () => {
    const run = startDaemon({}, true);

    expect(await run.promise).toBe(1);
    expect(run.stderr).toBe(NOT_CONNECTED);
    expect(run.stdout).toBe('');
    expect(server.upgrades).toEqual([]);
    expectClean(run);
  });

  it.each([
    ['not JSON', () => '{not json'],
    [
      'a malformed token',
      () => JSON.stringify({ server: server.url, token: 'ssr_bad', uploadModelText: false }),
    ],
    [
      'server http://example.com',
      () => JSON.stringify({ server: 'http://example.com', token: TOKEN, uploadModelText: false }),
    ],
  ])('DMN-02 an invalid config (%s) exits 1 without printing it', async (_name, content) => {
    mkdirSync(join(home, '.skill-scope'), { recursive: true });
    const text = content();
    writeFileSync(join(home, '.skill-scope', 'config.json'), text);

    const run = startDaemon();

    expect(await run.promise).toBe(1);
    expect(run.stderr).toBe(INVALID_CONFIG);
    expect(server.upgrades).toEqual([]);
    expect(run.stdout + run.stderr).not.toContain(text);
    expectClean(run);
  });
});

describe('connection', () => {
  it('DMN-03 the upgrade carries the token only in the Bearer header', async () => {
    connectTo();
    server.onConnection = (c) => setImmediate(() => c.ws.close(4401));

    const run = startDaemon();

    expect(await run.promise).toBe(1);
    expect(server.upgrades).toHaveLength(1);
    const upgrade = server.upgrades[0]!;
    expect(upgrade.method).toBe('GET');
    expect(upgrade.path).toBe('/api/runtime/socket');
    expect(upgrade.query).toBe('');
    expect(upgrade.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(upgrade.path + upgrade.query).not.toContain(TOKEN);
    expect(run.stdout).toContain(`Connected to http://127.0.0.1:${server.port}.\n`);
    expectClean(run);
  });

  it('DMN-04 a server ping is answered with a pong of the same payload', async () => {
    connectTo();
    server.onConnection = (c) => {
      c.ws.on('pong', () => c.ws.close(4401));
      c.ws.ping('p1');
    };

    const run = startDaemon();

    expect(await run.promise).toBe(1);
    expect(server.connections[0]?.pongs).toEqual(['p1']);
    expectClean(run);
  });
});

describe('grading requests over the socket', () => {
  it('DMN-05 a full request: started, upload, done; lock free and outputs marked', async () => {
    connectTo();
    const fake = steps([await log('g1', HOUR)]);
    server.onConnection = (c) => {
      closeWhen(c, (m) => m.some((x) => x.type === 'done' || x.type === 'failed'));
      c.ws.send(grade());
    };

    const run = startDaemon({ steps: fake.steps });

    expect(await run.promise).toBe(1);
    expect(server.timeline).toEqual(['started', 'progress', 'progress', 'upload', 'done']);
    expect(server.connections[0]?.messages).toEqual([
      { type: 'started', requestId: 'r1' },
      { type: 'progress', requestId: 'r1', done: 0, total: 1 },
      { type: 'progress', requestId: 'r1', done: 1, total: 1 },
      {
        type: 'done',
        requestId: 'r1',
        counts: { graded: 1, skipped: 0, failed: 0, estimatedCostUsd: 0 },
      },
    ]);
    expect(run.stdout).toContain('Grading request r1: done (');
    expect(lockIsFree()).toBe(true);
    expect(await openReal().listNotUploaded(server.url)).toEqual([]);
    expectStoresClosed();
    expectClean(run);
  });

  it('DMN-26 a request without a model runs with the picked model: started, upload, done', async () => {
    connectTo();
    const fake = steps([await log('g1', HOUR)], { pick: 'haiku' });
    const { model: _model, ...noModel } = VALID;
    void _model;
    server.onConnection = (c) => {
      closeWhen(c, (m) => m.some((x) => x.type === 'done' || x.type === 'failed'));
      c.ws.send(grade('r1', noModel));
    };

    const run = startDaemon({ steps: fake.steps });

    expect(await run.promise).toBe(1);
    expect(server.connections[0]?.messages).toEqual([
      { type: 'started', requestId: 'r1' },
      { type: 'progress', requestId: 'r1', done: 0, total: 1 },
      { type: 'progress', requestId: 'r1', done: 1, total: 1 },
      {
        type: 'done',
        requestId: 'r1',
        counts: { graded: 1, skipped: 0, failed: 0, estimatedCostUsd: 0 },
      },
    ]);
    expect(server.timeline).toEqual(['started', 'progress', 'progress', 'upload', 'done']);
    expect(fake.gradeCalls.map(([, options]) => options.model)).toEqual(['haiku']);
    expect(lockIsFree()).toBe(true);
    expectStoresClosed();
    expectClean(run);
  });

  it('DMN-06 malformed messages are ignored and the connection stays open', async () => {
    connectTo();
    const fake = steps([await log('g1', HOUR)]);
    server.onConnection = (c) => {
      closeWhen(c, (m) => m.some((x) => x.type === 'done' || x.type === 'failed'));
      c.ws.send('{not json');
      c.ws.send(JSON.stringify({ type: 'run', requestId: 'x' }));
      c.ws.send(grade(''));
      c.ws.send(grade('r'.repeat(101)));
      c.ws.send(grade('r1'));
    };

    const run = startDaemon({ steps: fake.steps });

    expect(await run.promise).toBe(1);
    expect(run.stderr).toBe(IGNORED.repeat(4) + REVOKED);
    expect(server.connections[0]?.messages.map((m) => m.type)).toEqual([
      'started',
      'progress',
      'progress',
      'done',
    ]);
    expect(server.upgrades).toHaveLength(1);
    expect(run.delays).toEqual([]);
    expectClean(run);
  });

  it('DMN-07 invalid options are answered with failed and nothing is opened', async () => {
    connectTo();
    const invalid: unknown[] = [
      { ...VALID, limit: '20' },
      { ...VALID, extra: 1 },
      { ...VALID, model: '-x' },
      undefined,
      null,
      'x',
      [],
    ];
    const fake = steps([await log('g1', HOUR)]);
    server.onConnection = (c) => {
      closeWhen(c, (m) => m.length >= invalid.length);
      invalid.forEach((options, i) => {
        c.ws.send(
          options === undefined
            ? JSON.stringify({ type: 'grade', requestId: `r${i}` })
            : grade(`r${i}`, options),
        );
      });
    };

    const run = startDaemon({ steps: fake.steps });

    expect(await run.promise).toBe(1);
    const messages = server.connections[0]?.messages ?? [];
    invalid.forEach((_options, i) => {
      expect(messages.filter((m) => m.requestId === `r${i}`)).toEqual([
        { type: 'failed', requestId: `r${i}`, error: 'Invalid grading options' },
      ]);
    });
    expect(fake.gradeCalls).toEqual([]);
    expect(existsSync(dbPath())).toBe(false);
    expectFixedFailures(server);
    expectClean(run);
  });

  it('DMN-08 a held lock is answered with failed only and stays held', async () => {
    connectTo();
    const holder = openReal();
    expect(holder.acquireGradingLock()).toBe(true);
    const fake = steps([await log('g1', HOUR)]);
    server.onConnection = (c) => {
      closeWhen(c, (m) => m.some((x) => x.type === 'failed' || x.type === 'done'));
      c.ws.send(grade());
    };

    const run = startDaemon({ steps: fake.steps });

    expect(await run.promise).toBe(1);
    expect(server.connections[0]?.messages).toEqual([
      { type: 'failed', requestId: 'r1', error: 'Another grading run is using this database' },
    ]);
    expect(fake.gradeCalls).toEqual([]);
    expect(openReal().acquireGradingLock()).toBe(false);
    expectStoresClosed();
    expectClean(run);
  });
});

describe('stopping', () => {
  it('DMN-09 close code 4401 stops: revoked', async () => {
    connectTo();
    server.onConnection = (c) => c.ws.close(4401);

    const run = startDaemon();

    expect(await run.promise).toBe(1);
    expect(run.stderr).toBe(REVOKED);
    expect(run.delays).toEqual([]);
    expect(server.upgrades).toHaveLength(1);
    expectClean(run);
  });

  it('DMN-10 close code 4409 stops: replaced', async () => {
    connectTo();
    server.onConnection = (c) => c.ws.close(4409);

    const run = startDaemon();

    expect(await run.promise).toBe(1);
    expect(run.stderr).toBe(REPLACED);
    expect(run.delays).toEqual([]);
    expect(server.upgrades).toHaveLength(1);
    expectClean(run);
  });

  it('DMN-11 HTTP 401 at the upgrade stops: token refused, one attempt only', async () => {
    connectTo();
    server.onUpgrade = () => ({ status: 401 });

    const run = startDaemon();

    expect(await run.promise).toBe(1);
    expect(run.stderr).toBe(TOKEN_REFUSED);
    expect(run.delays).toEqual([]);
    await macrotasks(10);
    expect(server.upgrades).toHaveLength(1);
    expectClean(run);
  });
});

describe('reconnecting', () => {
  it('DMN-12 one refused attempt gives exactly one retry', async () => {
    connectTo();
    server.onUpgrade = (n) => (n === 0 ? { status: 503 } : 'accept');
    server.onConnection = (c) => c.ws.close(4401);

    const run = startDaemon();

    expect(await run.promise).toBe(1);
    expect(run.delays).toEqual([1000]);
    expect(server.upgrades).toHaveLength(2);
    expect(count(run.stdout, 'Disconnected; reconnecting in 1 s.\n')).toBe(1);
    expectClean(run);
  });

  it('DMN-13 the backoff doubles up to 60 s', async () => {
    connectTo();
    server.onUpgrade = (n) => (n < 8 ? { status: 503 } : 'accept');
    server.onConnection = (c) => c.ws.close(4401);

    const run = startDaemon();

    expect(await run.promise).toBe(1);
    expect(run.delays).toEqual([1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]);
    expectClean(run);
  });

  it('DMN-14 the backoff resets after a connection that opened', async () => {
    connectTo();
    server.onUpgrade = (n) => (n < 2 ? { status: 503 } : 'accept');
    server.onConnection = (c, n) => c.ws.close(n === 0 ? 1011 : 4401);

    const run = startDaemon();

    expect(await run.promise).toBe(1);
    expect(run.delays).toEqual([1000, 2000, 1000]);
    expectClean(run);
  });

  it.each([403, 404, 502, 302])(
    'DMN-15 upgrade status %i reconnects instead of stopping',
    async (status) => {
      connectTo();
      const other = await fakeServer();
      server.onUpgrade = (n) =>
        n > 0
          ? 'accept'
          : status === 302
            ? { status, headers: { location: `${other.url}/api/runtime/socket` } }
            : { status };
      server.onConnection = (c) => c.ws.close(4401);

      const run = startDaemon();

      expect(await run.promise).toBe(1);
      expect(run.delays).toEqual([1000]);
      expect(server.upgrades).toHaveLength(2);
      expect(other.upgrades).toEqual([]);
      expect(other.otherRequests).toEqual([]);
      expectClean(run);
    },
  );

  it(
    'DMN-16 no ping within the ping timeout: terminate and reconnect',
    { timeout: 10_000 },
    async () => {
      connectTo();
      const arrived: number[] = [];
      server.onConnection = (c, n) => {
        arrived.push(Date.now());
        if (n > 0) c.ws.close(4401);
      };

      const run = startDaemon({ pingTimeoutMs: 500 });

      expect(await run.promise).toBe(1);
      expect(run.delays).toEqual([1000]);
      expect(server.connections).toHaveLength(2);
      expect(server.connections[0]?.closed).toBe(true);
      expect((arrived[1] ?? 0) - (arrived[0] ?? 0)).toBeGreaterThanOrEqual(400);
      expectClean(run);
    },
  );

  it('DMN-17 regular pings keep the connection', { timeout: 10_000 }, async () => {
    connectTo();
    // Pings every 20 ms for about twice the ping timeout.
    server.onConnection = (c) => {
      const timer = setInterval(() => c.ws.ping(), 20);
      setTimeout(() => {
        clearInterval(timer);
        c.ws.close(4401);
      }, 2000);
    };

    const run = startDaemon({ pingTimeoutMs: 1000 });

    expect(await run.promise).toBe(1);
    expect(server.connections).toHaveLength(1);
    expect(run.delays).toEqual([]);
    expectClean(run);
  });
});

describe('progress over the socket', () => {
  it('DMN-27 a full request of 2: started, progress for 0, 1 and 2 of 2, upload, done', async () => {
    connectTo();
    const fake = steps([await log('g1', HOUR), await log('g2', 2 * HOUR)]);
    server.onConnection = (c) => {
      closeWhen(c, (m) => m.some((x) => x.type === 'done' || x.type === 'failed'));
      c.ws.send(grade());
    };

    const run = startDaemon({ steps: fake.steps });

    expect(await run.promise).toBe(1);
    expect(server.timeline).toEqual([
      'started',
      'progress',
      'progress',
      'progress',
      'upload',
      'done',
    ]);
    expect(server.connections[0]?.messages.filter((m) => m.type === 'progress')).toEqual([
      { type: 'progress', requestId: 'r1', done: 0, total: 2 },
      { type: 'progress', requestId: 'r1', done: 1, total: 2 },
      { type: 'progress', requestId: 'r1', done: 2, total: 2 },
    ]);
    expect(run.stdout).not.toContain(' of 2');
    expect(run.stderr).toBe(REVOKED);
    expectClean(run);
  });

  it('DMN-28 a connection dropped mid-run gets no later progress, and neither does the new one', async () => {
    connectTo();
    const wait = deferred();
    const fake = steps([await log('g1', HOUR), await log('g2', 2 * HOUR)], { wait });
    server.onConnection = (c, n) => {
      if (n === 0) c.ws.send(grade());
    };

    const run = startDaemon({ steps: fake.steps });
    await waitUntil(() => fake.gradeCalls.length === 1, run.promise);
    try {
      await waitUntil(() => (server.connections[0]?.messages.length ?? 0) >= 2, run.promise, 2000);
    } catch {
      // Checked below; stop the daemon first so the test fails on the assertion, not a timeout.
      wait.resolve();
      server.connections[0]?.ws.close(4401);
      await run.promise;
    }
    expect(server.connections[0]?.messages).toEqual([
      { type: 'started', requestId: 'r1' },
      { type: 'progress', requestId: 'r1', done: 0, total: 2 },
    ]);
    server.connections[0]!.ws.terminate();
    await waitUntil(() => server.connections.length === 2, run.promise);
    wait.resolve();
    await waitUntil(() => run.stdout.includes('Grading request r1: done'), run.promise);
    server.connections[1]!.ws.close(4401);

    expect(await run.promise).toBe(1);
    expect(server.connections[0]?.messages).toHaveLength(2);
    expect(server.connections[1]?.messages.filter((m) => m.requestId === 'r1')).toEqual([]);
    expect(lockIsFree()).toBe(true);
    expectStoresClosed();
    expectClean(run);
  });
});

describe('a running request', () => {
  it('DMN-18 a stop waits for the running request', async () => {
    connectTo();
    const wait = deferred();
    const fake = steps([await log('g1', HOUR)], { wait });
    server.onConnection = (c) => c.ws.send(grade());

    const run = startDaemon({ steps: fake.steps });
    await waitUntil(() => fake.gradeCalls.length === 1, run.promise);
    const connection = server.connections[0]!;
    connection.ws.close(4401);
    await connection.closedEvent;
    await macrotasks(10);

    expect(run.settled).toBe(false);
    wait.resolve();
    expect(await run.promise).toBe(1);
    expect(count(run.stderr, REVOKED)).toBe(1);
    expect(run.stderr).toBe(REVOKED);
    expect(run.stdoutAtEnd).toMatch(/Grading request r1: (done|failed) \(/);
    expect(lockIsFree()).toBe(true);
    expectStoresClosed();
    expectClean(run);
  });

  it('DMN-19 a connection dropped mid-request: the request finishes, the new connection gets nothing of it', async () => {
    connectTo();
    const wait = deferred();
    const fake = steps([await log('g1', HOUR)], { wait });
    server.onConnection = (c, n) => {
      if (n === 0) c.ws.send(grade());
    };

    const run = startDaemon({ steps: fake.steps });
    await waitUntil(() => fake.gradeCalls.length === 1, run.promise);
    server.connections[0]!.ws.terminate();
    await waitUntil(() => server.connections.length === 2, run.promise);
    wait.resolve();
    await waitUntil(() => run.stdout.includes('Grading request r1: done'), run.promise);
    server.connections[1]!.ws.close(4401);

    expect(await run.promise).toBe(1);
    expect(server.connections[1]?.messages.filter((m) => m.requestId === 'r1')).toEqual([]);
    expect(lockIsFree()).toBe(true);
    expectStoresClosed();
    expectClean(run);
  });

  it('DMN-21 via main: control characters in a requestId do not reach the terminal', async () => {
    connectTo();
    const requestId = 'r\x1b[2J\x07';
    const fake = steps([await log('g1', HOUR)]);
    server.onConnection = (c) => {
      closeWhen(c, (m) => m.some((x) => x.type === 'done' || x.type === 'failed'));
      c.ws.send(grade(requestId));
    };

    const run = startDaemon({ steps: fake.steps }, true);

    expect(await run.promise).toBe(1);
    expect(run.stdout).not.toMatch(CONTROL);
    expect(run.stderr).not.toMatch(CONTROL);
    expect(run.stdout).toContain('Grading request r[2J: done (');
    const messages = server.connections[0]?.messages ?? [];
    expect(messages.map((m) => [m.type, m.requestId])).toEqual([
      ['started', requestId],
      ['progress', requestId],
      ['progress', requestId],
      ['done', requestId],
    ]);
    expectClean(run);
  });
});

describe('nothing leaves through the daemon output', () => {
  it('DMN-20 no token, home path or planted text on stdout or stderr; failed messages are fixed', async () => {
    connectTo();
    // r1 grades p1 (planted, with a Rule File path under HOME) and fails to read `bad`; r2 grades
    // p2, whose upload the server refuses with a 500 holding ERROR-MESSAGE-MARKER; r3 has a bad model.
    const fake = steps(
      [await log('p1', 1 * HOUR), await log('bad', 2 * HOUR), await log('p2', 3 * HOUR)],
      {
        planted: ['p1', 'p2'],
        readRejects: ['bad'],
      },
    );
    server.onUpload = (upload) =>
      upload.ids.includes('p2')
        ? { status: 500, body: ERROR_MARKER }
        : { status: 200, body: JSON.stringify({ stored: upload.ids, alreadyStored: [] }) };
    const queue = [
      grade('r1', { ...VALID, limit: 2 }),
      grade('r2'),
      grade('r3', { ...VALID, model: 'a;b' }),
    ];
    server.onConnection = (c) => {
      // When a request ends, send the next one; after the last, close with 4401.
      c.ws.on('message', (data) => {
        const message = JSON.parse(String(data)) as { type: string };
        if (message.type !== 'done' && message.type !== 'failed') return;
        const next = queue.shift();
        if (next !== undefined) c.ws.send(next);
        else c.ws.close(4401);
      });
      c.ws.send(`{not json ${SESSION_MARKER}`);
      c.ws.send(queue.shift()!);
    };

    const run = startDaemon({ steps: fake.steps });

    expect(await run.promise).toBe(1);
    const types = (server.connections[0]?.messages ?? []).map((m) => [m.requestId, m.type]);
    expect(types).toEqual([
      ['r1', 'started'],
      ['r1', 'progress'],
      ['r1', 'progress'],
      ['r1', 'progress'],
      ['r1', 'done'],
      ['r2', 'started'],
      ['r2', 'progress'],
      ['r2', 'progress'],
      ['r2', 'progress'],
      ['r2', 'failed'],
      ['r3', 'failed'],
    ]);
    expectFixedFailures(server);
    expectClean(run);
  });
});

describe('after a lock release that throws', () => {
  it('DMN-22 the daemon keeps running and answers a later grade', { timeout: 10_000 }, async () => {
    connectTo();
    seam.releaseThrows = true;
    const fake = steps([await log('g1', HOUR)]);
    const queue = [grade('r2')];
    server.onConnection = (c) => {
      // When a request ends, send the next one; after the last, close with 4401.
      c.ws.on('message', (data) => {
        const message = JSON.parse(String(data)) as { type: string };
        if (message.type !== 'done' && message.type !== 'failed') return;
        const next = queue.shift();
        if (next !== undefined) c.ws.send(next);
        else c.ws.close(4401);
      });
      c.ws.send(grade('r1'));
    };

    const run = startDaemon({ steps: fake.steps });
    await waitOrRevoke(
      () => (server.connections[0]?.messages.length ?? 0) >= 5,
      run,
      () => server.connections[0],
    );

    expect(await run.promise).toBe(1);
    expect(seam.releaseThrows).toBe(false);
    expect(server.connections[0]?.messages).toEqual([
      { type: 'started', requestId: 'r1' },
      { type: 'progress', requestId: 'r1', done: 0, total: 1 },
      { type: 'progress', requestId: 'r1', done: 1, total: 1 },
      { type: 'failed', requestId: 'r1', error: 'Local store error' },
      // The failed release left this pid's lock row, so the later request is refused.
      { type: 'failed', requestId: 'r2', error: 'Another grading run is using this database' },
    ]);
    expect(run.stdout).toContain('Grading request r1: failed (Local store error).\n');
    expect(run.stderr).toBe(REVOKED);
    expect(server.upgrades).toHaveLength(1);
    expectStoresClosed();
    expectFixedFailures(server);
    expectClean(run);
  });
});

describe('message size and compression', () => {
  it(
    'DMN-23 a server message over 4096 bytes closes with 1009, starts no run and reconnects',
    { timeout: 10_000 },
    async () => {
      connectTo();
      const fake = steps([await log('g1', HOUR)]);
      // A valid grade, padded past the limit with a key the parser ignores.
      const oversized = JSON.stringify({
        type: 'grade',
        requestId: 'r1',
        options: VALID,
        pad: 'x'.repeat(5000),
      });
      expect(Buffer.byteLength(oversized)).toBeGreaterThan(4096);
      server.onConnection = (c, n) => {
        if (n === 0) c.ws.send(oversized);
        else c.ws.close(4401);
      };

      const run = startDaemon({ steps: fake.steps });
      await waitOrRevoke(
        () => server.connections.length >= 2,
        run,
        () => server.connections[0],
      );

      expect(await run.promise).toBe(1);
      expect(server.connections).toHaveLength(2);
      expect(server.connections[0]?.closeCode).toBe(1009);
      expect(run.delays).toEqual([1000]);
      expect(server.connections.flatMap((c) => c.messages)).toEqual([]);
      expect(fake.gradeCalls).toEqual([]);
      expect(seam.opened).toEqual([]);
      expect(existsSync(dbPath())).toBe(false);
      expectClean(run);
    },
  );

  it('DMN-24 the upgrade offers no permessage-deflate', async () => {
    connectTo();
    server.onConnection = (c) => c.ws.close(4401);

    const run = startDaemon();

    expect(await run.promise).toBe(1);
    expect(server.upgrades).toHaveLength(1);
    expect(String(server.upgrades[0]?.headers['sec-websocket-extensions'] ?? '')).not.toContain(
      'permessage-deflate',
    );
  });
});

describe('Unicode format characters', () => {
  it('DMN-25 via main: U+202E and U+2066 in a requestId do not reach the terminal', async () => {
    connectTo();
    const requestId = 'r\u202Ex\u2066y';
    const fake = steps([await log('g1', HOUR)]);
    server.onConnection = (c) => {
      closeWhen(c, (m) => m.some((x) => x.type === 'done' || x.type === 'failed'));
      c.ws.send(grade(requestId));
    };

    const run = startDaemon({ steps: fake.steps }, true);

    expect(await run.promise).toBe(1);
    for (const text of [run.stdout, run.stderr]) {
      expect(text).not.toContain('\u202E');
      expect(text).not.toContain('\u2066');
      expect(text).not.toMatch(/\p{Cf}/u);
    }
    expect(run.stdout).toContain('Grading request rxy: done (');
    const messages = server.connections[0]?.messages ?? [];
    expect(messages.map((m) => [m.type, m.requestId])).toEqual([
      ['started', requestId],
      ['progress', requestId],
      ['progress', requestId],
      ['done', requestId],
    ]);
    expectClean(run);
  });
});
