import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import { NextRequest, NextResponse } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock, MockInstance } from 'vitest';
import type { WebSocket } from 'ws';
import type { ErrorBody, GradingRequest, Runtime, Upload, User } from '../api.ts';
import { LOGIN_COOKIE } from '../login-check.ts';
import { register } from './auth.ts';
import { closeDb, query } from './db.ts';
import { listGradingRequests } from './grading-requests.ts';
import {
  createRuntime,
  listRuntimes,
  openSocket,
  requireRuntime,
  revokeRuntime,
  runtimeSockets,
} from './runtimes.ts';
import type { RuntimeAuth, RuntimeSocket } from './runtimes.ts';
import { TEST_DATABASE_URL, usePostgres } from './test-db.ts';
import { listUploads } from './uploads.ts';

const BASE = 'http://localhost/api';
const VALID_PASSWORD = 'valid-password';
const MAX_BODY_BYTES = 1_048_576;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOKEN_RE = /^ssr_[A-Za-z0-9_-]{43}$/;
const INVALID_TOKEN_BODY: ErrorBody = {
  error: { code: 'unauthorized', message: 'Not a valid Runtime token' },
};
const INTERNAL_BODY: ErrorBody = { error: { code: 'internal', message: 'Internal error' } };
const NO_SUCH_RUNTIME_BODY: ErrorBody = {
  error: { code: 'not_found', message: 'No such Runtime' },
};

let info: MockInstance<typeof console.info>;
let warn: MockInstance<typeof console.warn>;
let error: MockInstance<typeof console.error>;

