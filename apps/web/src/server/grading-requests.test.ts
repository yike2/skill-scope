import { randomBytes, randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import { NextRequest, NextResponse } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock, MockInstance } from 'vitest';
import type { WebSocket } from 'ws';
import type { ErrorBody, GradingOptions, GradingRequest, Runtime, User } from '../api.ts';
import { LOGIN_COOKIE } from '../login-check.ts';
import { register } from './auth.ts';
import { closeDb, query } from './db.ts';
import {
  failOpenRequestsAtStartup,
  failRequests,
  listGradingRequests,
  markDone,
  markFailed,
  markStarted,
  startGradingRequest,
} from './grading-requests.ts';
import { checkGradingOptions } from '../grading-options.ts';
import { createRuntime, revokeRuntime, runtimeSockets } from './runtimes.ts';
import type { RuntimeSocket } from './runtimes.ts';
import {
  createThrowawayDatabase,
  TEST_DATABASE_URL,
  testDatabaseInCi,
  usePostgres,
} from './test-db.ts';
import type { ThrowawayDatabase } from './test-db.ts';

// Pass-through, so a test can act on or reject one statement.
vi.mock('./db.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./db.ts')>();
  return { ...original, query: vi.fn(original.query) };
});

const BASE = 'http://localhost/api';
const VALID_PASSWORD = 'valid-password';
const MB = 1_048_576;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MODEL = 'made-up-model';
const DEFAULTS: Required<GradingOptions> = {
  model: MODEL,
  days: 7,
  skipChangedWithinMinutes: 30,
  limit: 20,
};
const OPTION_KEYS = ['days', 'limit', 'model', 'skipChangedWithinMinutes'];
const REQUEST_KEYS = ['createdAt', 'finishedAt', 'id', 'options', 'runtimeId', 'status'];
const INTERNAL_BODY: ErrorBody = { error: { code: 'internal', message: 'Internal error' } };
const NO_SUCH_RUNTIME_BODY: ErrorBody = {
  error: { code: 'not_found', message: 'No such Runtime' },
};
// The WebSocket readyState values used by the stub entries.
const OPEN = 1;
const CLOSING = 2;

let info: MockInstance<typeof console.info>;
let warn: MockInstance<typeof console.warn>;
let error: MockInstance<typeof console.error>;

beforeEach(() => {
  vi.stubEnv('AUTH_SECRET', randomBytes(32).toString('base64url'));
  info = vi.spyOn(console, 'info').mockImplementation(() => {});
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
});

// Every registry entry a test added is removed, also when the registry throws (the stub).
const addedEntries: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  // Back to the pass-through, also when a test failed before its implementation was used.
  vi.mocked(query).mockReset();
  for (const id of addedEntries.splice(0)) {
    try {
      runtimeSockets().delete(id);
    } catch {
      // Nothing was added.
    }
  }
});

testDatabaseInCi('GR-CI-01');

// --- Helpers ---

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

