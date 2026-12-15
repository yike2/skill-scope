import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { GradedSession, GradeOutput, SkillResult } from '@skill-scope/grader';
import { openSqliteStorage } from '@skill-scope/store';
import type { SqliteStorage } from '@skill-scope/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DaemonConfig } from './config.ts';
import {
  ERROR_MARKER,
  PLANTED,
  plainOutput,
  plantedOutput,
  startFakeServer,
  storeAll,
  TOKEN,
  uploadedIds,
  withExtraKeys,
} from './daemon-test-helpers.ts';
import type { FakeServer, RecordedUpload, UploadAnswer } from './daemon-test-helpers.ts';
import { batchOutputs, MAX_BATCH_BYTES, MAX_BATCH_OUTPUTS, uploadPending } from './upload.ts';

const roots: string[] = [];
const stores: SqliteStorage[] = [];
const servers: FakeServer[] = [];
let home: string;
let dbPath: string;

beforeEach(async () => {
  home = await tempRoot();
  dbPath = join(await tempRoot(), 'skill-scope.db');
  vi.stubEnv('HOME', home);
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
  const path = await mkdtemp(join(tmpdir(), 'cli-upload-'));
  roots.push(path);
  return path;
}

function open(): SqliteStorage {
  const store = openSqliteStorage(dbPath);
  stores.push(store);
  return store;
}

async function server(): Promise<FakeServer> {
  const s = await startFakeServer();
  servers.push(s);
  return s;
}

function config(s: { url: string }, uploadModelText = false): DaemonConfig {
  return { server: s.url, token: TOKEN, uploadModelText };
}

/** A store at dbPath holding these outputs. */
async function storeWith(outputs: GradeOutput[]): Promise<SqliteStorage> {
  const store = open();
  for (const output of outputs) await store.save(output);
  return store;
}

async function pendingIds(store: SqliteStorage, s: { url: string }): Promise<string[]> {
  return (await store.listNotUploaded(s.url)).map((o) => o.sessionId);
}

/** The Session ids in the uploaded_outputs table for this server. */
function markedIds(serverUrl: string): string[] {
  const db = new DatabaseSync(dbPath);
  try {
    return db
      .prepare('SELECT session_id FROM uploaded_outputs WHERE server = ? ORDER BY session_id')
      .all(serverUrl)
      .map((row) => row.session_id as string);
  } finally {
    db.close();
  }
}

function bodyBytes(outputs: GradeOutput[]): number {
  return Buffer.byteLength(JSON.stringify({ outputs }));
}

function ids(n: number, prefix = 'o'): string[] {
  return Array.from({ length: n }, (_, i) => `${prefix}${String(i).padStart(3, '0')}`);
}

/** Two outputs whose `{ outputs }` body is exactly `target` bytes (ASCII padding). */
function pairOfBytes(target: number): [GradedSession, GradedSession] {
  const base = bodyBytes([plainOutput('a', ''), plainOutput('b', '')]);
  const n1 = Math.floor((target - base) / 2);
  const n2 = target - base - n1;
  return [plainOutput('a', 'x'.repeat(n1)), plainOutput('b', 'x'.repeat(n2))];
}

/** One output whose `{ outputs: [o] }` body is exactly `target` bytes. */
function outputOfBytes(id: string, target: number): GradedSession {
  const base = bodyBytes([plainOutput(id, '')]);
  return plainOutput(id, 'x'.repeat(target - base));
}

/** A valid output of about `results` × 1.1 kB with consent: every text at most 1,000 characters. */
function largeOutput(id: string, results: number): GradedSession {
  const result: SkillResult = {
    target: { kind: 'skill', name: 'tdd' },
    reason: 'r'.repeat(1000),
    invocation: 'used_as_needed',
    execution: 'followed',
    evidence: [[0]],
  };
  return { ...plainOutput(id), results: Array.from({ length: results }, () => result) };
}

/** Answers 400 to any body holding `refused`, else stores everything. */
function refuse(refused: string, status = 400): (upload: RecordedUpload) => UploadAnswer {
  return (upload) => (upload.ids.includes(refused) ? { status } : storeAll(upload));
}

describe('batchOutputs', () => {
  it('UPL-01 nothing gives no batch', () => {
    expect(batchOutputs([])).toEqual({ batches: [], tooLarge: [] });
  });

  it('UPL-02 100 outputs make one batch; 101 make 100 and 1, in input order', () => {
    const hundred = ids(100).map((id) => plainOutput(id));
    expect(batchOutputs(hundred)).toEqual({ batches: [hundred], tooLarge: [] });

    const more = ids(101).map((id) => plainOutput(id));
    expect(batchOutputs(more)).toEqual({
      batches: [more.slice(0, 100), more.slice(100)],
      tooLarge: [],
    });
  });

  it('UPL-03 three outputs of about 2 MB make [[a, b], [c]], each batch at most 5 MB', () => {
    const big = 'x'.repeat(2 * 1_048_576);
    const [a, b, c] = ['a', 'b', 'c'].map((id) => plainOutput(id, big));

    const { batches, tooLarge } = batchOutputs([a!, b!, c!]);

    expect(batches).toEqual([[a, b], [c]]);
    expect(tooLarge).toEqual([]);
    for (const batch of batches) expect(bodyBytes(batch)).toBeLessThanOrEqual(MAX_BATCH_BYTES);
  });

  it('UPL-03b after a batch is full, the next batch counts the bytes of its first output: three outputs of 3 MB make three batches', () => {
    const big = 'x'.repeat(3 * 1_048_576);
    const [a, b, c] = ['a', 'b', 'c'].map((id) => plainOutput(id, big));

    expect(batchOutputs([a!, b!, c!]).batches).toEqual([[a], [b], [c]]);
  });

  it('UPL-04 two outputs of exactly 5 MB together make one batch; one byte more makes two', () => {
    const exact = pairOfBytes(5 * 1_048_576);
    expect(bodyBytes(exact)).toBe(5 * 1_048_576);
    expect(batchOutputs(exact).batches).toEqual([exact]);

    const over = pairOfBytes(5 * 1_048_576 + 1);
    expect(bodyBytes(over)).toBe(5 * 1_048_576 + 1);
    expect(batchOutputs(over).batches).toEqual([[over[0]], [over[1]]]);
  });

  it('UPL-05 the limit counts bytes, not characters', () => {
    const pair = ['a', 'b'].map((id) => plainOutput(id, 'é'.repeat(1_500_000)));
    // Fixture guard: under 5 MB in .length, over it in UTF-8 bytes.
    expect(JSON.stringify({ outputs: pair }).length).toBeLessThan(MAX_BATCH_BYTES);
    expect(bodyBytes(pair)).toBeGreaterThan(MAX_BATCH_BYTES);

    expect(batchOutputs(pair).batches).toEqual([[pair[0]], [pair[1]]]);
  });

  it('UPL-06 an output over 5 MB on its own is in no batch; the others are batched in order', () => {
    const a = plainOutput('a');
    const big = plainOutput('big', 'x'.repeat(5 * 1_048_576));
    const c = plainOutput('c');

    const { batches, tooLarge } = batchOutputs([a, big, c]);

    expect(tooLarge).toEqual(['big']);
    expect(batches.flat().map((o) => o.sessionId)).toEqual(['a', 'c']);
  });

  it('UPL-07 one output of exactly 5 MB is batched; one byte more is too large', () => {
    const exact = outputOfBytes('a', 5 * 1_048_576);
    expect(bodyBytes([exact])).toBe(5 * 1_048_576);
    expect(batchOutputs([exact])).toEqual({ batches: [[exact]], tooLarge: [] });

    const over = outputOfBytes('a', 5 * 1_048_576 + 1);
    expect(batchOutputs([over])).toEqual({ batches: [], tooLarge: ['a'] });
  });

  it('UPL-08 the limits are 100 outputs and 5 MB', () => {
    expect(MAX_BATCH_OUTPUTS).toBe(100);
    expect(MAX_BATCH_BYTES).toBe(5 * 1_048_576);
  });
});

describe('uploadPending', () => {
  it('UPL-10 nothing pending sends no request', async () => {
    const s = await server();
    const empty = await storeWith([]);
    expect(await uploadPending(empty, config(s))).toEqual({ uploaded: 0, notUploadable: [] });

    await empty.save(plainOutput('a'));
    await empty.markUploaded(s.url, ['a']);
    expect(await uploadPending(empty, config(s))).toEqual({ uploaded: 0, notUploadable: [] });

    expect(s.uploads).toEqual([]);
  });

  it('UPL-11 already-uploaded outputs are not sent; the rest are, with the token in the header', async () => {
    const s = await server();
    const store = await storeWith(['a', 'b', 'c'].map((id) => plainOutput(id)));
    await store.markUploaded(s.url, ['b']);

    const outcome = await uploadPending(store, config(s));

    expect(outcome).toEqual({ uploaded: 2, notUploadable: [] });
    expect(s.uploads).toHaveLength(1);
    const upload = s.uploads[0]!;
    expect(upload.method).toBe('POST');
    expect(upload.path).toBe('/api/uploads');
    expect(upload.query).toBe('');
    expect(upload.headers['content-type']).toBe('application/json');
    expect(upload.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(upload.body).toStrictEqual({ outputs: [plainOutput('a'), plainOutput('c')] });
    expect(await pendingIds(store, s)).toEqual([]);
    expect(s.violations).toEqual([]);
  });

  it('UPL-12 an output marked for another server is still sent', async () => {
    const s = await server();
    const store = await storeWith([plainOutput('a')]);
    await store.markUploaded('https://other.example', ['a']);

    const outcome = await uploadPending(store, config(s));

    expect(outcome).toEqual({ uploaded: 1, notUploadable: [] });
    expect(uploadedIds(s)).toEqual([['a']]);
    expect(s.violations).toEqual([]);
  });

  it.each([false, true])(
    'UPL-13 outputs pass the allowlist before upload (consent %s)',
    async (consent) => {
      const s = await server();
      const rulePath = join(home, 'proj', 'CLAUDE.md');
      const store = await storeWith([withExtraKeys(plantedOutput('p1', rulePath))]);

      const outcome = await uploadPending(store, config(s, consent));

      expect(outcome).toEqual({ uploaded: 1, notUploadable: [] });
      expect(s.uploads).toHaveLength(1);
      const raw = s.uploads[0]!.raw;
      expect(raw).not.toContain(home);
      expect(raw).not.toContain(`${PLANTED}-extra`);
      expect(raw).not.toContain('"extra"');
      expect(raw).toContain('"~/proj/CLAUDE.md"');
      if (consent) {
        for (const field of [
          'quote',
          'reason',
          'cause',
          'suggestion.change',
          'suggestion.reason',
        ]) {
          expect(raw).toContain(`${PLANTED}-${field}-skill`);
          expect(raw).toContain(`${PLANTED}-${field}-instruction`);
        }
      } else {
        expect(raw).not.toContain(PLANTED);
      }
      expect(s.violations).toEqual([]);
    },
  );

  it('UPL-14 the token is in no URL and no body', async () => {
    const s = await server();
    const store = await storeWith(ids(101).map((id) => plainOutput(id)));

    await uploadPending(store, config(s));

    expect(s.uploads.length).toBeGreaterThan(0);
    for (const upload of s.uploads) {
      expect(upload.path + upload.query).not.toContain(TOKEN);
      expect(upload.raw).not.toContain(TOKEN);
      expect(upload.headers.authorization).toBe(`Bearer ${TOKEN}`);
    }
  });

  it('UPL-15 what is marked follows the answer', async () => {
    const s = await server();
    s.onUpload = () => ({
      status: 200,
      body: JSON.stringify({ stored: ['a'], alreadyStored: ['b', 'zzz'] }),
    });
    const store = await storeWith(['a', 'b', 'c'].map((id) => plainOutput(id)));

    const outcome = await uploadPending(store, config(s));

    expect(outcome).toEqual({ uploaded: 1, notUploadable: [] });
    expect(await pendingIds(store, s)).toEqual(['c']);
    expect(markedIds(s.url)).toEqual(['a', 'b']);
  });

  it('UPL-16 101 pending outputs go in two requests of 100 and 1, by Session id', async () => {
    const s = await server();
    const all = ids(101);
    const store = await storeWith([...all].reverse().map((id) => plainOutput(id)));

    const outcome = await uploadPending(store, config(s));

    expect(uploadedIds(s)).toEqual([all.slice(0, 100), all.slice(100)]);
    expect(outcome).toEqual({ uploaded: 101, notUploadable: [] });
    expect(await pendingIds(store, s)).toEqual([]);
  });

  it('UPL-17 a pending set over 5 MB goes in several requests of at most 5 MB', async () => {
    const s = await server();
    const outputs = ids(12).map((id) => largeOutput(id, 500));
    expect(bodyBytes(outputs)).toBeGreaterThan(MAX_BATCH_BYTES);
    const store = await storeWith(outputs);

    const outcome = await uploadPending(store, config(s, true));

    expect(s.uploads.length).toBeGreaterThan(1);
    for (const upload of s.uploads) expect(upload.bytes).toBeLessThanOrEqual(MAX_BATCH_BYTES);
    expect(uploadedIds(s).flat()).toEqual(ids(12));
    expect(outcome).toEqual({ uploaded: 12, notUploadable: [] });
    expect(await pendingIds(store, s)).toEqual([]);
    expect(s.violations).toEqual([]);
  });
});

describe('uploadPending failures', () => {
  it('UPL-18 401 stops with token refused; earlier batches stay marked', async () => {
    const s = await server();
    let n = 0;
    s.onUpload = (upload) => (n++ === 0 ? storeAll(upload) : { status: 401 });
    const all = ids(101);
    const store = await storeWith(all.map((id) => plainOutput(id)));

    const outcome = await uploadPending(store, config(s));

    expect(outcome.error).toBe('Upload failed: token refused');
    expect(s.uploads).toHaveLength(2);
    expect(await pendingIds(store, s)).toEqual([all[100]]);
  });

  it.each([500, 413])('UPL-19 HTTP %i stops with its status; nothing marked', async (status) => {
    const s = await server();
    s.onUpload = () => ({ status });
    const store = await storeWith(['a', 'b'].map((id) => plainOutput(id)));

    const outcome = await uploadPending(store, config(s));

    expect(outcome.error).toBe(`Upload failed (HTTP ${status})`);
    expect(s.uploads).toHaveLength(1);
    expect(await pendingIds(store, s)).toEqual(['a', 'b']);
  });

  it.each([
    ['not JSON', 'not json'],
    ['{}', '{}'],
    ['stored a string', JSON.stringify({ stored: 'a', alreadyStored: [] })],
    ['stored a number', JSON.stringify({ stored: [1], alreadyStored: [] })],
    ['no alreadyStored', JSON.stringify({ stored: [] })],
  ])('UPL-20 200 with an unexpected body (%s) is an unexpected answer', async (_name, body) => {
    const s = await server();
    s.onUpload = () => ({ status: 200, body });
    const store = await storeWith(['a', 'b'].map((id) => plainOutput(id)));

    const outcome = await uploadPending(store, config(s));

    expect(outcome.error).toBe('Upload failed: unexpected answer');
    expect(await pendingIds(store, s)).toEqual(['a', 'b']);
  });

  it('UPL-21 a closed port is server not reachable; nothing marked', async () => {
    // close() frees the port; the OS is unlikely to hand a freed ephemeral port out again
    // this soon, so the call meets a refused connection.
    const s = await startFakeServer();
    await s.close();
    const store = await storeWith([plainOutput('a')]);

    const outcome = await uploadPending(store, config(s));

    expect(outcome.error).toBe('Upload failed: server not reachable');
    expect(await pendingIds(store, s)).toEqual(['a']);
  });

  it('UPL-21 a socket destroyed during the request is server not reachable; nothing marked', async () => {
    const s = await server();
    s.onUpload = () => 'destroy';
    const store = await storeWith([plainOutput('a')]);

    const outcome = await uploadPending(store, config(s));

    expect(outcome.error).toBe('Upload failed: server not reachable');
    expect(await pendingIds(store, s)).toEqual(['a']);
  });

  it('UPL-22 a redirect is not followed and the token never reaches the other server', async () => {
    const s = await server();
    const other = await server();
    s.onUpload = () => ({ status: 302, headers: { location: `${other.url}/api/uploads` } });
    const store = await storeWith([plainOutput('a')]);

    const outcome = await uploadPending(store, config(s));

    expect(outcome.error).toBe('Upload failed: server not reachable');
    expect(other.uploads).toEqual([]);
    expect(other.otherRequests).toEqual([]);
    expect(await pendingIds(store, s)).toEqual(['a']);
  });
});

describe('uploadPending: outputs that can never be uploaded', () => {
  it('UPL-23 an output over 5 MB on its own is never sent and stays unmarked', async () => {
    const s = await server();
    const big = plainOutput('big', 'x'.repeat(5 * 1_048_576 + 10));
    const store = await storeWith([plainOutput('a'), big, plainOutput('c')]);

    const outcome = await uploadPending(store, config(s));

    expect(outcome).toEqual({ uploaded: 2, notUploadable: ['big'] });
    expect(outcome.error).toBeUndefined();
    expect(uploadedIds(s).flat()).toEqual(['a', 'c']);
    expect(await pendingIds(store, s)).toEqual(['big']);
    expect(s.violations).toEqual([]);
  });

  it('UPL-24 a 400 is pinned to one output by retrying one by one', async () => {
    const s = await server();
    s.onUpload = refuse('b');
    const store = await storeWith(['a', 'b', 'c'].map((id) => plainOutput(id)));

    const outcome = await uploadPending(store, config(s));

    expect(uploadedIds(s)).toEqual([['a', 'b', 'c'], ['a'], ['b'], ['c']]);
    expect(outcome).toEqual({ uploaded: 2, notUploadable: ['b'] });
    expect(outcome.error).toBeUndefined();
    expect(await pendingIds(store, s)).toEqual(['b']);
  });

  it('UPL-25 a 401 during the one-by-one retry stops', async () => {
    const s = await server();
    s.onUpload = (upload) => (upload.ids.length > 1 ? { status: 400 } : { status: 401 });
    const store = await storeWith(['a', 'b', 'c'].map((id) => plainOutput(id)));

    const outcome = await uploadPending(store, config(s));

    expect(outcome.error).toBe('Upload failed: token refused');
    expect(uploadedIds(s)).toEqual([['a', 'b', 'c'], ['a']]);
    expect(await pendingIds(store, s)).toEqual(['a', 'b', 'c']);
  });

  it('UPL-26 a batch of one answered 400 is skipped directly', async () => {
    const s = await server();
    s.onUpload = () => ({ status: 400 });
    const store = await storeWith([plainOutput('a')]);

    const outcome = await uploadPending(store, config(s));

    expect(s.uploads).toHaveLength(1);
    expect(outcome).toEqual({ uploaded: 0, notUploadable: ['a'] });
    expect(outcome.error).toBeUndefined();
    expect(await pendingIds(store, s)).toEqual(['a']);
  });

  it.each([400, 401, 500])('UPL-27 the server message of a %i is never kept', async (status) => {
    const s = await server();
    s.onUpload = () => ({
      status,
      body: JSON.stringify({ error: ERROR_MARKER, code: ERROR_MARKER }),
    });
    const store = await storeWith([plainOutput('a')]);

    const outcome = await uploadPending(store, config(s));

    expect(s.uploads).toHaveLength(1);
    expect(JSON.stringify(outcome)).not.toContain(ERROR_MARKER);
    expect(status === 400 ? outcome.notUploadable : outcome.error).toBeTruthy();
  });
});

describe('uploadPending: local store errors', () => {
  it('UPL-28 a corrupt row is a local store error and sends nothing', async () => {
    const s = await server();
    const store = await storeWith([plainOutput('a')]);
    const db = new DatabaseSync(dbPath);
    try {
      db.prepare('UPDATE grade_outputs SET output = ? WHERE session_id = ?').run('not json', 'a');
    } finally {
      db.close();
    }

    const outcome = await uploadPending(store, config(s));

    expect(outcome.error).toBe('Upload failed: local store error');
    expect(s.uploads).toEqual([]);
  });

  it('UPL-28 markUploaded rejecting after a 200 is a local store error and stops', async () => {
    const s = await server();
    const store = await storeWith(ids(101).map((id) => plainOutput(id)));
    const broken: SqliteStorage = {
      ...store,
      markUploaded: async () => {
        throw new Error(ERROR_MARKER);
      },
    };

    const outcome = await uploadPending(broken, config(s));

    expect(outcome.error).toBe('Upload failed: local store error');
    expect(s.uploads).toHaveLength(1);
    expect(JSON.stringify(outcome)).not.toContain(ERROR_MARKER);
  });
});

describe('uploadPending: skipped outputs stay pending', () => {
  it('UPL-29 an output over 5 MB is tried and skipped again; marked ones are not resent', async () => {
    const s = await server();
    const big = plainOutput('big', 'x'.repeat(5 * 1_048_576 + 10));
    const store = await storeWith([plainOutput('a'), big, plainOutput('c')]);
    await uploadPending(store, config(s));
    const requests = s.uploads.length;

    const second = await uploadPending(store, config(s));

    expect(await pendingIds(store, s)).toEqual(['big']);
    expect(second).toEqual({ uploaded: 0, notUploadable: ['big'] });
    expect(s.uploads).toHaveLength(requests);
  });

  it('UPL-29 an output refused with 400 is tried and skipped again; marked ones are not resent', async () => {
    const s = await server();
    s.onUpload = refuse('b');
    const store = await storeWith(['a', 'b', 'c'].map((id) => plainOutput(id)));
    await uploadPending(store, config(s));
    const requests = s.uploads.length;

    const second = await uploadPending(store, config(s));

    expect(await pendingIds(store, s)).toEqual(['b']);
    expect(second).toEqual({ uploaded: 0, notUploadable: ['b'] });
    expect(uploadedIds(s).slice(requests)).toEqual([['b']]);
  });
});