beforeEach(() => {
  vi.stubEnv('AUTH_SECRET', randomBytes(32).toString('base64url'));
  info = vi.spyOn(console, 'info').mockImplementation(() => {});
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// Every registry entry a test added is removed, also when the registry throws (the stub).
const addedEntries: string[] = [];

afterEach(() => {
  for (const id of addedEntries.splice(0)) {
    try {
      runtimeSockets().delete(id);
    } catch {
      // Nothing was added.
    }
  }
});

// --- Helpers ---

/** 43 base64url characters: the part of a well-formed token after `ssr_`. */
function tokenBody(): string {
  return randomBytes(32).toString('base64url');
}

function wellFormedToken(): string {
  return `ssr_${tokenBody()}`;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

interface Auth {
  cookie?: string;
  authorization?: string;
}

function headersOf({ cookie, authorization }: Auth): Record<string, string> {
  const headers: Record<string, string> = {};
  if (cookie !== undefined) headers.cookie = `${LOGIN_COOKIE}=${cookie}`;
  if (authorization !== undefined) headers.authorization = authorization;
  return headers;
}

function get(path: string, auth: Auth = {}): NextRequest {
  return new NextRequest(`${BASE}/${path}`, { method: 'GET', headers: headersOf(auth) });
}

function del(path: string, auth: Auth = {}): NextRequest {
  return new NextRequest(`${BASE}/${path}`, { method: 'DELETE', headers: headersOf(auth) });
}

function postJson(
  path: string,
  body: string,
  auth: Auth = {},
  headers: Record<string, string> = {},
): NextRequest {
  return new NextRequest(`${BASE}/${path}`, {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json', ...headersOf(auth), ...headers },
  });
}

function bearer(token: string): NextRequest {
  return get('uploads', { authorization: `Bearer ${token}` });
}

/** Every argument of every call of a spy, as console would print it, in one string. */
function logged(spy: MockInstance): string {
  return spy.mock.calls
    .flat()
    .map((arg) => inspect(arg, { depth: null }))
    .join('\n');
}

function allLogs(): string {
  return [logged(info), logged(warn), logged(error)].join('\n');
}

async function expectError(
  response: NextResponse,
  status: number,
  code: string,
  field?: string,
): Promise<ErrorBody> {
  expect(response.status).toBe(status);
  const body = (await response.json()) as ErrorBody;
  expect(body).toEqual({ error: { code, message: expect.any(String) } });
  if (field !== undefined) expect(body.error.message).toContain(field);
  return body;
}

/** requireRuntime answered the one token 401. */
async function expectInvalidToken(result: RuntimeAuth | NextResponse): Promise<void> {
  expect(result).toBeInstanceOf(NextResponse);
  const response = result as NextResponse;
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual(INVALID_TOKEN_BODY);
}

// The WebSocket readyState values (CONNECTING, OPEN, CLOSING, CLOSED).
const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

interface StubEntry extends RuntimeSocket {
  close: Mock<(code?: number, reason?: string) => void>;
}

/** A registry entry whose socket is a stub with the given readyState. */
function stubEntry(readyState: number, onClose: () => void = () => {}): StubEntry {
  const close = vi.fn((code?: number, reason?: string) => {
    void code;
    void reason;
    onClose();
  });
  const socket = { readyState, OPEN, send: vi.fn(), close };
  return {
    socket: socket as unknown as WebSocket,
    sent: new Set<string>(),
    progress: new Map(),
    close,
  };
}

/** Puts `entry` into the registry under `id`; removed again in afterEach. */
function addEntry(id: string, entry: RuntimeSocket): void {
  addedEntries.push(id);
  runtimeSockets().set(id, entry);
}

// --- Unit (no DB) ---

describe('unit (no DB)', () => {
  beforeEach(async () => {
    vi.stubEnv('DATABASE_URL', '');
    await closeDb();
  });

  it('RT-U-01: no, an empty or an all-space Authorization header answers the token 401, no warning, no query', async () => {
    const requests = [
      get('uploads'),
      get('uploads', { authorization: '' }),
      get('uploads', { authorization: '   ' }),
    ];
    for (const request of requests) {
      warn.mockClear();
      await expectInvalidToken(await requireRuntime(request));
      expect(warn).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    }
  });

  it('RT-U-02: a malformed Authorization header answers the token 401 with one warning, no query', async () => {
    const body = tokenBody();
    const cases: [header: string, token: string][] = [
      [`bearer ssr_${body}`, `ssr_${body}`],
      [`Bearer  ssr_${body}`, `ssr_${body}`],
      [`Basic ssr_${body}`, `ssr_${body}`],
      [`Bearer ${body}`, body],
      [`Bearer xyz_${body}`, `xyz_${body}`],
      [`Bearer ssr_${body.slice(0, 42)}`, `ssr_${body.slice(0, 42)}`],
      [`Bearer ssr_${body}A`, `ssr_${body}A`],
      [`Bearer ssr_${body.slice(0, 42)}=`, `ssr_${body.slice(0, 42)}=`],
      [`Bearer ssr_${body.slice(0, 42)}+`, `ssr_${body.slice(0, 42)}+`],
      ['Bearer', ''], // no token to hide
    ];
    for (const [header, token] of cases) {
      warn.mockClear();
      await expectInvalidToken(await requireRuntime(get('uploads', { authorization: header })));
      expect(warn, header).toHaveBeenCalledTimes(1);
      if (token !== '') {
        expect(logged(warn), header).not.toContain(header);
        expect(logged(warn), header).not.toContain(token);
      }
      expect(error, header).not.toHaveBeenCalled();
    }
  });

  it('RT-U-03: a well-formed token with no database answers 500 internal and logs no token', async () => {
    const token = wellFormedToken();
    const result = await requireRuntime(bearer(token));
    expect(result).toBeInstanceOf(NextResponse);
    const response = result as NextResponse;
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual(INTERNAL_BODY);
    expect(error).toHaveBeenCalled();
    expect(error.mock.calls[0]?.[0]).toBe('runtimes: internal error');
    expect(allLogs()).not.toContain(token);
    expect(allLogs()).not.toContain(sha256(token));
  });

  it('RT-U-04: create, list and revoke with no login cookie answer 401, also with a Runtime token', async () => {
    for (const auth of [{}, { authorization: `Bearer ${wellFormedToken()}` }] as Auth[]) {
      const responses: [string, NextResponse][] = [
        [
          'createRuntime',
          await createRuntime(postJson('runtimes', JSON.stringify({ name: 'made-up' }), auth)),
        ],
        ['listRuntimes', await listRuntimes(get('runtimes', auth))],
        ['revokeRuntime', await revokeRuntime(del('runtimes/x', auth), randomUUID())],
      ];
      for (const [name, response] of responses) {
        expect(response.status, name).toBe(401);
        await expectError(response, 401, 'unauthorized');
      }
      expect(error).not.toHaveBeenCalled();
    }
  });

  it('RT-U-05: runtimeSockets answers one Map, shared with a fresh copy of the module', async () => {
    const sockets = runtimeSockets();
    expect(sockets).toBeInstanceOf(Map);
    expect(runtimeSockets()).toBe(sockets);
    vi.resetModules();
    const copy = await import('./runtimes.ts');
    expect(copy.runtimeSockets).not.toBe(runtimeSockets);
    expect(copy.runtimeSockets()).toBe(sockets);
  });

  it('RT-U-06: openSocket answers the entry only while its socket is OPEN', () => {
    const id = randomUUID();
    const open = stubEntry(OPEN);
    addEntry(id, open);
    expect(openSocket(id)).toBe(open);
    for (const state of [CONNECTING, CLOSING, CLOSED]) {
      addEntry(id, stubEntry(state));
      expect(openSocket(id), String(state)).toBeUndefined();
    }
    expect(openSocket(randomUUID())).toBeUndefined();
  });
});

// --- Integration (TEST_DATABASE_URL) ---

describe.skipIf(!TEST_DATABASE_URL)('against Postgres', { timeout: 20_000 }, () => {
  usePostgres();

  interface Account {
    user: User;
    cookie: string;
  }

  interface Created {
    runtime: Runtime;
    token: string;
  }

  interface RuntimeRow {
    id: string;
    user_id: string;
    name: string;
    token_hash: string;
    created_at: Date;
    last_upload_at: Date | null;
  }

  interface RequestRow {
    id: string;
    runtime_id: string | null;
    status: string;
    error: string | null;
    counts: unknown;
    finished_at: Date | null;
  }

  async function account(tag: string): Promise<Account> {
    const response = await register(
      postJson(
        'auth/register',
        JSON.stringify({ email: `${tag}-${randomUUID()}@example.com`, password: VALID_PASSWORD }),
      ),
    );
    expect(response.status).toBe(201);
    const cookie = response.cookies.get(LOGIN_COOKIE)?.value ?? '';
    const { user } = (await response.json()) as { user: User };
    return { user, cookie };
  }

  function create(cookie: string, body: unknown): Promise<NextResponse> {
    return createRuntime(postJson('runtimes', JSON.stringify(body), { cookie }));
  }

  async function created(cookie: string, name = 'made-up runtime'): Promise<Created> {
    const response = await create(cookie, { name });
    expect(response.status).toBe(201);
    return (await response.json()) as Created;
  }

  async function list(cookie: string): Promise<Runtime[]> {
    const response = await listRuntimes(get('runtimes', { cookie }));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { runtimes: Runtime[] };
    return body.runtimes;
  }

  function revoke(cookie: string, id: string): Promise<NextResponse> {
    return revokeRuntime(del(`runtimes/${id}`, { cookie }), id);
  }

  async function runtimeRows(userId: string): Promise<RuntimeRow[]> {
    return query<RuntimeRow>(
      'SELECT id, user_id, name, token_hash, created_at, last_upload_at FROM runtimes ' +
        'WHERE user_id = $1',
      [userId],
    );
  }

  async function runtimeRow(id: string): Promise<RuntimeRow | undefined> {
    const [row] = await query<RuntimeRow>(
      'SELECT id, user_id, name, token_hash, created_at, last_upload_at FROM runtimes WHERE id = $1',
      [id],
    );
    return row;
  }

  /**
   * Every column of the Runtime's row, read with SELECT * so a missing revoked_at column shows as
   * a missing value, not as a query error.
   */
  async function wholeRow(id: string): Promise<Record<string, unknown> | undefined> {
    const [row] = await query<Record<string, unknown>>('SELECT * FROM runtimes WHERE id = $1', [
      id,
    ]);
    return row;
  }

  /** The row is still there after a revoke: revoked_at set, the token hash replaced. */
  async function expectRevokedRow(id: string): Promise<Record<string, unknown> | undefined> {
    const row = await wholeRow(id);
    expect(row, 'the revoked Runtime’s row').toBeDefined();
    expect(row?.revoked_at).toBeInstanceOf(Date);
    expect(row?.token_hash).toBe(`revoked:${id}`);
    return row;
  }

  async function insertRequest(
    userId: string,
    runtimeId: string,
    status: string,
    extra: { counts?: unknown; error?: string; finished?: boolean } = {},
  ): Promise<string> {
    const id = randomUUID();
    await query(
      'INSERT INTO grading_requests ' +
        '(id, user_id, runtime_id, status, options, counts, error, created_at, finished_at) ' +
        "VALUES ($1, $2, $3, $4, $5, $6, $7, now(), CASE WHEN $8 THEN now() - interval '1 hour' END)",
      [
        id,
        userId,
        runtimeId,
        status,
        JSON.stringify({
          model: 'made-up-model',
          days: 7,
          skipChangedWithinMinutes: 30,
          limit: 20,
        }),
        extra.counts === undefined ? null : JSON.stringify(extra.counts),
        extra.error ?? null,
        extra.finished ?? false,
      ],
    );
    return id;
  }

  async function requestRow(id: string): Promise<RequestRow | undefined> {
    const [row] = await query<RequestRow>(
      'SELECT id, runtime_id, status, error, counts, finished_at FROM grading_requests WHERE id = $1',
      [id],
    );
    return row;
  }

  async function insertOutput(userId: string, runtimeId: string): Promise<string> {
    const sessionId = `rt-i-14-${randomUUID()}`;
    await query(
      'INSERT INTO grade_outputs (user_id, session_id, runtime_id, output, uploaded_at) ' +
        'VALUES ($1, $2, $3, $4, now())',
      [
        userId,
        sessionId,
        runtimeId,
        JSON.stringify({
          status: 'skipped',
          sessionId,
          reason: 'session_too_long',
          chars: 2,
          limit: 1,
        }),
      ],
    );
    return sessionId;
  }

  // Create

  it('RT-I-01: createRuntime answers 201 with exactly the Runtime and its token', async () => {
    const { cookie } = await account('rt-i-01');
    const response = await create(cookie, { name: 'made-up runtime' });
    expect(response.status).toBe(201);
    const body = (await response.json()) as Created;
    expect(Object.keys(body).sort()).toEqual(['runtime', 'token']);
    expect(body.runtime).toEqual({
      id: expect.stringMatching(UUID_RE),
      name: 'made-up runtime',
      online: false,
      createdAt: expect.any(String),
      lastUploadAt: null,
    });
    expect(new Date(body.runtime.createdAt).toISOString()).toBe(body.runtime.createdAt);
    expect(body.token).toMatch(TOKEN_RE);
  });

  it('RT-I-02: the row is the user’s, holds the trimmed name and only the SHA-256 of the token', async () => {
    const { user, cookie } = await account('rt-i-02');
    const { runtime, token } = await created(cookie, '  made-up runtime  ');
    const row = await runtimeRow(runtime.id);
    expect(row).toBeDefined();
    expect(row?.user_id).toBe(user.id);
    expect(row?.name).toBe('made-up runtime');
    expect(row?.token_hash).toBe(sha256(token));
    const [whole] = await query<{ text: string }>(
      'SELECT row_to_json(r)::text AS text FROM runtimes r WHERE id = $1',
      [runtime.id],
    );
    expect(whole?.text).toBeDefined();
    expect(whole?.text).not.toContain(token);
  });

  it('RT-I-03: two creates answer different ids and tokens', async () => {
    const { cookie } = await account('rt-i-03');
    const first = await created(cookie);
    const second = await created(cookie);
    expect(second.runtime.id).not.toBe(first.runtime.id);
    expect(second.token).not.toBe(first.token);
  });

  it('RT-I-04: names of 1 and 100 characters after trimming are accepted and stored trimmed', async () => {
    const { cookie } = await account('rt-i-04');
    const hundred = 'n'.repeat(100);
    for (const [name, stored] of [
      ['a', 'a'],
      [`  \t${hundred} \t `, hundred],
    ]) {
      const { runtime } = await created(cookie, name);
      expect(runtime.name).toBe(stored);
      expect((await runtimeRow(runtime.id))?.name).toBe(stored);
    }
  });

  it('RT-I-05: refused names answer 400 naming name and store no row', async () => {
    const { user, cookie } = await account('rt-i-05');
    const bodies: unknown[] = [
      { name: '' },
      { name: '   ' },
      { name: `  ${'n'.repeat(101)}  ` },
      { name: 'made-up\u0000runtime' },
      { name: 42 },
      { name: null },
      { name: ['made-up'] },
      {},
    ];
    for (const body of bodies) {
      await expectError(await create(cookie, body), 400, 'bad_request', 'name');
    }
    expect(await runtimeRows(user.id)).toEqual([]);
  });

  it('RT-I-21: names with a control or format character answer 400 naming name and store no row', async () => {
    const { user, cookie } = await account('rt-i-21');
    for (const name of [
      'made-up\u001b[31m',
      'made-up\u200eruntime',
      'made-up\u202eruntime',
      'made-up\truntime',
      'made-up\u007f',
    ]) {
      await expectError(await create(cookie, { name }), 400, 'bad_request', 'name');
    }
    expect(await runtimeRows(user.id)).toEqual([]);
  });

  it('RT-I-06: other body keys are ignored; the given token does not authenticate', async () => {
    const { user, cookie } = await account('rt-i-06');
    const other = await account('rt-i-06-other');
    const givenToken = wellFormedToken();
    const givenId = randomUUID();
    const response = await create(cookie, {
      name: 'made-up runtime',
      token: givenToken,
      tokenHash: sha256(givenToken),
      userId: other.user.id,
      id: givenId,
    });
    expect(response.status).toBe(201);
    const { runtime, token } = (await response.json()) as Created;
    expect(runtime.id).not.toBe(givenId);
    expect(token).not.toBe(givenToken);
    const row = await runtimeRow(runtime.id);
    expect(row?.user_id).toBe(user.id);
    expect(row?.token_hash).toBe(sha256(token));
    expect(await runtimeRows(other.user.id)).toEqual([]);
    await expectInvalidToken(await requireRuntime(bearer(givenToken)));
  });

  it('RT-I-07: a create body not sent as JSON, or not a JSON object, answers 400 naming body', async () => {
    const { user, cookie } = await account('rt-i-07');
    for (const contentType of ['text/plain', undefined]) {
      // A byte body, so no content-type is added when none is given.
      const request = new NextRequest(`${BASE}/runtimes`, {
        method: 'POST',
        body: new TextEncoder().encode(JSON.stringify({ name: 'made-up runtime' })),
        headers: {
          ...headersOf({ cookie }),
          ...(contentType === undefined ? {} : { 'content-type': contentType }),
        },
      });
      expect(request.headers.get('content-type')).toBe(contentType ?? null);
      await expectError(await createRuntime(request), 400, 'bad_request', 'body');
    }
    for (const text of ['null', '[]', '"made-up runtime"']) {
      const response = await createRuntime(postJson('runtimes', text, { cookie }));
      await expectError(response, 400, 'bad_request', 'body');
    }
    expect(await runtimeRows(user.id)).toEqual([]);
  });

  it('RT-I-08: a create body with a content-length over 1 MB answers 413 naming 1 MB', async () => {
    const { user, cookie } = await account('rt-i-08');
    const response = await createRuntime(
      postJson(
        'runtimes',
        JSON.stringify({ name: 'made-up runtime' }),
        { cookie },
        { 'content-length': String(MAX_BODY_BYTES + 1) },
      ),
    );
    const body = await expectError(response, 413, 'payload_too_large');
    expect(body.error.message).toContain('1 MB');
    expect(await runtimeRows(user.id)).toEqual([]);
  });

  // List

  it('RT-I-09: listRuntimes answers newest first, ties by id descending', async () => {
    const { user, cookie } = await account('rt-i-09');
    const [low, high] = [randomUUID(), randomUUID()].sort();
    if (low === undefined || high === undefined) throw new Error('expected two ids');
    for (const id of [low, high]) {
      await query(
        'INSERT INTO runtimes (id, user_id, name, token_hash, created_at) ' +
          "VALUES ($1, $2, $3, $4, '2020-01-01T00:00:00Z')",
        [id, user.id, 'made-up old runtime', sha256(randomUUID())],
      );
    }
    const first = await created(cookie, 'made-up first');
    const second = await created(cookie, 'made-up second');
    const runtimes = await list(cookie);
    expect(runtimes.map((runtime) => runtime.id)).toEqual([
      second.runtime.id,
      first.runtime.id,
      high,
      low,
    ]);
    expect(runtimes[0]).toEqual(second.runtime);
  });

  it('RT-I-10: the list holds only the user’s Runtimes and no token or hash', async () => {
    const { cookie } = await account('rt-i-10');
    const other = await account('rt-i-10-other');
    const none = await account('rt-i-10-none');
    const mine = [await created(cookie), await created(cookie)];
    const theirs = await created(other.cookie);

    const response = await listRuntimes(get('runtimes', { cookie }));
    expect(response.status).toBe(200);
    const text = await response.text();
    const { runtimes } = JSON.parse(text) as { runtimes: Runtime[] };
    expect(runtimes.map((runtime) => runtime.id).sort()).toEqual(
      mine.map(({ runtime }) => runtime.id).sort(),
    );
    for (const runtime of runtimes) {
      expect(Object.keys(runtime).sort()).toEqual([
        'createdAt',
        'id',
        'lastUploadAt',
        'name',
        'online',
      ]);
    }
    for (const { token } of [...mine, theirs]) {
      expect(text).not.toContain(token);
      expect(text).not.toContain(sha256(token));
    }
    expect(await list(none.cookie)).toEqual([]);
  });

  // Revoke

  it('RT-I-11: revoking one’s own Runtime answers 204; its row stays, revoked; its list item and token are gone', async () => {
    const { cookie } = await account('rt-i-11');
    const { runtime, token } = await created(cookie);
    const response = await revoke(cookie, runtime.id);
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    await expectRevokedRow(runtime.id);
    expect((await list(cookie)).map((item) => item.id)).not.toContain(runtime.id);
    await expectInvalidToken(await requireRuntime(bearer(token)));
  });

  it('RT-I-12: revoke fails the Runtime’s waiting and running requests', async () => {
    const { user, cookie } = await account('rt-i-12');
    const a = await created(cookie, 'made-up a');
    const b = await created(cookie, 'made-up b');
    const waiting = await insertRequest(user.id, a.runtime.id, 'waiting');
    const running = await insertRequest(user.id, b.runtime.id, 'running');
    expect((await revoke(cookie, a.runtime.id)).status).toBe(204);
    expect((await revoke(cookie, b.runtime.id)).status).toBe(204);
    for (const [id, runtimeId] of [
      [waiting, a.runtime.id],
      [running, b.runtime.id],
    ] as const) {
      const row = await requestRow(id);
      expect(row).toMatchObject({
        status: 'failed',
        error: 'Runtime revoked',
        runtime_id: runtimeId,
      });
      expect(row?.finished_at).toBeInstanceOf(Date);
    }
  });

  it('RT-I-13: revoke leaves closed requests and other Runtimes’ requests alone', async () => {
    const { user, cookie } = await account('rt-i-13');
    const other = await account('rt-i-13-other');
    const revoked = await created(cookie, 'made-up revoked');
    const kept = await created(cookie, 'made-up kept');
    const theirs = await created(other.cookie, 'made-up theirs');
    const counts = { graded: 2, skipped: 1, failed: 0, uploaded: 3 };
    const done = await insertRequest(user.id, revoked.runtime.id, 'done', {
      counts,
      finished: true,
    });
    const failed = await insertRequest(user.id, revoked.runtime.id, 'failed', {
      error: 'made-up error',
      finished: true,
    });
    const keptWaiting = await insertRequest(user.id, kept.runtime.id, 'waiting');
    const theirWaiting = await insertRequest(other.user.id, theirs.runtime.id, 'waiting');
    const before = new Map<string, RequestRow | undefined>();
    for (const id of [done, failed, keptWaiting, theirWaiting])
      before.set(id, await requestRow(id));

    expect((await revoke(cookie, revoked.runtime.id)).status).toBe(204);

    for (const id of [done, failed]) {
      expect(await requestRow(id)).toEqual(before.get(id));
      expect((await requestRow(id))?.runtime_id).toBe(revoked.runtime.id);
    }
    expect(await requestRow(done)).toMatchObject({ status: 'done', counts, error: null });
    expect(await requestRow(failed)).toMatchObject({ status: 'failed', error: 'made-up error' });
    for (const id of [keptWaiting, theirWaiting]) {
      expect(await requestRow(id)).toEqual(before.get(id));
    }
    expect(await requestRow(keptWaiting)).toMatchObject({
      status: 'waiting',
      runtime_id: kept.runtime.id,
      error: null,
      finished_at: null,
    });
  });

  it('RT-I-14: revoke keeps the outputs the Runtime uploaded, with runtime_id kept', async () => {
    const { user, cookie } = await account('rt-i-14');
    const revoked = await created(cookie, 'made-up revoked');
    const kept = await created(cookie, 'made-up kept');
    const revokedSessions = [
      await insertOutput(user.id, revoked.runtime.id),
      await insertOutput(user.id, revoked.runtime.id),
    ];
    const keptSession = await insertOutput(user.id, kept.runtime.id);

    expect((await revoke(cookie, revoked.runtime.id)).status).toBe(204);

    const rows = await query<{ session_id: string; runtime_id: string | null }>(
      'SELECT session_id, runtime_id FROM grade_outputs WHERE user_id = $1',
      [user.id],
    );
    const bySession = (x: { session_id: string }, y: { session_id: string }) =>
      x.session_id < y.session_id ? -1 : 1;
    expect(rows.sort(bySession)).toEqual(
      [
        ...revokedSessions.map((session_id) => ({ session_id, runtime_id: revoked.runtime.id })),
        { session_id: keptSession, runtime_id: kept.runtime.id },
      ].sort(bySession),
    );
  });

  it('RT-I-15: revoking another user’s Runtime answers 404 with one warning and changes nothing', async () => {
    const { cookie } = await account('rt-i-15');
    const other = await account('rt-i-15-other');
    const theirs = await created(other.cookie);
    const waiting = await insertRequest(other.user.id, theirs.runtime.id, 'waiting');
    const rowBefore = await wholeRow(theirs.runtime.id);
    const requestBefore = await requestRow(waiting);
    warn.mockClear();

    const response = await revoke(cookie, theirs.runtime.id);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(NO_SUCH_RUNTIME_BODY);
    expect(warn).toHaveBeenCalledTimes(1);

    expect(await wholeRow(theirs.runtime.id)).toEqual(rowBefore);
    expect(await requestRow(waiting)).toEqual(requestBefore);
    expect(await requireRuntime(bearer(theirs.token))).toEqual({
      id: theirs.runtime.id,
      userId: other.user.id,
    });
  });

  it('RT-I-16: an unknown uuid answers 404; revoking twice answers 204 then 404; and changes nothing', async () => {
    const { cookie } = await account('rt-i-16');
    const { runtime } = await created(cookie);
    const before = await wholeRow(runtime.id);
    expect(before?.revoked_at).toBeNull();
    const unknown = await revoke(cookie, randomUUID());
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual(NO_SUCH_RUNTIME_BODY);
    expect(await wholeRow(runtime.id)).toEqual(before);

    expect((await revoke(cookie, runtime.id)).status).toBe(204);
    const afterFirst = await wholeRow(runtime.id);
    expect(afterFirst?.revoked_at).toBeInstanceOf(Date);
    const again = await revoke(cookie, runtime.id);
    expect(again.status).toBe(404);
    expect(await again.json()).toEqual(NO_SUCH_RUNTIME_BODY);
    expect(await wholeRow(runtime.id)).toEqual(afterFirst);
  });

  it('RT-I-17: ids that are not a uuid answer 404, not 500, and change nothing', async () => {
    const { user, cookie } = await account('rt-i-17');
    const { runtime } = await created(cookie);
    const before = await wholeRow(runtime.id);
    for (const id of ['not-a-uuid', "' OR 1=1 --", `${runtime.id}0`, '']) {
      const response = await revoke(cookie, id);
      expect(response.status, id).toBe(404);
      expect(await response.json()).toEqual(NO_SUCH_RUNTIME_BODY);
    }
    expect(error).not.toHaveBeenCalled();
    expect((await runtimeRows(user.id)).map((row) => row.id)).toEqual([runtime.id]);
    const after = await wholeRow(runtime.id);
    expect(after).toEqual(before);
    expect(after?.revoked_at).toBeNull();
    expect(after?.token_hash).not.toMatch(/^revoked:/);
  });

  // requireRuntime

  it('RT-I-18: a valid token answers exactly the Runtime id and user id, with no warning', async () => {
    const { user, cookie } = await account('rt-i-18');
    const { runtime, token } = await created(cookie);
    warn.mockClear();
    expect(await requireRuntime(bearer(token))).toEqual({ id: runtime.id, userId: user.id });
    expect(warn).not.toHaveBeenCalled();
  });

  it('RT-I-19: an unknown and a revoked token answer the same 401, each with one warning', async () => {
    const { cookie } = await account('rt-i-19');
    const { runtime, token: revokedToken } = await created(cookie);
    expect((await revoke(cookie, runtime.id)).status).toBe(204);
    for (const token of [wellFormedToken(), revokedToken]) {
      warn.mockClear();
      await expectInvalidToken(await requireRuntime(bearer(token)));
      expect(warn).toHaveBeenCalledTimes(1);
      expect(logged(warn)).not.toContain(token);
      expect(logged(warn)).not.toContain(sha256(token));
    }
  });

  it('RT-I-20: logs and answers leak no token, hash or Authorization header', async () => {
    const { cookie } = await account('rt-i-20');
    const createResponse = await create(cookie, { name: 'made-up runtime' });
    expect(createResponse.status).toBe(201);
    const createText = await createResponse.text();
    const { runtime, token } = JSON.parse(createText) as Created;
    const second = await created(cookie, 'made-up second');
    expect(createText).toContain(token);

    const texts: string[] = [];
    texts.push(await (await listRuntimes(get('runtimes', { cookie }))).text());
    const valid = await requireRuntime(bearer(second.token));
    expect(valid).not.toBeInstanceOf(NextResponse);
    const revoked = await revoke(cookie, runtime.id);
    expect(revoked.status).toBe(204);
    texts.push(await revoked.text());
    const unknown = wellFormedToken();
    for (const failing of [token, unknown, `${token}x`]) {
      const result = await requireRuntime(bearer(failing));
      expect(result).toBeInstanceOf(NextResponse);
      texts.push(await (result as NextResponse).text());
    }

    const logs = allLogs();
    for (const hidden of [token, second.token, unknown]) {
      expect(logs).not.toContain(hidden);
      expect(logs).not.toContain(sha256(hidden));
      expect(logs).not.toContain(`Bearer ${hidden}`);
      for (const text of texts) {
        expect(text).not.toContain(hidden);
        expect(text).not.toContain(sha256(hidden));
      }
    }
  });

  // Online and revoke with an open socket

  it('RT-I-21: online comes from the registry: true only for an OPEN entry of the Runtime', async () => {
    const { cookie } = await account('rt-i-21');
    const other = await account('rt-i-21-other');
    const open = await created(cookie, 'made-up open');
    const closed = await created(cookie, 'made-up closed');
    const none = await created(cookie, 'made-up none');
    const theirs = await created(other.cookie, 'made-up theirs');
    addEntry(open.runtime.id, stubEntry(OPEN));
    addEntry(closed.runtime.id, stubEntry(CLOSED));
    addEntry(theirs.runtime.id, stubEntry(OPEN));

    const runtimes = await list(cookie);
    expect(
      runtimes.map(({ id, online }) => ({ id, online })).sort((x, y) => (x.id < y.id ? -1 : 1)),
    ).toEqual(
      [
        { id: open.runtime.id, online: true },
        { id: closed.runtime.id, online: false },
        { id: none.runtime.id, online: false },
      ].sort((x, y) => (x.id < y.id ? -1 : 1)),
    );
    expect(await list(other.cookie)).toEqual([{ ...theirs.runtime, online: true }]);
  });

  it('RT-I-22: revoke closes the open socket with 4401 after its requests are failed', async () => {
    const { user, cookie } = await account('rt-i-22');
    const { runtime } = await created(cookie);
    const waiting = await insertRequest(user.id, runtime.id, 'waiting');
    let seen: Promise<{ status: string; error: string | null }[]> | undefined;
    const entry = stubEntry(OPEN, () => {
      seen = query<{ status: string; error: string | null }>(
        'SELECT status, error FROM grading_requests WHERE id = $1',
        [waiting],
      );
    });
    addEntry(runtime.id, entry);

    const response = await revoke(cookie, runtime.id);
    expect(response.status).toBe(204);
    expect(entry.close).toHaveBeenCalledTimes(1);
    expect(entry.close.mock.calls[0]?.[0]).toBe(4401);
    expect(await seen).toEqual([{ status: 'failed', error: 'Runtime revoked' }]);

    const without = await created(cookie, 'made-up without socket');
    expect((await revoke(cookie, without.runtime.id)).status).toBe(204);
  });

  it('RT-I-23: revoking another user’s Runtime with an open socket answers 404 and closes nothing', async () => {
    const { cookie } = await account('rt-i-23');
    const other = await account('rt-i-23-other');
    const theirs = await created(other.cookie);
    const entry = stubEntry(OPEN);
    addEntry(theirs.runtime.id, entry);

    const response = await revoke(cookie, theirs.runtime.id);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(NO_SUCH_RUNTIME_BODY);
    expect(entry.close).not.toHaveBeenCalled();
    expect(await list(other.cookie)).toEqual([{ ...theirs.runtime, online: true }]);
  });

  // Soft delete (#127)

  it('RT-I-24: revoke keeps the row with revoked_at and a revoked: hash; a second revoke answers 404 and changes nothing', async () => {
    const { user, cookie } = await account('rt-i-24');
    const { runtime, token } = await created(cookie, 'made-up kept name');
    expect((await revoke(cookie, runtime.id)).status).toBe(204);
    const row = await expectRevokedRow(runtime.id);
    expect(row).toMatchObject({ id: runtime.id, user_id: user.id, name: 'made-up kept name' });
    expect(row?.token_hash).not.toBe(sha256(token));

    warn.mockClear();
    const again = await revoke(cookie, runtime.id);
    expect(again.status).toBe(404);
    expect(await again.json()).toEqual(NO_SUCH_RUNTIME_BODY);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(await wholeRow(runtime.id)).toEqual(row);
  });

  it('RT-I-26: the lists leave a revoked Runtime out, the Upload history names it revoked, its rows keep runtime_id', async () => {
    const { user, cookie } = await account('rt-i-26');
    const revoked = await created(cookie, 'made-up revoked');
    const kept = await created(cookie, 'made-up kept');
    const request = await insertRequest(user.id, revoked.runtime.id, 'waiting');
    const sessionId = await insertOutput(user.id, revoked.runtime.id);
    const keptSession = await insertOutput(user.id, kept.runtime.id);
    expect((await revoke(cookie, revoked.runtime.id)).status).toBe(204);

    expect((await list(cookie)).map((item) => item.id)).toEqual([kept.runtime.id]);

    const requestsResponse = await listGradingRequests(get('grading-requests', { cookie }));
    expect(requestsResponse.status).toBe(200);
    const { requests } = (await requestsResponse.json()) as { requests: GradingRequest[] };
    expect(requests.map(({ id, runtimeId }) => ({ id, runtimeId }))).toEqual([
      { id: request, runtimeId: null },
    ]);

    const uploadsResponse = await listUploads(get('uploads', { cookie }));
    expect(uploadsResponse.status).toBe(200);
    const { uploads } = (await uploadsResponse.json()) as { uploads: Upload[] };
    const names = new Map(
      uploads.map((item) => [item.sessionId, [item.runtimeName, item.runtimeRevoked]]),
    );
    expect(names).toEqual(
      new Map([
        [sessionId, ['made-up revoked', true]],
        [keptSession, ['made-up kept', false]],
      ]),
    );

    expect((await requestRow(request))?.runtime_id).toBe(revoked.runtime.id);
    const [output] = await query<{ runtime_id: string | null }>(
      'SELECT runtime_id FROM grade_outputs WHERE user_id = $1 AND session_id = $2',
      [user.id, sessionId],
    );
    expect(output?.runtime_id).toBe(revoked.runtime.id);
  });

  it('RT-I-27: after a revoke, the lookup of code from before the view finds no row for the token', async () => {
    const { cookie } = await account('rt-i-27');
    const { runtime, token } = await created(cookie);
    expect((await revoke(cookie, runtime.id)).status).toBe(204);
    expect(await wholeRow(runtime.id), 'the revoked Runtime’s row').toBeDefined();
    // The token lookup as written before active_runtimes: it reads the base table.
    expect(
      await query('SELECT id, user_id FROM runtimes WHERE token_hash = $1', [sha256(token)]),
    ).toEqual([]);
  });
});