function startText(
  runtimeId: string,
  body: string,
  auth: Auth,
  headers: Record<string, string> = {},
): Promise<NextResponse> {
  return startGradingRequest(
    postJson(`runtimes/${runtimeId}/grading-requests`, body, auth, headers),
    runtimeId,
  );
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

type SendCallback = (error?: Error) => void;

interface StubEntry extends RuntimeSocket {
  send: Mock<(data: string, ...rest: unknown[]) => void>;
}

/**
 * A registry entry whose socket is a stub: `send` records the text and calls its callback
 * (asynchronously, like ws) with `sendError`.
 */
function stubEntry(readyState = OPEN, sendError?: Error): StubEntry {
  const send = vi.fn((data: string, ...rest: unknown[]) => {
    void data;
    const callback = rest.find((arg): arg is SendCallback => typeof arg === 'function');
    setImmediate(() => callback?.(sendError));
  });
  const socket = { readyState, OPEN, send, close: vi.fn() };
  return {
    socket: socket as unknown as WebSocket,
    sent: new Set<string>(),
    progress: new Map(),
    send,
  };
}

/** Puts a stub entry into the registry under `runtimeId`; removed again in afterEach. */
function addEntry(runtimeId: string, readyState = OPEN, sendError?: Error): StubEntry {
  const entry = stubEntry(readyState, sendError);
  addedEntries.push(runtimeId);
  runtimeSockets().set(runtimeId, entry);
  return entry;
}

/** checkGradingOptions refused the body with a message naming `field` and not holding `hidden`. */
function expectRefused(body: Record<string, unknown>, field: string, hidden?: string): void {
  const label = inspect(body);
  const answer = checkGradingOptions(body);
  expect(typeof answer, label).toBe('string');
  expect(answer, label).toContain(field);
  if (hidden !== undefined) expect(answer, label).not.toContain(hidden);
}

const BAD_MODELS: [value: unknown, hidden?: string][] = [
  [null],
  [4242, '4242'],
  [['made-up-model'], 'made-up-model'],
  [''],
  ['-rf', '-rf'],
  ['.made-up', '.made-up'],
  ['_made-up', '_made-up'],
  [':made-up', ':made-up'],
  ['m'.repeat(101), 'm'.repeat(101)],
  ['made up', 'made up'],
  ['made/up', 'made/up'],
  ['made;up', 'made;up'],
  ['made$up', 'made$up'],
  ['made\nup', 'made\nup'],
  ['made\u0000up', 'made\u0000up'],
  ['madé-model', 'madé-model'],
];

const BAD_DAYS: [value: unknown, hidden?: string][] = [
  [0],
  [-1],
  [1.5, '1.5'],
  ['7'],
  [null],
  [true, 'true'],
  [2 ** 53, String(2 ** 53)],
  [Number.NaN, 'NaN'],
  [Number.POSITIVE_INFINITY, 'Infinity'],
  [[]],
];

const BAD_SKIPS: [value: unknown, hidden?: string][] = [
  [-1],
  [0.5, '0.5'],
  ['30'],
  [null],
  [false, 'false'],
  [2 ** 53, String(2 ** 53)],
];

const BAD_LIMITS: [value: unknown, hidden?: string][] = [
  [0],
  [-1],
  [1.5, '1.5'],
  ['20'],
  [null],
  [2 ** 53, String(2 ** 53)],
];

// --- Unit (no DB) ---

describe('unit (no DB)', () => {
  beforeEach(async () => {
    vi.stubEnv('DATABASE_URL', '');
    await closeDb();
  });

  // checkGradingOptions

  it('GR-U-01: only a model answers the four options with the defaults', () => {
    expect(checkGradingOptions({ model: MODEL })).toEqual(DEFAULTS);
  });

  it('GR-U-02: each number at its lower edge and at Number.MAX_SAFE_INTEGER is answered as given', () => {
    const lower = { model: MODEL, days: 1, skipChangedWithinMinutes: 0, limit: 1 };
    expect(checkGradingOptions(lower)).toEqual(lower);
    const max = Number.MAX_SAFE_INTEGER;
    for (const field of ['days', 'skipChangedWithinMinutes', 'limit']) {
      expect(checkGradingOptions({ model: MODEL, [field]: max }), field).toEqual({
        ...DEFAULTS,
        [field]: max,
      });
    }
  });

  it('GR-U-03: a model of 1 or 100 characters, using every allowed character, is accepted', () => {
    const models = [
      'a',
      '0',
      'm'.repeat(100),
      'claude-sonnet-4.5',
      'org:model_v1',
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-',
    ];
    for (const model of models) {
      expect(checkGradingOptions({ model }), model).toEqual({ ...DEFAULTS, model });
    }
  });

  it('GR-U-04: unknown keys are left out of the answer', () => {
    const body = JSON.parse(
      '{"model":"made-up-model","days":3,"path":"/etc","command":"rm","file":"x","extra":1,' +
        '"__proto__":{"polluted":true}}',
    ) as Record<string, unknown>;
    expect(Object.hasOwn(body, '__proto__')).toBe(true);
    const answer = checkGradingOptions(body);
    expect(typeof answer).toBe('object');
    expect(Object.keys(answer).sort()).toEqual(OPTION_KEYS);
    expect(answer).toEqual({ ...DEFAULTS, days: 3 });
  });

  it('GR-U-05: a refused model answers a message naming model, not the value', () => {
    for (const [value, hidden] of BAD_MODELS) expectRefused({ model: value }, 'model', hidden);
  });

  it('GR-U-06: a refused days answers a message naming days, not the value', () => {
    for (const [value, hidden] of BAD_DAYS)
      expectRefused({ model: MODEL, days: value }, 'days', hidden);
  });

  it('GR-U-07: a refused skipChangedWithinMinutes answers a message naming it', () => {
    for (const [value, hidden] of BAD_SKIPS) {
      expectRefused(
        { model: MODEL, skipChangedWithinMinutes: value },
        'skipChangedWithinMinutes',
        hidden,
      );
    }
  });

  it('GR-U-08: a refused limit answers a message naming limit', () => {
    for (const [value, hidden] of BAD_LIMITS) {
      expectRefused({ model: MODEL, limit: value }, 'limit', hidden);
    }
  });

  it('GR-U-09: checking stops at the first failing field: model, days, skipChangedWithinMinutes, limit', () => {
    const first = checkGradingOptions({ model: '-rf', limit: 0 });
    expect(first).toContain('model');
    expect(first).not.toContain('limit');
    const second = checkGradingOptions({ model: MODEL, days: 0, limit: 0 });
    expect(second).toContain('days');
    expect(second).not.toContain('limit');
    const third = checkGradingOptions({ model: MODEL, skipChangedWithinMinutes: -1, limit: 0 });
    expect(third).toContain('skipChangedWithinMinutes');
    expect(third).not.toContain('limit');
  });

  // Handlers

  it('GR-U-10: start and list with no login cookie answer 401, also with a Runtime token', async () => {
    const token = `ssr_${randomBytes(32).toString('base64url')}`;
    for (const auth of [{}, { authorization: `Bearer ${token}` }] as Auth[]) {
      const id = randomUUID();
      const responses: [string, NextResponse][] = [
        ['start', await startText(id, JSON.stringify({ model: MODEL }), auth)],
        ['start, body not JSON, id not a uuid', await startText('not-a-uuid', 'not json', auth)],
        ['list', await listGradingRequests(get('grading-requests', auth))],
      ];
      for (const [name, response] of responses) {
        expect(response.status, name).toBe(401);
        await expectError(response, 401, 'unauthorized');
      }
    }
    expect(error).not.toHaveBeenCalled();
  });

  it('GR-U-11: the status changes reject with the database error and log nothing', async () => {
    const runtimeId = randomUUID();
    const requestId = randomUUID();
    const calls: [string, () => Promise<unknown>][] = [
      ['markStarted', () => markStarted(runtimeId, requestId)],
      ['markDone', () => markDone(runtimeId, requestId, { graded: 1, skipped: 0, failed: 0 })],
      ['markFailed', () => markFailed(runtimeId, requestId, 'made-up failure')],
      ['failRequests', () => failRequests([requestId], 'Runtime disconnected')],
      ['failOpenRequestsAtStartup', () => failOpenRequestsAtStartup()],
    ];
    for (const [name, call] of calls) {
      await expect(call(), name).rejects.toThrow('DATABASE_URL is not set');
    }
    expect(info).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});

// --- Integration (TEST_DATABASE_URL) ---

interface Account {
  user: User;
  cookie: string;
}

interface Created {
  runtime: Runtime;
  token: string;
}

interface RequestRow {
  id: string;
  user_id: string;
  runtime_id: string | null;
  status: string;
  options: unknown;
  counts: unknown;
  error: string | null;
  created_at: Date;
  finished_at: Date | null;
}

interface Insert {
  options?: Required<GradingOptions>;
  counts?: unknown;
  error?: string;
  /** A timestamptz text; default now() minus `ago`. */
  createdAt?: string;
  /** An interval text subtracted from now() when no createdAt is given. */
  ago?: string;
  finished?: boolean;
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

async function created(cookie: string, name = 'made-up runtime'): Promise<Created> {
  const response = await createRuntime(postJson('runtimes', JSON.stringify({ name }), { cookie }));
  expect(response.status).toBe(201);
  return (await response.json()) as Created;
}

function start(cookie: string, runtimeId: string, body: unknown): Promise<NextResponse> {
  return startText(runtimeId, JSON.stringify(body), { cookie });
}

async function started(cookie: string, runtimeId: string, body: unknown = { model: MODEL }) {
  const response = await start(cookie, runtimeId, body);
  expect(response.status).toBe(202);
  return ((await response.json()) as { request: GradingRequest }).request;
}

async function list(cookie: string): Promise<GradingRequest[]> {
  const response = await listGradingRequests(get('grading-requests', { cookie }));
  expect(response.status).toBe(200);
  const body = (await response.json()) as { requests: GradingRequest[] };
  expect(Object.keys(body)).toEqual(['requests']);
  return body.requests;
}

async function insertRequest(
  userId: string,
  runtimeId: string,
  status: string,
  extra: Insert = {},
): Promise<string> {
  const id = randomUUID();
  await query(
    'INSERT INTO grading_requests ' +
      '(id, user_id, runtime_id, status, options, counts, error, created_at, finished_at) ' +
      'VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8::timestamptz, now() - $9::interval), ' +
      'CASE WHEN $10::boolean THEN now() END)',
    [
      id,
      userId,
      runtimeId,
      status,
      JSON.stringify(extra.options ?? DEFAULTS),
      extra.counts === undefined ? null : JSON.stringify(extra.counts),
      extra.error ?? null,
      extra.createdAt ?? null,
      extra.ago ?? '0 seconds',
      extra.finished ?? false,
    ],
  );
  return id;
}

const REQUEST_COLUMNS =
  'id, user_id, runtime_id, status, options, counts, error, created_at, finished_at';

async function requestRow(id: string): Promise<RequestRow | undefined> {
  const [row] = await query<RequestRow>(
    `SELECT ${REQUEST_COLUMNS} FROM grading_requests WHERE id = $1`,
    [id],
  );
  return row;
}

async function requestRows(userId: string): Promise<RequestRow[]> {
  return query<RequestRow>(
    `SELECT ${REQUEST_COLUMNS} FROM grading_requests WHERE user_id = $1 ORDER BY created_at, id`,
    [userId],
  );
}

/** The rows of `ids`, to compare before and after. */
async function snapshot(ids: string[]): Promise<Map<string, RequestRow | undefined>> {
  const rows = new Map<string, RequestRow | undefined>();
  for (const id of ids) rows.set(id, await requestRow(id));
  return rows;
}

async function expectUnchanged(before: Map<string, RequestRow | undefined>): Promise<void> {
  for (const [id, row] of before) expect(await requestRow(id), id).toEqual(row);
}

/** A Grader output of the Runtime, uploaded `offset` after the request's created_at. */
async function insertOutputAt(
  userId: string,
  runtimeId: string,
  requestId: string,
  offset: string,
): Promise<void> {
  const sessionId = `gr-i-21-${randomUUID()}`;
  await query(
    'INSERT INTO grade_outputs (user_id, session_id, runtime_id, output, uploaded_at) ' +
      'VALUES ($1, $2, $3, $4, ' +
      '(SELECT created_at FROM grading_requests WHERE id = $5) + $6::interval)',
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
      requestId,
      offset,
    ],
  );
}

function revoke(cookie: string, runtimeId: string): Promise<NextResponse> {
  return revokeRuntime(
    new NextRequest(`${BASE}/runtimes/${runtimeId}`, {
      method: 'DELETE',
      headers: headersOf({ cookie }),
    }),
    runtimeId,
  );
}

/**
 * The Runtime's row is still there with revoked_at set; read with SELECT * so a missing column
 * shows as a missing value, not as a query error.
 */
async function expectRevokedRow(runtimeId: string): Promise<void> {
  const [row] = await query<Record<string, unknown>>('SELECT * FROM runtimes WHERE id = $1', [
    runtimeId,
  ]);
  expect(row, 'the revoked Runtime’s row').toBeDefined();
  expect(row?.revoked_at).toBeInstanceOf(Date);
}

function expectIso(value: string | null | undefined): void {
  expect(typeof value).toBe('string');
  expect(new Date(value as string).toISOString()).toBe(value);
}

describe.skipIf(!TEST_DATABASE_URL)('against Postgres', { timeout: 20_000 }, () => {
  usePostgres();

  // Start

  it('GR-I-01: a start answers 202 with exactly the stored waiting request', async () => {
    const { user, cookie } = await account('gr-i-01');
    const { runtime } = await created(cookie);
    addEntry(runtime.id);
    info.mockClear();

    const response = await start(cookie, runtime.id, { model: MODEL });
    expect(response.status).toBe(202);
    const body = (await response.json()) as { request: GradingRequest };
    expect(Object.keys(body)).toEqual(['request']);
    const { request } = body;
    expect(Object.keys(request).sort()).toEqual(REQUEST_KEYS);
    expect(request).toEqual({
      id: expect.stringMatching(UUID_RE),
      runtimeId: runtime.id,
      status: 'waiting',
      options: DEFAULTS,
      createdAt: expect.any(String),
      finishedAt: null,
    });
    expectIso(request.createdAt);

    const row = await requestRow(request.id);
    expect(row).toEqual({
      id: request.id,
      user_id: user.id,
      runtime_id: runtime.id,
      status: 'waiting',
      options: DEFAULTS,
      counts: null,
      error: null,
      created_at: expect.any(Date),
      finished_at: null,
    });
    expect(row?.created_at.toISOString()).toBe(request.createdAt);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]?.[0]).toBe('grading-requests: started');
  });

  it('GR-I-02: the grade sent holds exactly type, requestId and the four checked options', async () => {
    const { cookie } = await account('gr-i-02');
    const plain = await created(cookie, 'made-up plain');
    const extra = await created(cookie, 'made-up extra');
    const plainEntry = addEntry(plain.runtime.id);
    const extraEntry = addEntry(extra.runtime.id);

    const cases: [StubEntry, string, unknown, Required<GradingOptions>][] = [
      [plainEntry, plain.runtime.id, { model: MODEL }, DEFAULTS],
      [
        extraEntry,
        extra.runtime.id,
        {
          model: MODEL,
          days: 3,
          path: '/made/up/path',
          command: 'made-up-command --flag',
          file: 'made-up-file.txt',
          cwd: '/made/up/cwd',
          extra: { nested: 'made-up-nested' },
        },
        { ...DEFAULTS, days: 3 },
      ],
    ];
    for (const [entry, runtimeId, body, options] of cases) {
      const request = await started(cookie, runtimeId, body);
      expect(entry.send).toHaveBeenCalledTimes(1);
      const text = entry.send.mock.calls[0]?.[0];
      expect(typeof text).toBe('string');
      const message = JSON.parse(text as string) as Record<string, unknown>;
      expect(Object.keys(message).sort()).toEqual(['options', 'requestId', 'type']);
      expect(message).toEqual({ type: 'grade', requestId: request.id, options });
      expect(Object.keys(message.options as object).sort()).toEqual(OPTION_KEYS);
      const row = await requestRow(request.id);
      expect(row?.options).toEqual(options);
      expect(Object.keys(row?.options as object).sort()).toEqual(OPTION_KEYS);
      for (const hidden of ['/made/up/path', 'made-up-command', 'made-up-file', 'made-up-nested']) {
        expect(text).not.toContain(hidden);
        expect(JSON.stringify(row?.options)).not.toContain(hidden);
      }
    }
  });

  it('GR-I-27: a start without a model stores and sends the three limits with no model key', async () => {
    const { cookie } = await account('gr-i-27');
    const { runtime } = await created(cookie);
    const entry = addEntry(runtime.id);
    const limits = { days: 3, skipChangedWithinMinutes: 30, limit: 20 };
    const limitKeys = ['days', 'limit', 'skipChangedWithinMinutes'];

    const request = await started(cookie, runtime.id, { days: 3 });

    expect(request.options).toEqual(limits);
    expect(Object.keys(request.options).sort()).toEqual(limitKeys);
    const row = await requestRow(request.id);
    expect(row?.options).toEqual(limits);
    expect(Object.keys(row?.options as object).sort()).toEqual(limitKeys);
    expect(entry.send).toHaveBeenCalledTimes(1);
    const message = JSON.parse(entry.send.mock.calls[0]?.[0] as string) as Record<string, unknown>;
    expect(message).toEqual({ type: 'grade', requestId: request.id, options: limits });
    expect(Object.keys(message.options as object).sort()).toEqual(limitKeys);
  });

  it('GR-I-03: each refused option answers 400 naming the field; nothing stored or sent', async () => {
    const { user, cookie } = await account('gr-i-03');
    const { runtime } = await created(cookie);
    const entry = addEntry(runtime.id);
    const bodies: [body: unknown, field: string, hidden?: string][] = [
      [{ model: null }, 'model'],
      [{ model: '' }, 'model'],
      [{ model: '-rf' }, 'model', '-rf'],
      [{ model: 'made;up' }, 'model', 'made;up'],
      [{ model: MODEL, days: 0 }, 'days'],
      [{ model: MODEL, days: 1.5 }, 'days', '1.5'],
      [{ model: MODEL, skipChangedWithinMinutes: -1 }, 'skipChangedWithinMinutes'],
      [{ model: MODEL, skipChangedWithinMinutes: null }, 'skipChangedWithinMinutes'],
      [{ model: MODEL, limit: '20' }, 'limit'],
      [{ model: MODEL, limit: 2 ** 53 }, 'limit', String(2 ** 53)],
    ];
    for (const [body, field, hidden] of bodies) {
      const answer = await expectError(
        await start(cookie, runtime.id, body),
        400,
        'bad_request',
        field,
      );
      if (hidden !== undefined) expect(answer.error.message).not.toContain(hidden);
    }
    expect(await requestRows(user.id)).toEqual([]);
    expect(entry.send).not.toHaveBeenCalled();
  });

  it('GR-I-04: the body rules of 1.2: JSON only, an object, at most 1 MB', async () => {
    const { user, cookie } = await account('gr-i-04');
    const { runtime } = await created(cookie);
    const entry = addEntry(runtime.id);
    for (const contentType of ['text/plain', undefined]) {
      // A byte body, so no content-type is added when none is given.
      const request = new NextRequest(`${BASE}/runtimes/${runtime.id}/grading-requests`, {
        method: 'POST',
        body: new TextEncoder().encode(JSON.stringify({ model: MODEL })),
        headers: {
          ...headersOf({ cookie }),
          ...(contentType === undefined ? {} : { 'content-type': contentType }),
        },
      });
      expect(request.headers.get('content-type')).toBe(contentType ?? null);
      await expectError(await startGradingRequest(request, runtime.id), 400, 'bad_request', 'body');
    }
    for (const text of ['not json', 'null', '[]', '"made-up-model"']) {
      await expectError(await startText(runtime.id, text, { cookie }), 400, 'bad_request', 'body');
    }
    const tooLarge = await expectError(
      await startText(
        runtime.id,
        JSON.stringify({ model: MODEL }),
        { cookie },
        { 'content-length': String(MB + 1) },
      ),
      413,
      'payload_too_large',
    );
    expect(tooLarge.error.message).toContain('1 MB');
    expect(await requestRows(user.id)).toEqual([]);
    expect(entry.send).not.toHaveBeenCalled();
  });

  it('GR-I-05: another user’s online Runtime answers 404 with one warning; nothing stored or sent', async () => {
    const me = await account('gr-i-05');
    const other = await account('gr-i-05-other');
    const theirs = await created(other.cookie);
    const entry = addEntry(theirs.runtime.id);
    warn.mockClear();

    const response = await start(me.cookie, theirs.runtime.id, { model: MODEL });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(NO_SUCH_RUNTIME_BODY);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toBe('grading-requests: start on an unknown Runtime');
    expect(logged(warn)).not.toContain(theirs.runtime.id);
    expect(await requestRows(me.user.id)).toEqual([]);
    expect(await requestRows(other.user.id)).toEqual([]);
    expect(entry.send).not.toHaveBeenCalled();
  });

  it('GR-I-06: an unknown uuid answers 404 with the same warning; nothing stored', async () => {
    const { user, cookie } = await account('gr-i-06');
    warn.mockClear();
    const response = await start(cookie, randomUUID(), { model: MODEL });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(NO_SUCH_RUNTIME_BODY);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toBe('grading-requests: start on an unknown Runtime');
    expect(await requestRows(user.id)).toEqual([]);
  });

  it('GR-I-07: ids that are not a uuid answer 404 with no query and no warning, before the body', async () => {
    const { user, cookie } = await account('gr-i-07');
    const { runtime } = await created(cookie);
    warn.mockClear();
    for (const id of ['not-a-uuid', "' OR 1=1 --", `${runtime.id}0`, '']) {
      for (const body of [JSON.stringify({ model: MODEL }), 'not json']) {
        const response = await startText(id, body, { cookie });
        expect(response.status, id).toBe(404);
        expect(await response.json()).toEqual(NO_SUCH_RUNTIME_BODY);
      }
    }
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(await requestRows(user.id)).toEqual([]);
  });

  it('GR-I-08: the body is checked before the Runtime', async () => {
    const { cookie } = await account('gr-i-08');
    const response = await start(cookie, randomUUID(), { model: MODEL, days: 0 });
    await expectError(response, 400, 'bad_request', 'days');
  });

  it('GR-I-09: a Runtime with no open socket answers 409 runtime_offline; nothing stored or sent', async () => {
    const { user, cookie } = await account('gr-i-09');
    const none = await created(cookie, 'made-up no entry');
    const closing = await created(cookie, 'made-up closing');
    const entry = addEntry(closing.runtime.id, CLOSING);
    for (const runtimeId of [none.runtime.id, closing.runtime.id]) {
      await expectError(await start(cookie, runtimeId, { model: MODEL }), 409, 'runtime_offline');
    }
    expect(await requestRows(user.id)).toEqual([]);
    expect(entry.send).not.toHaveBeenCalled();
  });

  it('GR-I-10: a waiting or running request blocks a start; done, failed and other Runtimes do not', async () => {
    const { user, cookie } = await account('gr-i-10');
    const waitingRuntime = await created(cookie, 'made-up waiting');
    const runningRuntime = await created(cookie, 'made-up running');
    const closedRuntime = await created(cookie, 'made-up closed');
    const otherRuntime = await created(cookie, 'made-up other');
    const waitingEntry = addEntry(waitingRuntime.runtime.id);
    const runningEntry = addEntry(runningRuntime.runtime.id);
    addEntry(closedRuntime.runtime.id);
    addEntry(otherRuntime.runtime.id);

    const first = await started(cookie, waitingRuntime.runtime.id);
    expect(first.status).toBe('waiting');
    await expectError(
      await start(cookie, waitingRuntime.runtime.id, { model: MODEL }),
      409,
      'run_in_progress',
    );
    expect(waitingEntry.send).toHaveBeenCalledTimes(1);

    await insertRequest(user.id, runningRuntime.runtime.id, 'running');
    await expectError(
      await start(cookie, runningRuntime.runtime.id, { model: MODEL }),
      409,
      'run_in_progress',
    );
    expect(runningEntry.send).not.toHaveBeenCalled();

    await insertRequest(user.id, closedRuntime.runtime.id, 'done', {
      counts: { graded: 1, skipped: 0, failed: 0, uploaded: 1 },
      finished: true,
    });
    await insertRequest(user.id, closedRuntime.runtime.id, 'failed', {
      error: 'made-up failure',
      finished: true,
    });
    expect((await started(cookie, closedRuntime.runtime.id)).status).toBe('waiting');
    expect((await started(cookie, otherRuntime.runtime.id)).status).toBe('waiting');

    const rows = await requestRows(user.id);
    expect(rows.filter((row) => row.runtime_id === waitingRuntime.runtime.id)).toHaveLength(1);
    expect(rows.filter((row) => row.runtime_id === runningRuntime.runtime.id)).toHaveLength(1);
  });

  it('GR-I-11: two starts at once: exactly one 202 and one 409 run_in_progress', async () => {
    const { user, cookie } = await account('gr-i-11');
    const { runtime } = await created(cookie);
    const entry = addEntry(runtime.id);
    const responses = await Promise.all([
      start(cookie, runtime.id, { model: MODEL }),
      start(cookie, runtime.id, { model: MODEL }),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([202, 409]);
    const refused = responses.find((response) => response.status === 409);
    if (refused === undefined) throw new Error('expected a 409');
    await expectError(refused, 409, 'run_in_progress');
    expect(error).not.toHaveBeenCalled();
    expect(await requestRows(user.id)).toHaveLength(1);
    expect(entry.send).toHaveBeenCalledTimes(1);
  });

  it('GR-I-12: a failing send answers 202 with the request failed, Runtime disconnected', async () => {
    const { cookie } = await account('gr-i-12');
    const { runtime } = await created(cookie);
    addEntry(runtime.id, OPEN, new Error('made-up send failure'));

    const request = await started(cookie, runtime.id);
    expect(Object.keys(request).sort()).toEqual([...REQUEST_KEYS, 'error'].sort());
    expect(request).toMatchObject({ status: 'failed', error: 'Runtime disconnected' });
    expectIso(request.finishedAt);
    const row = await requestRow(request.id);
    expect(row).toMatchObject({ status: 'failed', error: 'Runtime disconnected' });
    expect(row?.finished_at?.toISOString()).toBe(request.finishedAt);

    addEntry(runtime.id);
    expect((await started(cookie, runtime.id)).status).toBe('waiting');
  });

  it('GR-I-13: a Runtime revoked between the lookup and the insert answers 404, not 500', async () => {
    const { user, cookie } = await account('gr-i-13');
    const { runtime } = await created(cookie);
    const entry = addEntry(runtime.id);
    const actual = await vi.importActual<typeof import('./db.ts')>('./db.ts');
    let revoked = false;
    vi.mocked(query).mockImplementation((async (text: string, values?: unknown[]) => {
      if (!revoked && text.includes('INSERT INTO grading_requests')) {
        revoked = true;
        // The real revoke, so the row stays (soft delete) and only active_runtimes leaves it out.
        expect((await revoke(cookie, runtime.id)).status).toBe(204);
      }
      return actual.query(text, values);
    }) as typeof query);

    const response = await start(cookie, runtime.id, { model: MODEL });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(NO_SUCH_RUNTIME_BODY);
    vi.mocked(query).mockReset();
    expect(revoked).toBe(true);
    expect(await requestRows(user.id)).toEqual([]);
    expect(entry.send).not.toHaveBeenCalled();
    await expectRevokedRow(runtime.id);
  });

  it('GR-I-27: a start on a revoked Runtime answers 404; nothing stored or sent; its row stays', async () => {
    const { user, cookie } = await account('gr-i-27');
    const { runtime } = await created(cookie);
    expect((await revoke(cookie, runtime.id)).status).toBe(204);
    // A registry entry still there, so the answer cannot come from the Runtime being offline.
    const entry = addEntry(runtime.id);

    const response = await start(cookie, runtime.id, { model: MODEL });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(NO_SUCH_RUNTIME_BODY);
    expect(await requestRows(user.id)).toEqual([]);
    expect(entry.send).not.toHaveBeenCalled();
    await expectRevokedRow(runtime.id);
  });

  it('GR-I-28: a start on a live Runtime with no open request inserts one and answers 202 (regression guard)', async () => {
    const { user, cookie } = await account('gr-i-28');
    const { runtime } = await created(cookie);
    const entry = addEntry(runtime.id);

    const request = await started(cookie, runtime.id);
    expect(request).toMatchObject({ runtimeId: runtime.id, status: 'waiting' });
    const rows = await requestRows(user.id);
    expect(rows.map(({ id, runtime_id, status }) => ({ id, runtime_id, status }))).toEqual([
      { id: request.id, runtime_id: runtime.id, status: 'waiting' },
    ]);
    expect(entry.send).toHaveBeenCalledTimes(1);
  });

  it('GR-I-14: any other statement error during a start answers 500 internal and logs no detail', async () => {
    const { cookie } = await account('gr-i-14');
    const { runtime } = await created(cookie);
    const entry = addEntry(runtime.id);
    const sentinel = `made-up-sentinel-${randomUUID()}`;
    const failure = Object.assign(new Error('made-up statement failure'), {
      code: 'XX000',
      detail: `made-up detail ${sentinel}`,
    });
    const actual = await vi.importActual<typeof import('./db.ts')>('./db.ts');
    vi.mocked(query).mockImplementation((async (text: string, values?: unknown[]) => {
      if (text.includes('INSERT INTO grading_requests')) throw failure;
      return actual.query(text, values);
    }) as typeof query);
    error.mockClear();

    const response = await start(cookie, runtime.id, { model: MODEL });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual(INTERNAL_BODY);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]?.[0]).toBe('grading-requests: internal error');
    expect(allLogs()).not.toContain(sentinel);
    expect(entry.send).not.toHaveBeenCalled();
  });

  // List

  it('GR-I-15: the list answers the user’s 20 newest of 21, newest first, ties by id descending', async () => {
    const { user, cookie } = await account('gr-i-15');
    const { runtime } = await created(cookie);
    const oldestFirst: string[] = [];
    for (let i = 0; i < 19; i += 1) {
      oldestFirst.push(
        await insertRequest(user.id, runtime.id, 'failed', {
          error: 'made-up failure',
          createdAt: `2020-01-01T00:00:${String(i).padStart(2, '0')}.000Z`,
          finished: true,
        }),
      );
    }
    const tied: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      tied.push(
        await insertRequest(user.id, runtime.id, 'failed', {
          error: 'made-up failure',
          createdAt: '2020-01-01T00:01:00.000Z',
          finished: true,
        }),
      );
    }
    const [low, high] = tied.sort();
    if (low === undefined || high === undefined) throw new Error('expected two ids');

    const requests = await list(cookie);
    expect(requests.map((request) => request.id)).toEqual([
      high,
      low,
      ...oldestFirst.slice(1).reverse(),
    ]);
  });

  it('GR-I-16: each item maps its status: counts only when done, error only when failed', async () => {
    const { user, cookie } = await account('gr-i-16');
    const a = await created(cookie, 'made-up a');
    const b = await created(cookie, 'made-up b');
    const options = {
      model: 'org:made-up_model.1',
      days: 3,
      skipChangedWithinMinutes: 0,
      limit: 5,
    };
    const counts = { graded: 2, skipped: 1, failed: 0, uploaded: 3 };
    const waiting = await insertRequest(user.id, a.runtime.id, 'waiting', { options });
    const running = await insertRequest(user.id, b.runtime.id, 'running', { options });
    const done = await insertRequest(user.id, a.runtime.id, 'done', {
      options,
      counts,
      finished: true,
    });
    const failed = await insertRequest(user.id, a.runtime.id, 'failed', {
      options,
      error: 'made-up failure',
      finished: true,
    });

    const requests = await list(cookie);
    const byId = new Map(requests.map((request) => [request.id, request]));
    for (const [id, runtimeId, status] of [
      [waiting, a.runtime.id, 'waiting'],
      [running, b.runtime.id, 'running'],
    ] as const) {
      const request = byId.get(id);
      expect(Object.keys(request ?? {}).sort()).toEqual(REQUEST_KEYS);
      expect(request).toEqual({
        id,
        runtimeId,
        status,
        options,
        createdAt: expect.any(String),
        finishedAt: null,
      });
      expectIso(request?.createdAt);
    }
    const doneItem = byId.get(done);
    expect(Object.keys(doneItem ?? {}).sort()).toEqual([...REQUEST_KEYS, 'counts'].sort());
    expect(doneItem).toMatchObject({ status: 'done', options, counts });
    expect(doneItem?.counts).toEqual(counts);
    expectIso(doneItem?.createdAt);
    expectIso(doneItem?.finishedAt);
    const failedItem = byId.get(failed);
    expect(Object.keys(failedItem ?? {}).sort()).toEqual([...REQUEST_KEYS, 'error'].sort());
    expect(failedItem).toMatchObject({ status: 'failed', options, error: 'made-up failure' });
    expectIso(failedItem?.finishedAt);
  });

  it('GR-I-17: only the user’s requests; runtimeId null once the Runtime is revoked', async () => {
    const { user, cookie } = await account('gr-i-17');
    const other = await account('gr-i-17-other');
    const none = await account('gr-i-17-none');
    const mine = await created(cookie);
    const theirs = await created(other.cookie);
    const own = await insertRequest(user.id, mine.runtime.id, 'waiting');
    const theirRequest = await insertRequest(other.user.id, theirs.runtime.id, 'waiting');

    expect((await list(cookie)).map((request) => request.id)).toEqual([own]);
    expect((await list(other.cookie)).map((request) => request.id)).toEqual([theirRequest]);
    expect(await list(none.cookie)).toEqual([]);

    const revoked = await revokeRuntime(
      new NextRequest(`${BASE}/runtimes/${mine.runtime.id}`, {
        method: 'DELETE',
        headers: headersOf({ cookie }),
      }),
      mine.runtime.id,
    );
    expect(revoked.status).toBe(204);
    const [item] = await list(cookie);
    expect(item).toMatchObject({
      id: own,
      runtimeId: null,
      status: 'failed',
      error: 'Runtime revoked',
    });
  });

  it('GR-I-18: a statement error during the list answers 500 internal', async () => {
    const { cookie } = await account('gr-i-18');
    const sentinel = `made-up-sentinel-${randomUUID()}`;
    const failure = Object.assign(new Error('made-up statement failure'), {
      code: 'XX000',
      detail: `made-up detail ${sentinel}`,
    });
    const actual = await vi.importActual<typeof import('./db.ts')>('./db.ts');
    vi.mocked(query).mockImplementation((async (text: string, values?: unknown[]) => {
      if (text.includes('FROM grading_requests')) throw failure;
      return actual.query(text, values);
    }) as typeof query);
    error.mockClear();

    const response = await listGradingRequests(get('grading-requests', { cookie }));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual(INTERNAL_BODY);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]?.[0]).toBe('grading-requests: internal error');
    expect(allLogs()).not.toContain(sentinel);
  });

  // Status changes

  it('GR-I-19: markStarted turns only the Runtime’s waiting request running', async () => {
    const { user, cookie } = await account('gr-i-19');
    const other = await account('gr-i-19-other');
    const a = await created(cookie, 'made-up a');
    const b = await created(cookie, 'made-up b');
    const c = await created(cookie, 'made-up c');
    const theirs = await created(other.cookie);
    const waiting = await insertRequest(user.id, a.runtime.id, 'waiting');
    const running = await insertRequest(user.id, b.runtime.id, 'running');
    const done = await insertRequest(user.id, a.runtime.id, 'done', {
      counts: { graded: 1, skipped: 0, failed: 0, uploaded: 1 },
      finished: true,
    });
    const failed = await insertRequest(user.id, a.runtime.id, 'failed', {
      error: 'made-up failure',
      finished: true,
    });
    const sameUser = await insertRequest(user.id, c.runtime.id, 'waiting');
    const otherUser = await insertRequest(other.user.id, theirs.runtime.id, 'waiting');
    const before = await snapshot([running, done, failed, sameUser, otherUser]);

    expect(await markStarted(a.runtime.id, waiting)).toBe(true);
    expect(await requestRow(waiting)).toMatchObject({
      status: 'running',
      counts: null,
      error: null,
      finished_at: null,
    });

    expect(await markStarted(b.runtime.id, running)).toBe(false);
    expect(await markStarted(a.runtime.id, done)).toBe(false);
    expect(await markStarted(a.runtime.id, failed)).toBe(false);
    expect(await markStarted(a.runtime.id, sameUser)).toBe(false);
    expect(await markStarted(a.runtime.id, otherUser)).toBe(false);
    expect(await markStarted(a.runtime.id, randomUUID())).toBe(false);
    await expectUnchanged(before);
  });

  it('GR-I-20: markDone turns only the Runtime’s running request done with the counts', async () => {
    const { user, cookie } = await account('gr-i-20');
    const a = await created(cookie, 'made-up a');
    const b = await created(cookie, 'made-up b');
    const c = await created(cookie, 'made-up c');
    const running = await insertRequest(user.id, a.runtime.id, 'running');
    const waiting = await insertRequest(user.id, b.runtime.id, 'waiting');
    const done = await insertRequest(user.id, a.runtime.id, 'done', {
      counts: { graded: 1, skipped: 0, failed: 0, uploaded: 1 },
      finished: true,
    });
    const failed = await insertRequest(user.id, a.runtime.id, 'failed', {
      error: 'made-up failure',
      finished: true,
    });
    const otherRuntime = await insertRequest(user.id, c.runtime.id, 'running');
    const before = await snapshot([waiting, done, failed, otherRuntime]);
    const counts = { graded: 0, skipped: 3, failed: Number.MAX_SAFE_INTEGER };

    expect(await markDone(a.runtime.id, running, counts)).toBe(true);
    const row = await requestRow(running);
    expect(row).toMatchObject({ status: 'done', error: null });
    expect(row?.counts).toEqual({ ...counts, uploaded: 0 });
    expect(row?.finished_at).toBeInstanceOf(Date);

    expect(await markDone(b.runtime.id, waiting, counts)).toBe(false);
    expect(await markDone(a.runtime.id, done, counts)).toBe(false);
    expect(await markDone(a.runtime.id, failed, counts)).toBe(false);
    expect(await markDone(a.runtime.id, otherRuntime, counts)).toBe(false);
    expect(await markDone(a.runtime.id, randomUUID(), counts)).toBe(false);
    await expectUnchanged(before);
  });

  it('GR-I-21: uploaded counts only the Runtime’s outputs between the request’s creation and done', async () => {
    const { user, cookie } = await account('gr-i-21');
    const other = await account('gr-i-21-other');
    const a = await created(cookie, 'made-up a');
    const b = await created(cookie, 'made-up b');
    const theirs = await created(other.cookie);
    const request = await insertRequest(user.id, a.runtime.id, 'running', { ago: '1 hour' });
    // Counted: at exactly created_at and two between.
    await insertOutputAt(user.id, a.runtime.id, request, '0 seconds');
    await insertOutputAt(user.id, a.runtime.id, request, '10 minutes');
    await insertOutputAt(user.id, a.runtime.id, request, '30 minutes');
    // Not counted: before created_at, another Runtime, after done, another user.
    await insertOutputAt(user.id, a.runtime.id, request, '-1 minute');
    await insertOutputAt(user.id, b.runtime.id, request, '10 minutes');
    await insertOutputAt(user.id, a.runtime.id, request, '2 hours');
    await insertOutputAt(other.user.id, theirs.runtime.id, request, '10 minutes');

    expect(await markDone(a.runtime.id, request, { graded: 3, skipped: 0, failed: 0 })).toBe(true);
    expect((await requestRow(request))?.counts).toEqual({
      graded: 3,
      skipped: 0,
      failed: 0,
      uploaded: 3,
    });
  });

  it('GR-I-22: markFailed turns only the Runtime’s open request failed with the error as given', async () => {
    const { user, cookie } = await account('gr-i-22');
    const a = await created(cookie, 'made-up a');
    const b = await created(cookie, 'made-up b');
    const c = await created(cookie, 'made-up c');
    const waiting = await insertRequest(user.id, a.runtime.id, 'waiting');
    const running = await insertRequest(user.id, b.runtime.id, 'running');
    const done = await insertRequest(user.id, a.runtime.id, 'done', {
      counts: { graded: 1, skipped: 0, failed: 0, uploaded: 1 },
      finished: true,
    });
    const failed = await insertRequest(user.id, a.runtime.id, 'failed', {
      error: 'made-up earlier failure',
      finished: true,
    });
    const otherRuntime = await insertRequest(user.id, c.runtime.id, 'waiting');
    const before = await snapshot([done, failed, otherRuntime]);
    const html = '<b>made-up</b> failure';
    const long = 'e'.repeat(200);

    expect(await markFailed(a.runtime.id, waiting, html)).toBe(true);
    expect(await markFailed(b.runtime.id, running, long)).toBe(true);
    for (const [id, text] of [
      [waiting, html],
      [running, long],
    ] as const) {
      const row = await requestRow(id);
      expect(row).toMatchObject({ status: 'failed', error: text, counts: null });
      expect(row?.finished_at).toBeInstanceOf(Date);
    }

    expect(await markFailed(a.runtime.id, done, 'made-up failure')).toBe(false);
    expect(await markFailed(a.runtime.id, failed, 'made-up failure')).toBe(false);
    expect(await markFailed(a.runtime.id, otherRuntime, 'made-up failure')).toBe(false);
    expect(await markFailed(a.runtime.id, randomUUID(), 'made-up failure')).toBe(false);
    await expectUnchanged(before);
  });

  it('GR-I-23: failRequests fails every listed open request, whatever its runtime_id', async () => {
    const { user, cookie } = await account('gr-i-23');
    const a = await created(cookie, 'made-up a');
    const c = await created(cookie, 'made-up c');
    const d = await created(cookie, 'made-up d');
    const e = await created(cookie, 'made-up e');
    const waiting = await insertRequest(user.id, a.runtime.id, 'waiting');
    const done = await insertRequest(user.id, a.runtime.id, 'done', {
      counts: { graded: 1, skipped: 0, failed: 0, uploaded: 1 },
      finished: true,
    });
    const failed = await insertRequest(user.id, a.runtime.id, 'failed', {
      error: 'made-up failure',
      finished: true,
    });
    const listedOther = await insertRequest(user.id, c.runtime.id, 'waiting');
    // A start that raced a revoke: ON DELETE SET NULL left runtime_id NULL.
    const nulled = await insertRequest(user.id, d.runtime.id, 'running');
    await query('UPDATE grading_requests SET runtime_id = NULL WHERE id = $1', [nulled]);
    const unlisted = await insertRequest(user.id, e.runtime.id, 'running');
    const before = await snapshot([done, failed, unlisted]);

    expect(
      await failRequests([waiting, done, failed, listedOther, nulled], 'Runtime disconnected'),
    ).toBeUndefined();
    for (const id of [waiting, listedOther, nulled]) {
      const row = await requestRow(id);
      expect(row, id).toMatchObject({ status: 'failed', error: 'Runtime disconnected' });
      expect(row?.finished_at, id).toBeInstanceOf(Date);
    }
    await expectUnchanged(before);
  });

  it('GR-I-25: markDone stores estimatedCostUsd as sent, and the list answers it', async () => {
    const { user, cookie } = await account('gr-i-25');
    const { runtime } = await created(cookie);
    const counts = { graded: 2, skipped: 1, failed: 0 };
    const costs = [0.31, 0, 0.30000000000000004, 5e-7, 1e21];
    const withCost: [id: string, cost: number][] = [];
    for (const cost of costs) {
      const id = await insertRequest(user.id, runtime.id, 'running');
      expect(
        await markDone(runtime.id, id, { ...counts, estimatedCostUsd: cost }),
        String(cost),
      ).toBe(true);
      withCost.push([id, cost]);
    }
    const noCost = await insertRequest(user.id, runtime.id, 'running');
    expect(await markDone(runtime.id, noCost, counts)).toBe(true);

    for (const [id, cost] of withCost) {
      const row = await requestRow(id);
      expect(row?.status, String(cost)).toBe('done');
      expect(row?.counts, String(cost)).toEqual({ ...counts, uploaded: 0, estimatedCostUsd: cost });
    }
    const noCostRow = await requestRow(noCost);
    expect(Object.keys(noCostRow?.counts ?? {}).sort()).toEqual([
      'failed',
      'graded',
      'skipped',
      'uploaded',
    ]);

    const byId = new Map((await list(cookie)).map((request) => [request.id, request]));
    for (const [id, cost] of withCost) {
      expect(byId.get(id)?.counts?.estimatedCostUsd, String(cost)).toBe(cost);
    }
    expect(byId.get(noCost)?.counts).toEqual({ ...counts, uploaded: 0 });
    expect(Object.keys(byId.get(noCost)?.counts ?? {})).not.toContain('estimatedCostUsd');
  });

  it('GR-I-26: markDone with a cost changes nothing outside the Runtime’s running request', async () => {
    const { user, cookie } = await account('gr-i-26');
    const a = await created(cookie, 'made-up a');
    const b = await created(cookie, 'made-up b');
    const waiting = await insertRequest(user.id, a.runtime.id, 'waiting');
    const done = await insertRequest(user.id, a.runtime.id, 'done', {
      counts: { graded: 1, skipped: 0, failed: 0, uploaded: 1 },
      finished: true,
    });
    const failed = await insertRequest(user.id, a.runtime.id, 'failed', {
      error: 'made-up failure',
      finished: true,
    });
    const otherRuntime = await insertRequest(user.id, b.runtime.id, 'running');
    const before = await snapshot([waiting, done, failed, otherRuntime]);
    const counts = { graded: 1, skipped: 0, failed: 0, estimatedCostUsd: 0.31 };

    expect(await markDone(a.runtime.id, waiting, counts)).toBe(false);
    expect(await markDone(a.runtime.id, done, counts)).toBe(false);
    expect(await markDone(a.runtime.id, failed, counts)).toBe(false);
    expect(await markDone(a.runtime.id, otherRuntime, counts)).toBe(false);
    expect(await markDone(a.runtime.id, randomUUID(), counts)).toBe(false);
    await expectUnchanged(before);
    expect((await requestRow(done))?.counts).toEqual({
      graded: 1,
      skipped: 0,
      failed: 0,
      uploaded: 1,
    });
  });
});

