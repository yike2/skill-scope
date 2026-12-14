import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { runGrading } from '@skill-scope/core';
import type { GradedSession, SkippedSession } from '@skill-scope/grader';
import { afterEach, describe, expect, it } from 'vitest';

import { defaultStorePath, openSqliteStorage } from './sqlite-storage.ts';
import type { SqliteStorage } from './sqlite-storage.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// Far in the past, so a grading run that dropped `now` would select nothing.
const NOW = new Date('2020-06-01T12:00:00Z');
const MODEL = 'haiku';

// Text in a stored output that must never show up in an error message.
const MARKER = 'STORED-OUTPUT-MARKER';

// Temp folders and stores the tests create; removed and closed after each test.
const roots: string[] = [];
const stores: SqliteStorage[] = [];

afterEach(async () => {
  for (const store of stores.splice(0)) {
    try {
      store.close();
    } catch {
      // Already closed by the test.
    }
  }
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function tempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'store-'));
  roots.push(dir);
  return dir;
}

/** `<new temp folder>/skill-scope.db`. */
async function tempDbPath(): Promise<string> {
  return join(await tempRoot(), 'skill-scope.db');
}

/** Opens a store and closes it after the test. */
function open(path: string): SqliteStorage {
  const store = openSqliteStorage(path);
  stores.push(store);
  return store;
}