// --- Start-up cleanup on a throwaway database ---

// A sibling of "against Postgres", so its beforeEach cannot point DATABASE_URL back.
describe.skipIf(!TEST_DATABASE_URL)(
  'start-up cleanup on a throwaway database',
  { timeout: 30_000 },
  () => {
    let db: ThrowawayDatabase | undefined;

    function throwaway(): ThrowawayDatabase {
      if (db === undefined) throw new Error('the throwaway database was not created');
      return db;
    }

    beforeAll(async () => {
      db = await createThrowawayDatabase('ss_restart');
    });

    beforeEach(async () => {
      vi.stubEnv('DATABASE_URL', throwaway().url);
      await closeDb();
    });

    afterAll(async () => {
      try {
        await closeDb();
      } finally {
        await db?.drop();
      }
    });

    async function insertUser(): Promise<string> {
      const id = randomUUID();
      await query(
        'INSERT INTO users (id, email, password_hash, created_at) VALUES ($1, $2, $3, now())',
        [id, `gr-i-24-${id}@example.com`, 'made-up-hash'],
      );
      return id;
    }

    async function insertRuntime(userId: string): Promise<string> {
      const id = randomUUID();
      await query(
        'INSERT INTO runtimes (id, user_id, name, token_hash, created_at) ' +
          'VALUES ($1, $2, $3, $4, now())',
        [id, userId, 'made-up runtime', `made-up-hash-${id}`],
      );
      return id;
    }

    it('GR-I-24: failOpenRequestsAtStartup fails every waiting and running request with Server restarted', async () => {
      const [database] = await query<{ name: string }>('SELECT current_database() AS name');
      expect(database?.name).toBe(throwaway().name);

      const first = await insertUser();
      const second = await insertUser();
      const a = await insertRuntime(first);
      const b = await insertRuntime(second);
      const waiting = await insertRequest(first, a, 'waiting');
      const running = await insertRequest(second, b, 'running');
      const done = await insertRequest(first, a, 'done', {
        counts: { graded: 1, skipped: 0, failed: 0, uploaded: 1 },
        finished: true,
      });
      const failed = await insertRequest(second, b, 'failed', {
        error: 'made-up failure',
        finished: true,
      });
      const before = await snapshot([done, failed]);
      info.mockClear();

      expect(await failOpenRequestsAtStartup()).toBe(2);
      for (const id of [waiting, running]) {
        const row = await requestRow(id);
        expect(row).toMatchObject({ status: 'failed', error: 'Server restarted' });
        expect(row?.finished_at).toBeInstanceOf(Date);
      }
      await expectUnchanged(before);
      expect(info.mock.calls).toEqual([['grading-requests: failed at start-up', { count: 2 }]]);

      expect(await failOpenRequestsAtStartup()).toBe(0);
    });
  },
);