/** Runs one statement through a separate connection, which is closed before returning. */
function query(
  path: string,
  sql: string,
  ...params: (string | number)[]
): Record<string, unknown>[] {
  const db = new DatabaseSync(path);
  try {
    return db
      .prepare(sql)
      .all(...params)
      .map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}

function exec(path: string, sql: string, ...params: (string | number)[]): void {
  const db = new DatabaseSync(path);
  try {
    db.prepare(sql).run(...params);
  } finally {
    db.close();
  }
}

function tableNames(path: string): unknown[] {
  return query(path, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map(
    (row) => row.name,
  );
}

function mode(path: string): number {
  return statSync(path).mode & 0o777;
}

function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

/** A graded Session with a Skill result and a Rule File result holding quotes. */
function graded(sessionId: string): GradedSession {
  return {
    status: 'graded',
    sessionId,
    grader: { model: MODEL, promptVersion: '0123456789ab' },
    usage: [{ model: 'claude-haiku-4-5', input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }],
    results: [
      {
        target: { kind: 'skill', name: 'tdd' },
        reason: `The agent skipped the failing test. ${MARKER}`,
        invocation: 'used_as_needed',
        execution: 'not_followed',
        evidence: [[0], [2, 1]],
        quote: 'Write the failing test first.',
        cause: 'The step order is easy to miss.',
        suggestion: { change: 'Put the order first.', reason: 'It is the main rule.' },
      },
      {
        target: {
          kind: 'rule_file',
          path: '/home/user/project/CLAUDE.md',
          contentHash: 'a'.repeat(64),
        },
        reason: 'Most instructions were followed.',
        instructions: [
          {
            quote: 'Use single quotes.',
            reason: 'Every new string uses single quotes.',
            adherence: 'followed',
            evidence: [[3]],
          },
          {
            quote: "Don't print secrets.",
            reason: 'A token was printed.',
            adherence: 'violated',
            evidence: [[4]],
            cause: 'The rule is far down the file.',
            suggestion: { change: 'Move it up.', reason: 'It is a security rule.' },
          },
        ],
      },
    ],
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

describe('openSqliteStorage', () => {
  describe('unit', () => {
    it('DB-01 an empty store lists nothing', async () => {
      const store = open(await tempDbPath());

      expect(await store.list()).toEqual([]);
    });

    it('DB-02 an unknown Session id is not graded; it is graded after save, and other ids stay not graded', async () => {
      const store = open(await tempDbPath());

      expect(await store.isGraded('session-a')).toBe(false);
      await store.save(graded('session-a'));

      expect(await store.isGraded('session-a')).toBe(true);
      expect(await store.isGraded('session-b')).toBe(false);
    });

    it('DB-03 a graded output and a skipped output round-trip deep-equal, quotes included', async () => {
      const store = open(await tempDbPath());

      await store.save(graded('session-a'));
      await store.save(skipped('session-b'));

      expect(await store.list()).toEqual([graded('session-a'), skipped('session-b')]);
      expect(await store.isGraded('session-a')).toBe(true);
      expect(await store.isGraded('session-b')).toBe(true);
    });

    it('DB-04 saving the same Session id twice keeps one row, and list gives only the newer output', async () => {
      const path = await tempDbPath();
      const store = open(path);

      await store.save(graded('session-a'));
      await store.save(skipped('session-a'));

      expect(await store.list()).toEqual([skipped('session-a')]);
      expect(query(path, 'SELECT COUNT(*) AS n FROM grade_outputs')).toEqual([{ n: 1 }]);
    });

    it('DB-05 results survive close() and reopening the same path', async () => {
      const path = await tempDbPath();
      const first = open(path);
      await first.save(graded('session-a'));
      await first.save(skipped('session-b'));
      first.close();

      const reopened = open(path);

      expect(await reopened.isGraded('session-a')).toBe(true);
      expect(await reopened.isGraded('session-b')).toBe(true);
      expect(await reopened.isGraded('session-c')).toBe(false);
      expect(await reopened.list()).toEqual([graded('session-a'), skipped('session-b')]);
    });

    it('DB-06 a missing nested folder is created; the folder is 0700 and the file 0600', async () => {
      const root = await tempRoot();
      const folder = join(root, 'a', 'b');
      const path = join(folder, 'skill-scope.db');
      expect(existsSync(join(root, 'a'))).toBe(false);

      open(path);

      expect(existsSync(folder)).toBe(true);
      expect(existsSync(path)).toBe(true);
      expect(mode(folder)).toBe(0o700);
      expect(mode(path)).toBe(0o600);
    });

    it("DB-07 a Session id holding ', ; and -- round-trips", async () => {
      const path = await tempDbPath();
      const store = open(path);
      const sessionId = "x'; DROP TABLE grade_outputs; --";

      await store.save(graded(sessionId));

      expect(await store.isGraded(sessionId)).toBe(true);
      expect(await store.list()).toEqual([graded(sessionId)]);
      expect(tableNames(path)).toEqual(['grade_outputs', 'grading_lock', 'uploaded_outputs']);
    });

    it('DB-08 the database holds exactly three tables with exactly their columns', async () => {
      const path = await tempDbPath();
      open(path);

      expect(tableNames(path)).toEqual(['grade_outputs', 'grading_lock', 'uploaded_outputs']);
      expect(query(path, 'pragma table_info(grade_outputs)').map((row) => row.name)).toEqual([
        'session_id',
        'output',
      ]);
      expect(query(path, 'pragma table_info(grading_lock)').map((row) => row.name)).toEqual([
        'id',
        'pid',
      ]);
      expect(query(path, 'pragma table_info(uploaded_outputs)').map((row) => row.name)).toEqual([
        'server',
        'session_id',
      ]);
    });

    it('DB-09 list is ordered by Session id', async () => {
      const store = open(await tempDbPath());

      await store.save(graded('session-c'));
      await store.save(graded('session-a'));
      await store.save(graded('session-b'));

      expect((await store.list()).map((output) => output.sessionId)).toEqual([
        'session-a',
        'session-b',
        'session-c',
      ]);
    });

    it('DB-10 defaultStorePath() is under the home folder', () => {
      // Only the path is checked; nothing is opened or created there.
      const path = defaultStorePath();

      expect(path).toBe(join(homedir(), '.skill-scope', 'skill-scope.db'));
      expect(path.startsWith(homedir())).toBe(true);
      expect(path.endsWith(join('.skill-scope', 'skill-scope.db'))).toBe(true);
    });

    it('DB-21 an existing folder keeps its mode', async () => {
      const folder = join(await tempRoot(), 'existing');
      mkdirSync(folder, { mode: 0o755 });
      // Explicit, so the umask does not matter.
      chmodSync(folder, 0o755);
      const path = join(folder, 'skill-scope.db');

      open(path);

      expect(mode(folder)).toBe(0o755);
      expect(mode(path)).toBe(0o600);
    });
  });

  describe('unit, rejected', () => {
    it('DB-11 a row whose output is not valid JSON makes list reject with the fixed message, without the row text', async () => {
      const path = await tempDbPath();
      const store = open(path);
      await store.save(graded('session-a'));
      exec(
        path,
        'INSERT INTO grade_outputs (session_id, output) VALUES (?, ?)',
        'session-bad',
        `{not json ${MARKER}`,
      );

      const error = await store.list().then(
        () => undefined,
        (reason: unknown) => reason,
      );

      expect(error).toBeInstanceOf(Error);
      const message = (error as Error).message;
      expect(message).toBe('stored output for Session session-bad is not valid JSON');
      expect(message).not.toContain(MARKER);
      expect(message).not.toContain('{not json');
      expect((error as Error).cause).toBeUndefined();
    });

    it('DB-12 a file that is not a SQLite database makes openSqliteStorage throw', async () => {
      const path = await tempDbPath();
      await writeFile(path, 'not a database');

      const error = thrownBy(() => open(path));

      expect(error).toBeInstanceOf(Error);
      expect(error).toMatchObject({ code: 'ERR_SQLITE_ERROR', message: 'file is not a database' });
    });

    it('DB-13 isGraded, save and list called after close() reject', async () => {
      const store = open(await tempDbPath());
      store.close();

      // Each call must return a Promise; a synchronous throw fails here.
      const calls: Promise<unknown>[] = [
        store.isGraded('session-a'),
        store.save(graded('session-a')),
        store.list(),
      ];

      const results = await Promise.allSettled(calls);

      for (const result of results) {
        expect(result).toEqual({
          status: 'rejected',
          reason: expect.objectContaining({ code: 'ERR_INVALID_STATE' }),
        });
      }
    });
  });

  describe('unit, lock', () => {
    it('DB-14 an empty lock is taken, and the row holds process.pid', async () => {
      const path = await tempDbPath();
      const store = open(path);

      expect(store.acquireGradingLock()).toBe(true);
      expect(query(path, 'SELECT id, pid FROM grading_lock')).toEqual([
        { id: 1, pid: process.pid },
      ]);
      // The holder is this process, which is alive.
      expect(store.acquireGradingLock()).toBe(false);
    });

    it('DB-15 a second store on the same path gets false while the first holds the lock, and true after it is released', async () => {
      const path = await tempDbPath();
      const first = open(path);
      const second = open(path);

      expect(first.acquireGradingLock()).toBe(true);
      expect(second.acquireGradingLock()).toBe(false);

      first.releaseGradingLock();

      expect(second.acquireGradingLock()).toBe(true);
    });

    it('DB-16 a lock row holding the pid of an exited process is taken over as stale', async () => {
      const path = await tempDbPath();
      const store = open(path);
      const exited = spawnSync(process.execPath, ['-e', '']).pid;
      expect(exited).not.toBe(process.pid);
      exec(path, 'INSERT INTO grading_lock (id, pid) VALUES (1, ?)', exited);

      expect(store.acquireGradingLock()).toBe(true);
      expect(query(path, 'SELECT id, pid FROM grading_lock')).toEqual([
        { id: 1, pid: process.pid },
      ]);
    });

    it('DB-17 releaseGradingLock leaves a row holding another pid in place', async () => {
      const path = await tempDbPath();
      const store = open(path);
      const other = process.ppid;
      expect(other).not.toBe(process.pid);
      exec(path, 'INSERT INTO grading_lock (id, pid) VALUES (1, ?)', other);

      expect(() => store.releaseGradingLock()).not.toThrow();
      expect(query(path, 'SELECT id, pid FROM grading_lock')).toEqual([{ id: 1, pid: other }]);
    });

    it('DB-18 the lock stays after close() until released', async () => {
      const path = await tempDbPath();
      const first = open(path);
      expect(first.acquireGradingLock()).toBe(true);
      first.close();

      const reopened = open(path);

      expect(query(path, 'SELECT id, pid FROM grading_lock')).toEqual([
        { id: 1, pid: process.pid },
      ]);
      expect(reopened.acquireGradingLock()).toBe(false);

      // Same pid as the store that took it, so this store can release it.
      reopened.releaseGradingLock();

      expect(query(path, 'SELECT id, pid FROM grading_lock')).toEqual([]);
      expect(reopened.acquireGradingLock()).toBe(true);
    });

    it('DB-19 isGraded, save and list work while another store holds the lock', async () => {
      const path = await tempDbPath();
      const holder = open(path);
      const other = open(path);
      expect(holder.acquireGradingLock()).toBe(true);

      await other.save(graded('session-a'));

      expect(await other.isGraded('session-a')).toBe(true);
      expect(await other.list()).toEqual([graded('session-a')]);
      expect(query(path, 'SELECT id, pid FROM grading_lock')).toEqual([
        { id: 1, pid: process.pid },
      ]);
    });
  });

  describe('unit, uploaded outputs', () => {
    const SERVER_A = 'https://a.example';
    const SERVER_B = 'https://b.example';

    /** A store at a new path holding graded `c`, skipped `a` and graded `b`, saved in that order. */
    async function seeded(): Promise<{ path: string; store: SqliteStorage }> {
      const path = await tempDbPath();
      const store = open(path);
      await store.save(graded('c'));
      await store.save(skipped('a'));
      await store.save(graded('b'));
      return { path, store };
    }

    it('STORE-UP-01 a fresh store lists every saved output as not uploaded, by Session id', async () => {
      const { store } = await seeded();

      expect(await store.listNotUploaded(SERVER_A)).toEqual([
        skipped('a'),
        graded('b'),
        graded('c'),
      ]);
    });

    it('STORE-UP-02 a marked id is gone for that server only and stays in list()', async () => {
      const { store } = await seeded();

      await store.markUploaded(SERVER_A, ['b']);

      expect(await store.listNotUploaded(SERVER_A)).toEqual([skipped('a'), graded('c')]);
      expect(await store.listNotUploaded(SERVER_B)).toEqual([
        skipped('a'),
        graded('b'),
        graded('c'),
      ]);
      expect(await store.list()).toEqual([skipped('a'), graded('b'), graded('c')]);
      expect(await store.isGraded('b')).toBe(true);
    });

    it('STORE-UP-03 marking an id twice resolves and keeps it marked once', async () => {
      const { path, store } = await seeded();

      await expect(store.markUploaded(SERVER_A, ['b', 'b'])).resolves.toBeUndefined();
      await expect(store.markUploaded(SERVER_A, ['b'])).resolves.toBeUndefined();

      expect((await store.listNotUploaded(SERVER_A)).map((o) => o.sessionId)).toEqual(['a', 'c']);
      expect(
        query(path, 'SELECT server, session_id FROM uploaded_outputs WHERE session_id = ?', 'b'),
      ).toEqual([{ server: SERVER_A, session_id: 'b' }]);
    });

    it("STORE-UP-04 Session ids holding ', ; and -- are marked and filtered like any other", async () => {
      const path = await tempDbPath();
      const store = open(path);
      const ids = ["it's", 'a;b', 'x--y', 'plain'];
      for (const id of ids) await store.save(graded(id));

      await store.markUploaded(SERVER_A, ["it's", 'a;b', 'x--y']);

      expect((await store.listNotUploaded(SERVER_A)).map((o) => o.sessionId)).toEqual(['plain']);
      expect((await store.list()).map((o) => o.sessionId).sort()).toEqual([...ids].sort());
      expect(tableNames(path)).toEqual(['grade_outputs', 'grading_lock', 'uploaded_outputs']);
    });

    it('STORE-UP-05 marks survive close() and reopening the same path', async () => {
      const path = await tempDbPath();
      const first = open(path);
      await first.save(graded('a'));
      await first.save(graded('b'));
      await first.markUploaded(SERVER_A, ['a']);
      first.close();

      const reopened = open(path);

      expect(await reopened.listNotUploaded(SERVER_A)).toEqual([graded('b')]);
    });

    it('STORE-UP-06 markUploaded with an empty array changes nothing', async () => {
      const { path, store } = await seeded();

      await expect(store.markUploaded(SERVER_A, [])).resolves.toBeUndefined();

      expect((await store.listNotUploaded(SERVER_A)).map((o) => o.sessionId)).toEqual([
        'a',
        'b',
        'c',
      ]);
      expect(query(path, 'SELECT COUNT(*) AS n FROM uploaded_outputs')).toEqual([{ n: 0 }]);
    });

    it('STORE-UP-07 a corrupt row makes listNotUploaded reject with the fixed message, without the row text', async () => {
      const path = await tempDbPath();
      const store = open(path);
      await store.save(graded('a'));
      exec(
        path,
        'UPDATE grade_outputs SET output = ? WHERE session_id = ?',
        'not json REJECTED-VALUE-MARKER',
        'a',
      );

      const error = await store.listNotUploaded(SERVER_A).then(
        () => undefined,
        (reason: unknown) => reason,
      );

      expect(error).toBeInstanceOf(Error);
      const message = (error as Error).message;
      expect(message).toBe('stored output for Session a is not valid JSON');
      expect(message).not.toContain('REJECTED-VALUE-MARKER');
      expect(message).not.toContain('not json');
    });

    it('STORE-UP-08 listNotUploaded and markUploaded called after close() reject', async () => {
      const store = open(await tempDbPath());
      store.close();

      // Each call must return a Promise; a synchronous throw fails here.
      const calls: Promise<unknown>[] = [
        store.listNotUploaded(SERVER_A),
        store.markUploaded(SERVER_A, ['a']),
      ];

      const results = await Promise.allSettled(calls);

      for (const result of results) {
        expect(result).toEqual({
          status: 'rejected',
          reason: expect.objectContaining({ code: 'ERR_INVALID_STATE' }),
        });
      }
    });
  });

  describe('integration', () => {
    it('DB-20 a Session saved in one grading run is not read again in the next', async () => {
      const root = await tempRoot();
      const path = join(root, 'skill-scope.db');
      const logA = join(root, 'session-a.jsonl');
      const logB = join(root, 'session-b.jsonl');
      for (const [log, ageMs] of [
        [logA, HOUR],
        [logB, 2 * HOUR],
      ] as const) {
        await writeFile(log, '{"type":"user"}\n');
        const mtime = new Date(NOW.getTime() - ageMs);
        await utimes(log, mtime, mtime);
      }

      async function run(paths: string[]) {
        const storage = open(path);
        const reads: string[] = [];
        const result = await runGrading({
          model: MODEL,
          storage,
          now: NOW,
          listSessions: () =>
            Promise.resolve({
              sessions: paths.map((p) => ({ sessionId: basename(p, '.jsonl'), path: p })),
              warnings: [],
            }),
          readSession: (log) => {
            reads.push(log);
            return Promise.resolve({
              agent: 'claude-code',
              sessionId: basename(log, '.jsonl'),
              metadata: {},
              events: [],
              unlinkedSubagents: [],
              warnings: [],
            });
          },
          gradeSession: (session) => Promise.resolve(graded(session.sessionId)),
        });
        return { storage, reads, result };
      }

      const first = await run([logA]);
      expect(first.result.saved).toEqual([
        { sessionId: 'session-a', path: logA, status: 'graded' },
      ]);
      first.storage.close();

      const second = await run([logA, logB]);

      expect(second.reads).toEqual([logB]);
      expect(await second.storage.list()).toEqual([graded('session-a'), graded('session-b')]);
    });
  });
});
