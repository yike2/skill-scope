import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, IncomingMessage } from 'node:http';
import type { Server } from 'node:http';
import { connect as netConnect, Socket } from 'node:net';
import type { AddressInfo, NetConnectOpts } from 'node:net';
import type { Duplex } from 'node:stream';
import { inspect } from 'node:util';
import { NextRequest } from 'next/server';
import type { NextResponse } from 'next/server';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock, MockInstance } from 'vitest';
import { WebSocket } from 'ws';
import type { GradingOptions, GradingRequest, Runtime, User } from '../api.ts';
import { LOGIN_COOKIE } from '../login-check.ts';
import { register } from './auth.ts';
import { closeDb, query } from './db.ts';
import {
  failRequests,
  listGradingRequests,
  markStarted,
  startGradingRequest,
} from './grading-requests.ts';
import {
  createRuntime,
  listRuntimes,
  revokeRuntime,
  runtimeForAuthorization,
  runtimeSockets,
} from './runtimes.ts';
import type { RuntimeSocket } from './runtimes.ts';
import { parseDaemonMessage, runtimeUpgrade } from './socket.ts';
import { TEST_DATABASE_URL, testDatabaseInCi, usePostgres } from './test-db.ts';
import { storeUploads } from './uploads.ts';

// Pass-through, so a test can make one status change reject and await the close job.
vi.mock('./grading-requests.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./grading-requests.ts')>();
  return {
    ...original,
    markStarted: vi.fn(original.markStarted),
    failRequests: vi.fn(original.failRequests),
  };
});

// Pass-through, so a test can revoke the Runtime while the upgrade looks up its token.
vi.mock('./runtimes.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./runtimes.ts')>();
  return { ...original, runtimeForAuthorization: vi.fn(original.runtimeForAuthorization) };
});

const BASE = 'http://localhost/api';
const VALID_PASSWORD = 'valid-password';
const SOCKET_PATH = '/api/runtime/socket';
const MODEL = 'made-up-model';
const DEFAULTS: Required<GradingOptions> = {
  model: MODEL,
  days: 7,
  skipChangedWithinMinutes: 30,
  limit: 20,
};
// The ping interval of docs/tech/web.md 3.2.
const PING_MS = 30_000;
const MAX_MESSAGE_BYTES = 65_536;
const CLOSING = 2;

type UpgradeListener = Parameters<typeof runtimeUpgrade>[0];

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
  // Back to the pass-through, also when a test failed before a once-value was used.
  vi.mocked(markStarted).mockReset();
  vi.mocked(failRequests).mockReset();
  vi.mocked(runtimeForAuthorization).mockReset();
});

testDatabaseInCi('SOCK-CI-01');

// --- Helpers ---

function wellFormedToken(): string {
  return `ssr_${randomBytes(32).toString('base64url')}`;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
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

function callsOf(spy: MockInstance, first: string): unknown[][] {
  return spy.mock.calls.filter((call) => call[0] === first);
}

/** A spy for the upgrade listener of other paths; it ends the socket it gets. */
function otherSpy(): Mock<UpgradeListener> {
  return vi.fn((request: IncomingMessage, socket: Duplex, head: Buffer) => {
    void request;
    void head;
    socket.end();
  });
}

/** An HTTP server on 127.0.0.1:0 with runtimeUpgrade(other) as its upgrade listener. */
async function listen(other: UpgradeListener): Promise<{ server: Server; port: number }> {
  const server = createServer((_request, response) => {
    response.statusCode = 404;
    response.end();
  });
  server.on('upgrade', runtimeUpgrade(other));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, port: (server.address() as AddressInfo).port };
}

async function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

/**
 * Sends a raw WebSocket upgrade request and answers everything the server wrote until the
 * connection closed.
 */
function rawUpgrade(
  port: number,
  path: string,
  authorization?: string,
  { key = true }: { key?: boolean } = {},
): Promise<string> {
  const lines = [
    `GET ${path} HTTP/1.1`,
    `Host: 127.0.0.1:${port}`,
    'Connection: Upgrade',
    'Upgrade: websocket',
    'Sec-WebSocket-Version: 13',
  ];
  if (key) lines.push('Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==');
  if (authorization !== undefined) lines.push(`Authorization: ${authorization}`);
  return new Promise((resolve) => {
    const socket = netConnect(port, '127.0.0.1');
    let text = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      text += chunk;
    });
    // A reset after the answer is fine: the answer is what counts.
    socket.on('error', () => {});
    socket.on('close', () => resolve(text));
    socket.write(`${lines.join('\r\n')}\r\n\r\n`);
  });
}

/** The registry entry of a Runtime, or undefined; never throws (the registry stub throws). */
function registryEntry(runtimeId: string): RuntimeSocket | undefined {
  try {
    return runtimeSockets().get(runtimeId);
  } catch {
    return undefined;
  }
}

// --- Unit (no DB) ---

describe('unit (no DB)', () => {
  const servers: Server[] = [];

  beforeEach(async () => {
    vi.stubEnv('DATABASE_URL', '');
    await closeDb();
  });

  afterEach(async () => {
    for (const server of servers.splice(0)) await closeServer(server);
  });

  async function unitServer(other: UpgradeListener): Promise<number> {
    const { server, port } = await listen(other);
    servers.push(server);
    return port;
  }

  // parseDaemonMessage

  it('SOCK-U-01: started with a uuid, lower or upper case, is accepted', () => {
    const id = randomUUID();
    for (const requestId of [id, id.toUpperCase()]) {
      const message = { type: 'started', requestId };
      expect(parseDaemonMessage(JSON.stringify(message)), requestId).toEqual(message);
    }
  });

  it('SOCK-U-02: done with counts of 0, mixed and Number.MAX_SAFE_INTEGER is accepted', () => {
    const max = Number.MAX_SAFE_INTEGER;
    for (const counts of [
      { graded: 0, skipped: 0, failed: 0 },
      { graded: 3, skipped: 0, failed: 12 },
      { graded: max, skipped: max, failed: max },
    ]) {
      const message = { type: 'done', requestId: randomUUID(), counts };
      expect(parseDaemonMessage(JSON.stringify(message)), inspect(counts)).toEqual(message);
    }
  });

  it('SOCK-U-03: failed with an error of 1 and 200 characters, HTML, a newline and non-ASCII text', () => {
    for (const text of ['x', 'e'.repeat(200), '<b>made-up</b>\nfailure café über']) {
      const message = { type: 'failed', requestId: randomUUID(), error: text };
      expect(parseDaemonMessage(JSON.stringify(message)), text).toEqual(message);
    }
  });

  it('SOCK-U-04: text that is not JSON, or JSON that is not an object, is refused', () => {
    const valid = JSON.stringify({ type: 'started', requestId: randomUUID() });
    for (const text of [
      '{',
      '',
      'undefined',
      'null',
      '[]',
      `[${valid}]`,
      '"started"',
      '1',
      'true',
    ]) {
      expect(parseDaemonMessage(text), text).toBeUndefined();
    }
  });

  it('SOCK-U-05: a missing, unknown or non-string type is refused', () => {
    const requestId = randomUUID();
    for (const message of [
      { requestId },
      { type: 'grade', requestId },
      { type: 'ping', requestId },
      { type: 'Started', requestId },
      { type: 1, requestId },
      { type: null, requestId },
      { type: ['started'], requestId },
    ]) {
      expect(parseDaemonMessage(JSON.stringify(message)), inspect(message)).toBeUndefined();
    }
  });

  it('SOCK-U-06: a missing, non-string or non-uuid requestId is refused for each type', () => {
    const rest = {
      started: {},
      done: { counts: { graded: 1, skipped: 0, failed: 0 } },
      failed: { error: 'made-up failure' },
    };
    const id = randomUUID();
    for (const [type, fields] of Object.entries(rest)) {
      for (const requestId of [undefined, 42, null, 'not-a-uuid', `${id}0`, '', [id]]) {
        const message = { type, ...(requestId === undefined ? {} : { requestId }), ...fields };
        expect(parseDaemonMessage(JSON.stringify(message)), inspect(message)).toBeUndefined();
      }
    }
  });

  it('SOCK-U-07: an extra top-level key is refused for each type, also __proto__', () => {
    const id = randomUUID();
    const counts = '{"graded":1,"skipped":0,"failed":0}';
    for (const text of [
      `{"type":"started","requestId":"${id}","extra":1}`,
      `{"type":"started","requestId":"${id}","__proto__":{}}`,
      `{"type":"started","requestId":"${id}","counts":${counts}}`,
      `{"type":"done","requestId":"${id}","counts":${counts},"extra":1}`,
      `{"type":"done","requestId":"${id}","counts":${counts},"error":"made-up failure"}`,
      `{"type":"done","requestId":"${id}","counts":${counts},"__proto__":{}}`,
      `{"type":"failed","requestId":"${id}","error":"made-up failure","extra":1}`,
      `{"type":"failed","requestId":"${id}","error":"made-up failure","counts":${counts}}`,
      `{"type":"failed","requestId":"${id}","error":"made-up failure","__proto__":{}}`,
    ]) {
      expect(parseDaemonMessage(text), text).toBeUndefined();
    }
  });

  it('SOCK-U-08: bad counts are refused', () => {
    const id = randomUUID();
    const texts = [
      `{"type":"done","requestId":"${id}"}`,
      `{"type":"done","requestId":"${id}","counts":null}`,
      `{"type":"done","requestId":"${id}","counts":[1,0,0]}`,
      `{"type":"done","requestId":"${id}","counts":{"graded":1,"skipped":0}}`,
      `{"type":"done","requestId":"${id}","counts":{"graded":1,"skipped":0,"failed":0,"uploaded":1}}`,
      `{"type":"done","requestId":"${id}","counts":{"graded":1,"skipped":0,"failed":0,"__proto__":{}}}`,
    ];
    for (const value of ['-1', '1.5', '"1"', 'null', String(2 ** 53), '1e400']) {
      texts.push(
        `{"type":"done","requestId":"${id}","counts":{"graded":${value},"skipped":0,"failed":0}}`,
      );
      texts.push(
        `{"type":"done","requestId":"${id}","counts":{"graded":0,"skipped":0,"failed":${value}}}`,
      );
    }
    for (const text of texts) expect(parseDaemonMessage(text), text).toBeUndefined();
  });

  it('SOCK-U-09: a missing, non-string, empty, too long or NUL-holding error is refused', () => {
    const requestId = randomUUID();
    for (const fields of [
      {},
      { error: null },
      { error: 1 },
      { error: '' },
      { error: 'e'.repeat(201) },
      { error: 'made-up\u0000failure' },
    ]) {
      const message = { type: 'failed', requestId, ...fields };
      expect(parseDaemonMessage(JSON.stringify(message)), inspect(fields)).toBeUndefined();
    }
  });

  it('SOCK-U-14: done with an estimatedCostUsd of 0, 0.31, 1e6 and 5e-7 is accepted with the cost', () => {
    for (const counts of [
      { graded: 0, skipped: 0, failed: 0, estimatedCostUsd: 0 },
      { graded: 2, skipped: 1, failed: 0, estimatedCostUsd: 0.31 },
      { graded: 3, skipped: 0, failed: 12, estimatedCostUsd: 1e6 },
      { graded: 1, skipped: 4, failed: 2, estimatedCostUsd: 5e-7 },
    ]) {
      const message = { type: 'done', requestId: randomUUID(), counts };
      expect(parseDaemonMessage(JSON.stringify(message)), inspect(counts)).toEqual(message);
    }
    const id = randomUUID();
    const answer = parseDaemonMessage(
      `{"type":"done","requestId":"${id}","counts":{"graded":1,"skipped":0,"failed":0,"estimatedCostUsd":-0}}`,
    );
    expect(answer).toBeDefined();
    expect(answer?.type === 'done' && answer.counts.estimatedCostUsd).toBeGreaterThanOrEqual(0);
  });

  it('SOCK-U-15: done without estimatedCostUsd (CLI v0.1.0) is accepted with no such key', () => {
    const message = {
      type: 'done',
      requestId: randomUUID(),
      counts: { graded: 2, skipped: 1, failed: 0 },
    };
    const answer = parseDaemonMessage(JSON.stringify(message));
    expect(answer).toEqual(message);
    expect(answer?.type === 'done' && Object.keys(answer.counts)).toEqual([
      'graded',
      'skipped',
      'failed',
    ]);
  });

  it('SOCK-U-16: a bad estimatedCostUsd, or one with a bad key or count, is refused', () => {
    const id = randomUUID();
    const done = (counts: string): string =>
      `{"type":"done","requestId":"${id}","counts":{${counts}}}`;
    const texts = [
      ...['-1', '-0.01', '"0.5"', '"0"', 'null', 'true', '[]', '[0.31]', '{}', '1e400'].map(
        (value) => done(`"graded":1,"skipped":0,"failed":0,"estimatedCostUsd":${value}`),
      ),
      done('"graded":1,"skipped":0,"failed":0,"estimatedCostUsd":0.31,"uploaded":1'),
      done('"graded":1,"skipped":0,"failed":0,"estimatedCostUsd":0.31,"extra":1'),
      done('"graded":1,"skipped":0,"failed":0,"estimatedCostUsd":0.31,"__proto__":{}'),
      done('"graded":1,"skipped":0,"estimatedCostUsd":0.31'),
      `{"type":"done","requestId":"${id}","counts":{"graded":1,"skipped":0,"failed":0},"estimatedCostUsd":0.31}`,
      done('"graded":-1,"skipped":0,"failed":0,"estimatedCostUsd":0.31'),
      done('"graded":1,"skipped":0,"failed":1.5,"estimatedCostUsd":0.31'),
    ];
    for (const text of texts) expect(parseDaemonMessage(text), text).toBeUndefined();
  });

  // Upgrade

  it('SOCK-U-17: progress with two safe integers, done at most total and total at least 1, is accepted with exactly four keys', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const id = randomUUID();
    for (const [requestId, done, total] of [
      [id, 0, 1],
      [id, 1, 2],
      [id, 2, 2],
      [id, 0, max],
      [id, max, max],
      [id.toUpperCase(), 1, 2],
    ] as const) {
      const message = { type: 'progress', requestId, done, total };
      const answer = parseDaemonMessage(JSON.stringify(message));
      expect(answer, inspect(message)).toEqual(message);
      expect(Object.keys(answer ?? {}).sort()).toEqual(['done', 'requestId', 'total', 'type']);
    }
  });

  // Each bad variant is checked next to the valid { done: 1, total: 2 } it differs from.
  const PROGRESS_ID = randomUUID();
  const VALID_PROGRESS = `{"type":"progress","requestId":"${PROGRESS_ID}","done":1,"total":2}`;
  const progressText = (fields: string): string =>
    `{"type":"progress","requestId":"${PROGRESS_ID}",${fields}}`;
  it.each([
    ['done > total', progressText('"done":3,"total":2')],
    ['total 0', progressText('"done":0,"total":0')],
    ['a negative done', progressText('"done":-1,"total":2')],
    ['a negative total', progressText('"done":0,"total":-2')],
    ['done 1.5', progressText('"done":1.5,"total":2')],
    ['total 1.5', progressText('"done":1,"total":1.5')],
    ['done a string', progressText('"done":"1","total":2')],
    ['total a string', progressText('"done":1,"total":"2"')],
    ['done null', progressText('"done":null,"total":2')],
    ['done true', progressText('"done":true,"total":2')],
    ['done 1e400', progressText('"done":1e400,"total":2')],
    ['done 2^53', progressText(`"done":${2 ** 53},"total":${2 ** 53}`)],
    ['total 2^53', progressText(`"done":1,"total":${2 ** 53}`)],
    ['a missing done', progressText('"total":2')],
    ['a missing total', progressText('"done":1')],
    ['an extra __proto__', progressText('"done":1,"total":2,"__proto__":{}')],
    ['an extra sessionId', progressText('"done":1,"total":2,"sessionId":"made-up-session"')],
    [
      'an extra counts',
      progressText('"done":1,"total":2,"counts":{"graded":1,"skipped":0,"failed":0}'),
    ],
    ['a nested progress', progressText('"progress":{"done":1,"total":2}')],
    ['a non-uuid requestId', '{"type":"progress","requestId":"not-a-uuid","done":1,"total":2}'],
    ['a missing requestId', '{"type":"progress","done":1,"total":2}'],
  ])('SOCK-U-18: progress with %s is refused', (_name, text) => {
    expect(parseDaemonMessage(VALID_PROGRESS), 'the valid baseline').toBeDefined();
    expect(parseDaemonMessage(text), text).toBeUndefined();
  });

  it('SOCK-U-10: no, an empty or an all-space Authorization answers a raw 401, no warning, no query', async () => {
    const other = otherSpy();
    const port = await unitServer(other);
    for (const authorization of [undefined, '', '   ']) {
      const text = await rawUpgrade(port, SOCKET_PATH, authorization);
      expect(text.startsWith('HTTP/1.1 401'), inspect(authorization)).toBe(true);
    }
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(other).not.toHaveBeenCalled();
  });

  it('SOCK-U-11: a malformed Authorization answers a raw 401 with one warning holding no token', async () => {
    const other = otherSpy();
    const port = await unitServer(other);
    const body = randomBytes(32).toString('base64url');
    const cases: [header: string, token: string][] = [
      [`bearer ssr_${body}`, `ssr_${body}`],
      [`Bearer  ssr_${body}`, `ssr_${body}`],
      [`Basic ssr_${body}`, `ssr_${body}`],
      [`Bearer ssr_${body.slice(0, 42)}`, `ssr_${body.slice(0, 42)}`],
    ];
    for (const path of [SOCKET_PATH, `${SOCKET_PATH}?x=1`]) {
      for (const [header, token] of cases) {
        warn.mockClear();
        const text = await rawUpgrade(port, path, header);
        expect(text.startsWith('HTTP/1.1 401'), `${path} ${header}`).toBe(true);
        expect(warn, header).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0]?.[0]).toBe('runtimes: invalid token');
        expect(logged(warn)).not.toContain(header);
        expect(logged(warn)).not.toContain(token);
      }
    }
    expect(error).not.toHaveBeenCalled();
    expect(other).not.toHaveBeenCalled();
  });

  it('SOCK-U-12: a well-formed token with no database answers a raw 500 and logs no token', async () => {
    const other = otherSpy();
    const port = await unitServer(other);
    const token = wellFormedToken();
    const text = await rawUpgrade(port, SOCKET_PATH, `Bearer ${token}`);
    expect(text.startsWith('HTTP/1.1 500')).toBe(true);
    expect(error).toHaveBeenCalled();
    expect(error.mock.calls[0]?.[0]).toBe('socket: internal error');
    expect(allLogs()).not.toContain(token);
    expect(allLogs()).not.toContain(sha256(token));
    expect(other).not.toHaveBeenCalled();
  });

  it('SOCK-U-13: an upgrade on another path goes to the other listener, untouched', async () => {
    const other = otherSpy();
    const port = await unitServer(other);
    for (const path of [
      '/_next/webpack-hmr',
      '/api/runtime',
      '/api/runtime/socket/x',
      '/api/runtime/socketx',
    ]) {
      for (const authorization of [undefined, `Bearer ${wellFormedToken()}`]) {
        other.mockClear();
        const text = await rawUpgrade(port, path, authorization);
        expect(text, path).toBe('');
        expect(other, path).toHaveBeenCalledTimes(1);
        const [request, socket, head] = other.mock.calls[0] ?? [];
        expect(request).toBeInstanceOf(IncomingMessage);
        expect(request?.url).toBe(path);
        expect(socket).toBeInstanceOf(Socket);
        expect(Buffer.isBuffer(head)).toBe(true);
      }
    }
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
  runtime_id: string | null;
  status: string;
  counts: unknown;
  error: string | null;
  finished_at: Date | null;
}

interface Client {
  ws: WebSocket;
  runtimeId: string;
  messages: unknown[];
  closed: Promise<{ code: number; reason: string }>;
  /** The client's net.Socket, when held through createConnection. */
  raw: () => Socket | undefined;
}

describe.skipIf(!TEST_DATABASE_URL)('against Postgres', { timeout: 30_000 }, () => {
  usePostgres();

  const other = otherSpy();
  let shared: { server: Server; port: number } | undefined;
  const clients: Client[] = [];
  // The server-side registry entry of each connection, recorded right after `open`.
  const entries: RuntimeSocket[] = [];

  /** The port of the one fake-daemon server, started on first use. */
  async function port(): Promise<number> {
    shared ??= await listen(other);
    return shared.port;
  }

  afterEach(async () => {
    vi.useRealTimers();
    const runtimeIds = new Set<string>();
    for (const client of clients.splice(0)) {
      runtimeIds.add(client.runtimeId);
      client.raw()?.resume();
      if (client.ws.readyState !== WebSocket.CLOSED) client.ws.terminate();
      await client.closed;
    }
    for (const runtimeId of runtimeIds) {
      await vi.waitFor(() => expect(registryEntry(runtimeId)).toBeUndefined());
    }
    // Also a takeover's old socket, so its close cannot leak into the next test.
    for (const entry of entries.splice(0)) {
      await vi.waitFor(() => expect(entry.socket.readyState).toBe(WebSocket.CLOSED));
    }
  });

  afterAll(async () => {
    if (shared !== undefined) await closeServer(shared.server);
  });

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

  function postJson(path: string, body: string, headers: Record<string, string> = {}) {
    return new NextRequest(`${BASE}/${path}`, {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json', ...headers },
    });
  }

  function cookieHeader(cookie: string): Record<string, string> {
    return { cookie: `${LOGIN_COOKIE}=${cookie}` };
  }

  async function created(cookie: string, name = 'made-up runtime'): Promise<Created> {
    const response = await createRuntime(
      postJson('runtimes', JSON.stringify({ name }), cookieHeader(cookie)),
    );
    expect(response.status).toBe(201);
    return (await response.json()) as Created;
  }

  async function runtimesOf(cookie: string): Promise<Runtime[]> {
    const response = await listRuntimes(
      new NextRequest(`${BASE}/runtimes`, { headers: cookieHeader(cookie) }),
    );
    expect(response.status).toBe(200);
    return ((await response.json()) as { runtimes: Runtime[] }).runtimes;
  }

  function revoke(cookie: string, id: string): Promise<NextResponse> {
    return revokeRuntime(
      new NextRequest(`${BASE}/runtimes/${id}`, {
        method: 'DELETE',
        headers: cookieHeader(cookie),
      }),
      id,
    );
  }

  function start(
    cookie: string,
    runtimeId: string,
    body: unknown = { model: MODEL },
  ): Promise<NextResponse> {
    return startGradingRequest(
      postJson(
        `runtimes/${runtimeId}/grading-requests`,
        JSON.stringify(body),
        cookieHeader(cookie),
      ),
      runtimeId,
    );
  }

  async function started(cookie: string, runtimeId: string): Promise<GradingRequest> {
    const response = await start(cookie, runtimeId);
    expect(response.status).toBe(202);
    const { request } = (await response.json()) as { request: GradingRequest };
    expect(request.status).toBe('waiting');
    return request;
  }

  /** Uploads `count` made-up skipped outputs with the Runtime token. */
  async function upload(token: string, count: number): Promise<void> {
    const outputs = Array.from({ length: count }, () => {
      const sessionId = `sock-${randomUUID()}`;
      return {
        status: 'skipped',
        sessionId,
        reason: 'session_too_long',
        chars: 500_001,
        limit: 400_000,
      };
    });
    const response = await storeUploads(
      postJson('uploads', JSON.stringify({ outputs }), { authorization: `Bearer ${token}` }),
    );
    expect(response.status).toBe(200);
  }

  async function insertRequest(
    userId: string,
    runtimeId: string,
    status: 'done' | 'failed',
  ): Promise<string> {
    const id = randomUUID();
    await query(
      'INSERT INTO grading_requests ' +
        '(id, user_id, runtime_id, status, options, counts, error, created_at, finished_at) ' +
        'VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now())',
      [
        id,
        userId,
        runtimeId,
        status,
        JSON.stringify(DEFAULTS),
        status === 'done'
          ? JSON.stringify({ graded: 1, skipped: 0, failed: 0, uploaded: 1 })
          : null,
        status === 'failed' ? 'made-up earlier failure' : null,
      ],
    );
    return id;
  }

  async function requestRow(id: string): Promise<RequestRow | undefined> {
    const [row] = await query<RequestRow>(
      'SELECT id, runtime_id, status, counts, error, finished_at FROM grading_requests ' +
        'WHERE id = $1',
      [id],
    );
    return row;
  }

  async function waitForRow(id: string, expected: Partial<RequestRow>): Promise<void> {
    await vi.waitFor(async () => expect(await requestRow(id)).toMatchObject(expected), {
      timeout: 5_000,
      interval: 20,
    });
  }

  /** The fake daemon: a ws client with the token, open. */
  async function connect(
    token: string,
    runtimeId: string,
    options: { path?: string; autoPong?: boolean; hold?: boolean } = {},
  ): Promise<Client> {
    const url = `ws://127.0.0.1:${await port()}${options.path ?? SOCKET_PATH}`;
    let raw: Socket | undefined;
    // Like ws's own netConnect: the request path must not be read as a pipe path.
    const hold = (connectOptions: Record<string, unknown>): Socket => {
      raw = netConnect({ ...connectOptions, path: undefined } as unknown as NetConnectOpts);
      return raw;
    };
    const ws = new WebSocket(url, {
      headers: { authorization: `Bearer ${token}` },
      autoPong: options.autoPong ?? true,
      ...(options.hold === true ? { createConnection: hold as unknown as typeof netConnect } : {}),
    });
    const client: Client = {
      ws,
      runtimeId,
      messages: [],
      closed: new Promise((resolve) => {
        ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() }));
      }),
      raw: () => raw,
    };
    ws.on('message', (data) => {
      client.messages.push(JSON.parse(data.toString()) as unknown);
    });
    ws.on('error', () => {});
    clients.push(client);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('close', (code) => reject(new Error(`closed before open with ${code}`)));
    });
    const entry = registryEntry(runtimeId);
    if (entry !== undefined) entries.push(entry);
    return client;
  }

  /** The status of an upgrade the server refused. */
  async function refusedStatus(authorization: string): Promise<number> {
    const ws = new WebSocket(`ws://127.0.0.1:${await port()}${SOCKET_PATH}`, {
      headers: { authorization },
    });
    ws.on('error', () => {});
    return new Promise((resolve, reject) => {
      ws.on('unexpected-response', (request, response) => {
        resolve(response.statusCode ?? 0);
        request.destroy();
      });
      ws.on('open', () => {
        ws.terminate();
        reject(new Error('the upgrade was accepted'));
      });
    });
  }

  function send(client: Client, message: unknown): void {
    client.ws.send(JSON.stringify(message));
  }

  function ignored(): unknown[][] {
    return callsOf(warn, 'socket: ignored message');
  }

  async function waitIgnored(count: number): Promise<void> {
    await vi.waitFor(() => expect(ignored()).toHaveLength(count), { timeout: 5_000 });
  }

  /**
   * Waits for the test's first failRequests call (a close job) and for it to finish. The calls
   * of earlier tests are reset: their afterEach waits for every close.
   */
  async function closeHandled(): Promise<unknown[]> {
    const mock = vi.mocked(failRequests).mock;
    await vi.waitFor(() => expect(mock.calls.length).toBeGreaterThanOrEqual(1), {
      timeout: 5_000,
    });
    await Promise.resolve(mock.results[0]?.value).catch(() => undefined);
    return mock.calls[0] ?? [];
  }

  /** Waits until the server has the registry entry's socket CLOSING (after a takeover). */
  async function waitClosing(entry: RuntimeSocket | undefined): Promise<void> {
    expect(entry).toBeDefined();
    await vi.waitFor(() => expect(entry?.socket.readyState).toBe(CLOSING));
  }

  function raceClose(client: Client, event: Promise<unknown>): Promise<unknown> {
    return Promise.race([
      event,
      client.closed.then(({ code }) => {
        throw new Error(`the client closed with ${code}`);
      }),
    ]);
  }

  function nextEvent(client: Client, name: 'ping' | 'pong'): Promise<void> {
    return new Promise((resolve) => client.ws.once(name, () => resolve()));
  }

  /** One ping tick of the server; resolves when the client got the ping. */
  async function tick(client: Client): Promise<void> {
    const ping = nextEvent(client, 'ping');
    await vi.advanceTimersByTimeAsync(PING_MS);
    await raceClose(client, ping);
  }

  /** The client's ping answered: every frame the client sent before it has reached the server. */
  async function barrier(client: Client): Promise<void> {
    const pong = nextEvent(client, 'pong');
    client.ws.ping();
    await raceClose(client, pong);
  }

  /** GET /api/grading-requests for this login. */
  async function requestsOf(cookie: string): Promise<GradingRequest[]> {
    const response = await listGradingRequests(
      new NextRequest(`${BASE}/grading-requests`, { headers: cookieHeader(cookie) }),
    );
    expect(response.status).toBe(200);
    return ((await response.json()) as { requests: GradingRequest[] }).requests;
  }

  /** The listed request with this id, or undefined. */
  async function listed(cookie: string, id: string): Promise<GradingRequest | undefined> {
    return (await requestsOf(cookie)).find((request) => request.id === id);
  }

  /** Waits until the listed request answers this progress. */
  async function waitForProgress(
    cookie: string,
    id: string,
    progress: { done: number; total: number },
  ): Promise<void> {
    await vi.waitFor(async () => expect((await listed(cookie, id))?.progress).toEqual(progress), {
      timeout: 5_000,
      interval: 20,
    });
  }

  /** A connected Runtime with a request sent on it and turned running. */
  async function runningRequest(
    tag: string,
  ): Promise<{ account: Account; created: Created; client: Client; request: GradingRequest }> {
    const acc = await account(tag);
    const made = await created(acc.cookie);
    const client = await connect(made.token, made.runtime.id);
    const request = await started(acc.cookie, made.runtime.id);
    send(client, { type: 'started', requestId: request.id });
    await waitForRow(request.id, { status: 'running' });
    return { account: acc, created: made, client, request };
  }

  // Connect and online

  it('SOCK-I-01: a valid token opens the socket; online while open, offline after close', async () => {
    const { user, cookie } = await account('sock-i-01');
    const a = await created(cookie, 'made-up a');
    const b = await created(cookie, 'made-up b');
    const client = await connect(a.token, a.runtime.id);
    const online = async () =>
      new Map((await runtimesOf(cookie)).map((runtime) => [runtime.id, runtime.online]));
    expect(await online()).toEqual(
      new Map([
        [a.runtime.id, true],
        [b.runtime.id, false],
      ]),
    );

    client.ws.close();
    await client.closed;
    await vi.waitFor(() => expect(registryEntry(a.runtime.id)).toBeUndefined());
    expect((await online()).get(a.runtime.id)).toBe(false);
    expect(callsOf(info, 'socket: connected')).toEqual([
      ['socket: connected', expect.objectContaining({ userId: user.id, runtimeId: a.runtime.id })],
    ]);
    expect(callsOf(info, 'socket: closed')).toEqual([
      ['socket: closed', expect.objectContaining({ runtimeId: a.runtime.id })],
    ]);
  });

  it('SOCK-I-02: the socket path with a query string opens too', async () => {
    const { cookie } = await account('sock-i-02');
    const { runtime, token } = await created(cookie);
    const client = await connect(token, runtime.id, { path: `${SOCKET_PATH}?x=1` });
    expect(client.ws.readyState).toBe(WebSocket.OPEN);
    expect(registryEntry(runtime.id)).toBeDefined();
  });

  it('SOCK-I-03: an unknown, a revoked and a malformed token answer 401 and register nothing', async () => {
    const { cookie } = await account('sock-i-03');
    const revoked = await created(cookie);
    expect((await revoke(cookie, revoked.runtime.id)).status).toBe(204);
    const unknown = wellFormedToken();
    const malformed = `ssr_${randomBytes(8).toString('base64url')}`;
    for (const token of [unknown, revoked.token, malformed]) {
      warn.mockClear();
      expect(await refusedStatus(`Bearer ${token}`), token).toBe(401);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[0]).toBe('runtimes: invalid token');
      expect(logged(warn)).not.toContain(token);
      expect(logged(warn)).not.toContain(sha256(token));
    }
    expect(registryEntry(revoked.runtime.id)).toBeUndefined();
    expect(other).not.toHaveBeenCalled();
    // The token is refused while the row stays (SELECT *: a missing column is a missing value).
    const [row] = await query<Record<string, unknown>>('SELECT * FROM runtimes WHERE id = $1', [
      revoked.runtime.id,
    ]);
    expect(row, 'the revoked Runtime’s row').toBeDefined();
    expect(row?.revoked_at).toBeInstanceOf(Date);
  });

  it('SOCK-I-04: a valid token on an upgrade with no WebSocket key answers 400 and registers nothing', async () => {
    const { cookie } = await account('sock-i-04');
    const { runtime, token } = await created(cookie);
    const text = await rawUpgrade(await port(), SOCKET_PATH, `Bearer ${token}`, { key: false });
    expect(text.startsWith('HTTP/1.1 400')).toBe(true);
    expect(registryEntry(runtime.id)).toBeUndefined();
  });

  // Grading over the socket

  it('SOCK-I-05: a start sends exactly one grade to the connected daemon', async () => {
    const { cookie } = await account('sock-i-05');
    const { runtime, token } = await created(cookie);
    const client = await connect(token, runtime.id);
    const request = await started(cookie, runtime.id);
    await vi.waitFor(() => expect(client.messages).toHaveLength(1));
    expect(client.messages[0]).toEqual({ type: 'grade', requestId: request.id, options: DEFAULTS });
    expect(Object.keys(client.messages[0] as object).sort()).toEqual([
      'options',
      'requestId',
      'type',
    ]);
  });

  it('SOCK-I-30: a start without a model reaches the daemon with exactly the three limits', async () => {
    const { cookie } = await account('sock-i-30');
    const { runtime, token } = await created(cookie);
    const client = await connect(token, runtime.id);
    const response = await start(cookie, runtime.id, {});
    expect(response.status).toBe(202);
    const { request } = (await response.json()) as { request: GradingRequest };
    await vi.waitFor(() => expect(client.messages).toHaveLength(1));
    const message = client.messages[0] as { options?: object };
    expect(message).toEqual({
      type: 'grade',
      requestId: request.id,
      options: { days: 7, skipChangedWithinMinutes: 30, limit: 20 },
    });
    expect(Object.keys(message.options ?? {}).sort()).toEqual([
      'days',
      'limit',
      'skipChangedWithinMinutes',
    ]);
  });

  it('SOCK-I-06: started turns it running; done turns it done with uploaded from this Runtime', async () => {
    const { cookie } = await account('sock-i-06');
    const a = await created(cookie, 'made-up a');
    const b = await created(cookie, 'made-up b');
    // Before the request: not counted.
    await upload(a.token, 1);
    const client = await connect(a.token, a.runtime.id);
    const request = await started(cookie, a.runtime.id);

    send(client, { type: 'started', requestId: request.id });
    await waitForRow(request.id, { status: 'running' });
    await upload(a.token, 2);
    // Another Runtime of the user in the same time: not counted.
    await upload(b.token, 1);
    send(client, {
      type: 'done',
      requestId: request.id,
      counts: { graded: 2, skipped: 1, failed: 0 },
    });
    await waitForRow(request.id, { status: 'done' });
    const row = await requestRow(request.id);
    expect(row?.counts).toEqual({ graded: 2, skipped: 1, failed: 0, uploaded: 2 });
    expect(row?.finished_at).toBeInstanceOf(Date);
    expect(row?.error).toBeNull();
  });

  it('SOCK-I-07: failed from waiting and from running stores the error as sent', async () => {
    const { cookie } = await account('sock-i-07');
    const a = await created(cookie, 'made-up a');
    const b = await created(cookie, 'made-up b');
    const clientA = await connect(a.token, a.runtime.id);
    const clientB = await connect(b.token, b.runtime.id);
    const waiting = await started(cookie, a.runtime.id);
    const running = await started(cookie, b.runtime.id);
    send(clientB, { type: 'started', requestId: running.id });
    await waitForRow(running.id, { status: 'running' });

    const texts = ['<b>made-up</b> failure\nsecond line', 'made-up failure café'];
    send(clientA, { type: 'failed', requestId: waiting.id, error: texts[0] });
    send(clientB, { type: 'failed', requestId: running.id, error: texts[1] });
    await waitForRow(waiting.id, { status: 'failed', error: texts[0] });
    await waitForRow(running.id, { status: 'failed', error: texts[1] });
    expect((await requestRow(waiting.id))?.finished_at).toBeInstanceOf(Date);

    expect((await started(cookie, a.runtime.id)).status).toBe('waiting');
  });

  it('SOCK-I-08: a done sent right before a close is applied before the close', async () => {
    const { cookie } = await account('sock-i-08');
    const { runtime, token } = await created(cookie);
    const client = await connect(token, runtime.id);
    const request = await started(cookie, runtime.id);
    send(client, { type: 'started', requestId: request.id });
    await waitForRow(request.id, { status: 'running' });

    send(client, {
      type: 'done',
      requestId: request.id,
      counts: { graded: 1, skipped: 0, failed: 0 },
    });
    client.ws.close();
    await client.closed;
    await waitForRow(request.id, { status: 'done', error: null });
  });

  it('SOCK-I-25: a close after an ignored done while waiting fails the request', async () => {
    const { cookie } = await account('sock-i-25');
    const { runtime, token } = await created(cookie);
    const client = await connect(token, runtime.id);
    const request = await started(cookie, runtime.id);

    send(client, {
      type: 'done',
      requestId: request.id,
      counts: { graded: 1, skipped: 0, failed: 0 },
    });
    await waitIgnored(1);
    expect(await requestRow(request.id)).toMatchObject({ status: 'waiting' });

    client.ws.close();
    await client.closed;
    await waitForRow(request.id, { status: 'failed', error: 'Runtime disconnected' });
    expect((await requestRow(request.id))?.finished_at).toBeInstanceOf(Date);
  });

  // Ignored messages

  it('SOCK-I-09: a message in the wrong status is ignored with a warning', async () => {
    const { cookie } = await account('sock-i-09');
    const { runtime, token } = await created(cookie);
    const client = await connect(token, runtime.id);
    const request = await started(cookie, runtime.id);
    const counts = { graded: 1, skipped: 0, failed: 0 };
    const requestId = request.id;

    send(client, { type: 'done', requestId, counts });
    await waitIgnored(1);
    expect(await requestRow(requestId)).toMatchObject({ status: 'waiting', counts: null });

    send(client, { type: 'started', requestId });
    await waitForRow(requestId, { status: 'running' });
    send(client, { type: 'started', requestId });
    await waitIgnored(2);
    expect(await requestRow(requestId)).toMatchObject({ status: 'running' });

    send(client, { type: 'done', requestId, counts });
    await waitForRow(requestId, { status: 'done' });
    const done = await requestRow(requestId);
    send(client, { type: 'started', requestId });
    send(client, { type: 'done', requestId, counts: { graded: 9, skipped: 9, failed: 9 } });
    send(client, { type: 'failed', requestId, error: 'made-up late failure' });
    await waitIgnored(5);
    expect(await requestRow(requestId)).toEqual(done);

    const runtimeId = runtime.id;
    expect(ignored()).toEqual([
      ['socket: ignored message', { runtimeId, type: 'done' }],
      ['socket: ignored message', { runtimeId, type: 'started' }],
      ['socket: ignored message', { runtimeId, type: 'started' }],
      ['socket: ignored message', { runtimeId, type: 'done' }],
      ['socket: ignored message', { runtimeId, type: 'failed' }],
    ]);
    expect(client.ws.readyState).toBe(WebSocket.OPEN);
  });

  it('SOCK-I-10: a message for another Runtime’s request is ignored', async () => {
    const { cookie } = await account('sock-i-10');
    const other = await account('sock-i-10-other');
    const a = await created(cookie, 'made-up a');
    const b = await created(cookie, 'made-up b');
    const theirs = await created(other.cookie, 'made-up theirs');
    await connect(a.token, a.runtime.id);
    const clientB = await connect(b.token, b.runtime.id);
    const clientTheirs = await connect(theirs.token, theirs.runtime.id);
    const request = await started(cookie, a.runtime.id);
    const before = await requestRow(request.id);
    const requestId = request.id;

    const messages = [
      { type: 'started', requestId },
      { type: 'done', requestId, counts: { graded: 1, skipped: 0, failed: 0 } },
      { type: 'failed', requestId, error: 'made-up failure' },
      { type: 'progress', requestId, done: 1, total: 2 },
    ];
    for (const message of messages) send(clientB, message);
    await waitIgnored(4);
    for (const message of messages) send(clientTheirs, message);
    await waitIgnored(8);

    expect(await requestRow(requestId)).toEqual(before);
    expect(before?.status).toBe('waiting');
    expect(ignored()).toEqual([
      ...messages.map(({ type }) => ['socket: ignored message', { runtimeId: b.runtime.id, type }]),
      ...messages.map(({ type }) => [
        'socket: ignored message',
        { runtimeId: theirs.runtime.id, type },
      ]),
    ]);
    expect(clientB.ws.readyState).toBe(WebSocket.OPEN);
    expect(clientTheirs.ws.readyState).toBe(WebSocket.OPEN);
  });

  it('SOCK-I-11: a message for an unknown uuid is ignored, for each type', async () => {
    const { cookie } = await account('sock-i-11');
    const { runtime, token } = await created(cookie);
    const client = await connect(token, runtime.id);
    const request = await started(cookie, runtime.id);
    const before = await requestRow(request.id);
    const messages = [
      { type: 'started', requestId: randomUUID() },
      { type: 'done', requestId: randomUUID(), counts: { graded: 1, skipped: 0, failed: 0 } },
      { type: 'failed', requestId: randomUUID(), error: 'made-up failure' },
      { type: 'progress', requestId: randomUUID(), done: 1, total: 2 },
    ];
    for (const message of messages) send(client, message);
    await waitIgnored(4);
    expect(ignored()).toEqual(
      messages.map(({ type }) => ['socket: ignored message', { runtimeId: runtime.id, type }]),
    );
    expect(await requestRow(request.id)).toEqual(before);
    for (const { requestId } of messages) expect(await requestRow(requestId)).toBeUndefined();
    expect(client.ws.readyState).toBe(WebSocket.OPEN);
  });

  it('SOCK-I-12: a message on a new connection for a request sent on an earlier one is ignored', async () => {
    const { cookie } = await account('sock-i-12');
    const { runtime, token } = await created(cookie);
    const first = await connect(token, runtime.id, { hold: true });
    const firstEntry = registryEntry(runtime.id);
    first.raw()?.pause();
    const request = await started(cookie, runtime.id);

    const second = await connect(token, runtime.id);
    await waitClosing(firstEntry);
    send(second, { type: 'started', requestId: request.id });
    send(second, { type: 'progress', requestId: request.id, done: 1, total: 2 });
    await waitIgnored(2);
    expect(ignored().map((call) => (call[1] as { type: string }).type)).toEqual([
      'started',
      'progress',
    ]);
    expect(await requestRow(request.id)).toMatchObject({ status: 'waiting' });
    expect(second.ws.readyState).toBe(WebSocket.OPEN);

    first.raw()?.resume();
    expect((await first.closed).code).toBe(4409);
    await waitForRow(request.id, { status: 'failed', error: 'Runtime disconnected' });
  });

  // Bad messages

  it('SOCK-I-14: a bad message closes the socket with 4400 and fails the request sent on it', async () => {
    const { user, cookie } = await account('sock-i-14');
    const { runtime, token } = await created(cookie);
    const done = await insertRequest(user.id, runtime.id, 'done');
    const doneBefore = await requestRow(done);
    const counts = { graded: 1, skipped: 0, failed: 0 };
    const cases: [name: string, send: (client: Client, id: string) => void, text: boolean][] = [
      ['invalid JSON', (client) => client.ws.send('{"type":'), true],
      [
        'an array',
        (client, id) => client.ws.send(`[{"type":"started","requestId":"${id}"}]`),
        true,
      ],
      ['an unknown type', (client, id) => send(client, { type: 'grade', requestId: id }), true],
      ['a non-uuid requestId', (client) => send(client, { type: 'started', requestId: 'x' }), true],
      [
        'a count of -1',
        (client, id) =>
          send(client, { type: 'done', requestId: id, counts: { ...counts, graded: -1 } }),
        true,
      ],
      [
        'an uploaded count',
        (client, id) =>
          send(client, { type: 'done', requestId: id, counts: { ...counts, uploaded: 1 } }),
        true,
      ],
      [
        'an error of 201 characters',
        (client, id) => send(client, { type: 'failed', requestId: id, error: 'e'.repeat(201) }),
        true,
      ],
      [
        'an error with a NUL',
        (client, id) =>
          send(client, { type: 'failed', requestId: id, error: 'made-up\u0000failure' }),
        true,
      ],
      [
        'an extra key',
        (client, id) => send(client, { type: 'started', requestId: id, extra: 1 }),
        true,
      ],
      [
        'a binary frame',
        (client, id) =>
          client.ws.send(Buffer.from(JSON.stringify({ type: 'started', requestId: id })), {
            binary: true,
          }),
        false,
      ],
    ];
    for (const [name, sendBad, text] of cases) {
      const client = await connect(token, runtime.id);
      const request = await started(cookie, runtime.id);
      warn.mockClear();
      sendBad(client, request.id);
      expect((await client.closed).code, name).toBe(4400);
      if (text) {
        expect(callsOf(warn, 'socket: bad message'), name).toEqual([
          ['socket: bad message', { runtimeId: runtime.id }],
        ]);
      }
      await waitForRow(request.id, { status: 'failed', error: 'Runtime disconnected' });
    }
    expect(await requestRow(done)).toEqual(doneBefore);
  });

  it('SOCK-I-28: done with estimatedCostUsd stores the cost in the row counts', async () => {
    const { cookie } = await account('sock-i-28');
    const { runtime, token } = await created(cookie);
    const client = await connect(token, runtime.id);

    const first = await started(cookie, runtime.id);
    send(client, { type: 'started', requestId: first.id });
    await raceClose(client, waitForRow(first.id, { status: 'running' }));
    send(client, {
      type: 'done',
      requestId: first.id,
      counts: { graded: 2, skipped: 1, failed: 0, estimatedCostUsd: 0.31 },
    });
    await raceClose(client, waitForRow(first.id, { status: 'done' }));
    expect((await requestRow(first.id))?.counts).toEqual({
      graded: 2,
      skipped: 1,
      failed: 0,
      uploaded: 0,
      estimatedCostUsd: 0.31,
    });

    const second = await started(cookie, runtime.id);
    send(client, { type: 'started', requestId: second.id });
    await raceClose(client, waitForRow(second.id, { status: 'running' }));
    send(client, {
      type: 'done',
      requestId: second.id,
      counts: { graded: 0, skipped: 0, failed: 0, estimatedCostUsd: 0 },
    });
    await raceClose(client, waitForRow(second.id, { status: 'done' }));
    expect((await requestRow(second.id))?.counts).toEqual({
      graded: 0,
      skipped: 0,
      failed: 0,
      uploaded: 0,
      estimatedCostUsd: 0,
    });

    await barrier(client);
    expect(client.ws.readyState).toBe(WebSocket.OPEN);
    expect(callsOf(warn, 'socket: bad message')).toEqual([]);
  });

  it('SOCK-I-29: a bad estimatedCostUsd closes with 4400 and fails the request sent on it', async () => {
    const { user, cookie } = await account('sock-i-29');
    const { runtime, token } = await created(cookie);
    const done = await insertRequest(user.id, runtime.id, 'done');
    const doneBefore = await requestRow(done);
    const counts = { graded: 1, skipped: 0, failed: 0 };
    const cases: [name: string, counts: Record<string, unknown>][] = [
      ['a cost of -1', { ...counts, estimatedCostUsd: -1 }],
      ['a string cost', { ...counts, estimatedCostUsd: '0.31' }],
      ['a cost with an uploaded count', { ...counts, estimatedCostUsd: 0.31, uploaded: 1 }],
    ];
    for (const [name, badCounts] of cases) {
      const client = await connect(token, runtime.id);
      const request = await started(cookie, runtime.id);
      warn.mockClear();
      send(client, { type: 'done', requestId: request.id, counts: badCounts });
      expect((await client.closed).code, name).toBe(4400);
      expect(callsOf(warn, 'socket: bad message'), name).toEqual([
        ['socket: bad message', { runtimeId: runtime.id }],
      ]);
      await waitForRow(request.id, { status: 'failed', error: 'Runtime disconnected' });
    }
    expect(await requestRow(done)).toEqual(doneBefore);
  });

  it('SOCK-I-15: a message over 64 KB closes with 1009; one of exactly 64 KB is handled', async () => {
    const { cookie } = await account('sock-i-15');
    const { runtime, token } = await created(cookie);
    const client = await connect(token, runtime.id);
    const request = await started(cookie, runtime.id);

    const json = JSON.stringify({ type: 'started', requestId: request.id });
    const padded = json + ' '.repeat(MAX_MESSAGE_BYTES - Buffer.byteLength(json, 'utf8'));
    expect(Buffer.byteLength(padded, 'utf8')).toBe(MAX_MESSAGE_BYTES);
    client.ws.send(padded);
    await waitForRow(request.id, { status: 'running' });

    client.ws.send('x'.repeat(MAX_MESSAGE_BYTES + 1));
    expect((await client.closed).code).toBe(1009);
    await waitForRow(request.id, { status: 'failed', error: 'Runtime disconnected' });
  });

  // Close, takeover, revoke

  it('SOCK-I-23: a failing job is logged without detail and does not block the next one', async () => {
    const { cookie } = await account('sock-i-23');
    const { runtime, token } = await created(cookie);
    const client = await connect(token, runtime.id);
    const request = await started(cookie, runtime.id);
    const sentinel = `made-up-sentinel-${randomUUID()}`;
    vi.mocked(markStarted).mockRejectedValueOnce(
      Object.assign(new Error('made-up statement failure'), {
        code: 'XX000',
        detail: `made-up detail ${sentinel}`,
      }),
    );

    send(client, { type: 'started', requestId: request.id });
    await vi.waitFor(() => expect(callsOf(error, 'socket: internal error')).toHaveLength(1));
    expect(allLogs()).not.toContain(sentinel);
    expect(client.ws.readyState).toBe(WebSocket.OPEN);

    send(client, { type: 'failed', requestId: request.id, error: 'made-up failure after' });
    await waitForRow(request.id, { status: 'failed', error: 'made-up failure after' });
  });

  it('SOCK-I-16: a close fails the open requests sent on it and nothing else', async () => {
    const { user, cookie } = await account('sock-i-16');
    const a = await created(cookie, 'made-up a');
    const b = await created(cookie, 'made-up b');
    const c = await created(cookie, 'made-up c');
    const done = await insertRequest(user.id, a.runtime.id, 'done');
    const failed = await insertRequest(user.id, a.runtime.id, 'failed');
    const clientA = await connect(a.token, a.runtime.id);
    const clientB = await connect(b.token, b.runtime.id);
    const clientC = await connect(c.token, c.runtime.id);
    const waiting = await started(cookie, a.runtime.id);
    const running = await started(cookie, b.runtime.id);
    const untouched = await started(cookie, c.runtime.id);
    send(clientB, { type: 'started', requestId: running.id });
    await waitForRow(running.id, { status: 'running' });
    const before = new Map<string, RequestRow | undefined>();
    for (const id of [done, failed, untouched.id]) before.set(id, await requestRow(id));

    clientA.ws.close();
    clientB.ws.close();
    await clientA.closed;
    await clientB.closed;
    for (const id of [waiting.id, running.id]) {
      await waitForRow(id, { status: 'failed', error: 'Runtime disconnected' });
      expect((await requestRow(id))?.finished_at).toBeInstanceOf(Date);
    }
    for (const [id, row] of before) expect(await requestRow(id), id).toEqual(row);
    expect(clientC.ws.readyState).toBe(WebSocket.OPEN);
  });

  it('SOCK-I-17: a second connection closes the first with 4409 and takes over', async () => {
    const { cookie } = await account('sock-i-17');
    const { runtime, token } = await created(cookie);
    const first = await connect(token, runtime.id);
    const request = await started(cookie, runtime.id);
    await vi.waitFor(() => expect(first.messages).toHaveLength(1));

    const second = await connect(token, runtime.id);
    expect((await first.closed).code).toBe(4409);
    await closeHandled();
    expect(registryEntry(runtime.id)).toBeDefined();
    expect((await runtimesOf(cookie)).find((item) => item.id === runtime.id)?.online).toBe(true);
    await waitForRow(request.id, { status: 'failed', error: 'Runtime disconnected' });

    const next = await started(cookie, runtime.id);
    await vi.waitFor(() => expect(second.messages).toHaveLength(1));
    expect(second.messages[0]).toMatchObject({ type: 'grade', requestId: next.id });
    expect(first.messages).toHaveLength(1);
  });

  it('SOCK-I-13: a message on a socket the server is closing is ignored', async () => {
    const { cookie } = await account('sock-i-13');
    const { runtime, token } = await created(cookie);
    const first = await connect(token, runtime.id, { hold: true });
    const firstEntry = registryEntry(runtime.id);
    const request = await started(cookie, runtime.id);
    send(first, { type: 'started', requestId: request.id });
    await waitForRow(request.id, { status: 'running' });
    first.raw()?.pause();

    await connect(token, runtime.id);
    await waitClosing(firstEntry);
    send(first, {
      type: 'done',
      requestId: request.id,
      counts: { graded: 1, skipped: 0, failed: 0 },
    });
    first.raw()?.resume();
    await first.closed;
    await waitForRow(request.id, { status: 'failed', error: 'Runtime disconnected' });
  });

  it('SOCK-I-24: the old connection’s close fails only its own requests', async () => {
    const { cookie } = await account('sock-i-24');
    const { runtime, token } = await created(cookie);
    const first = await connect(token, runtime.id, { hold: true });
    const firstEntry = registryEntry(runtime.id);
    first.raw()?.pause();

    const second = await connect(token, runtime.id);
    const secondEntry = registryEntry(runtime.id);
    await waitClosing(firstEntry);
    const request = await started(cookie, runtime.id);
    await vi.waitFor(() => expect(second.messages).toHaveLength(1));

    first.raw()?.resume();
    await first.closed;
    expect(await closeHandled()).toEqual([[], 'Runtime disconnected']);
    expect(await requestRow(request.id)).toMatchObject({ status: 'waiting' });
    expect(secondEntry).toBeDefined();
    expect(registryEntry(runtime.id)).toBe(secondEntry);
    expect(registryEntry(runtime.id)).not.toBe(firstEntry);
  });

  it('SOCK-I-18: revoke closes the socket with 4401 and the request stays Runtime revoked', async () => {
    const { cookie } = await account('sock-i-18');
    const { runtime, token } = await created(cookie);
    const client = await connect(token, runtime.id);
    const request = await started(cookie, runtime.id);

    expect((await revoke(cookie, runtime.id)).status).toBe(204);
    expect((await client.closed).code).toBe(4401);
    await vi.waitFor(() => expect(registryEntry(runtime.id)).toBeUndefined());
    await closeHandled();
    expect(await requestRow(request.id)).toMatchObject({
      status: 'failed',
      error: 'Runtime revoked',
      runtime_id: runtime.id,
    });
  });

  it('SOCK-I-26: a close fails a request sent on it, whatever its runtime_id (the close does not filter on it)', async () => {
    const { cookie } = await account('sock-i-26');
    const { runtime, token } = await created(cookie);
    const client = await connect(token, runtime.id);
    const request = await started(cookie, runtime.id);
    // A NULL runtime_id, as on a row written before revoking kept the Runtime's row.
    await query('UPDATE grading_requests SET runtime_id = NULL WHERE id = $1', [request.id]);

    client.ws.close();
    await client.closed;
    await closeHandled();
    expect(await requestRow(request.id)).toMatchObject({
      status: 'failed',
      error: 'Runtime disconnected',
      runtime_id: null,
    });
  });

  it('SOCK-I-27: a Runtime revoked during the upgrade’s token lookup is closed with 4401', async () => {
    const { cookie } = await account('sock-i-27');
    const { runtime, token } = await created(cookie);
    const actual = await vi.importActual<typeof import('./runtimes.ts')>('./runtimes.ts');
    // The token is found, then the revoke commits before the socket is registered.
    vi.mocked(runtimeForAuthorization).mockImplementationOnce(async (header) => {
      const found = await actual.runtimeForAuthorization(header);
      expect((await revoke(cookie, runtime.id)).status).toBe(204);
      return found;
    });

    const client = await connect(token, runtime.id);
    await vi.waitFor(() => expect(registryEntry(runtime.id)).toBeUndefined(), { timeout: 5_000 });
    expect((await client.closed).code).toBe(4401);
    expect((await runtimesOf(cookie)).some((item) => item.id === runtime.id)).toBe(false);
    // Read with SELECT *, so a missing revoked_at column shows as a missing value.
    const [row] = await query<Record<string, unknown>>('SELECT * FROM runtimes WHERE id = $1', [
      runtime.id,
    ]);
    expect(row, 'the revoked Runtime’s row').toBeDefined();
    expect(row?.revoked_at).toBeInstanceOf(Date);
  });

  // Ping and pong (fake timers)

  it('SOCK-I-19: a daemon that answers no ping is terminated at the third tick', async () => {
    const { cookie } = await account('sock-i-19');
    const { runtime, token } = await created(cookie);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const client = await connect(token, runtime.id, { autoPong: false });
    const request = await started(cookie, runtime.id);

    await tick(client);
    await tick(client);
    expect(client.ws.readyState).toBe(WebSocket.OPEN);
    await vi.advanceTimersByTimeAsync(PING_MS);
    expect((await client.closed).code).toBe(1006);

    vi.useRealTimers();
    await waitForRow(request.id, { status: 'failed', error: 'Runtime disconnected' });
  });

  it('SOCK-I-20: a daemon that answers every ping stays open', async () => {
    const { cookie } = await account('sock-i-20');
    const { runtime, token } = await created(cookie);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const client = await connect(token, runtime.id);
    for (let i = 0; i < 5; i += 1) {
      await tick(client);
      await barrier(client);
    }
    expect(client.ws.readyState).toBe(WebSocket.OPEN);
  });

  it('SOCK-I-21: a pong resets the count of missed pings', async () => {
    const { cookie } = await account('sock-i-21');
    const { runtime, token } = await created(cookie);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const client = await connect(token, runtime.id, { autoPong: false });

    await tick(client);
    await tick(client);
    client.ws.pong();
    await barrier(client);
    await tick(client);
    expect(client.ws.readyState).toBe(WebSocket.OPEN);
    await tick(client);
    expect(client.ws.readyState).toBe(WebSocket.OPEN);
    await vi.advanceTimersByTimeAsync(PING_MS);
    expect((await client.closed).code).toBe(1006);
  });

  // Logs

  // Progress (docs/tech/web.md 1.4)

  it('SOCK-I-31: progress after started is answered by the list, the next replaces it, and the row is unchanged', async () => {
    const { account: acc, client, request } = await runningRequest('sock-i-31');
    const before = await requestRow(request.id);

    send(client, { type: 'progress', requestId: request.id, done: 1, total: 2 });
    await waitForProgress(acc.cookie, request.id, { done: 1, total: 2 });
    expect(await requestRow(request.id)).toEqual(before);

    send(client, { type: 'progress', requestId: request.id, done: 2, total: 2 });
    await waitForProgress(acc.cookie, request.id, { done: 2, total: 2 });
    expect(await requestRow(request.id)).toEqual(before);
    expect((await listed(acc.cookie, request.id))?.status).toBe('running');
    expect(client.ws.readyState).toBe(WebSocket.OPEN);
  });

  it('SOCK-I-32: done or failed after progress answers counts or error and no progress', async () => {
    const { account: acc, created: made, client, request } = await runningRequest('sock-i-32');
    send(client, { type: 'progress', requestId: request.id, done: 1, total: 2 });
    await waitForProgress(acc.cookie, request.id, { done: 1, total: 2 });
    send(client, {
      type: 'done',
      requestId: request.id,
      counts: { graded: 2, skipped: 0, failed: 0 },
    });
    await waitForRow(request.id, { status: 'done' });
    const done = await listed(acc.cookie, request.id);
    expect(done?.counts).toEqual({ graded: 2, skipped: 0, failed: 0, uploaded: 0 });
    expect(done !== undefined && 'progress' in done).toBe(false);
    send(client, { type: 'progress', requestId: request.id, done: 2, total: 2 });
    await waitIgnored(1);
    expect(ignored()).toEqual([
      ['socket: ignored message', { runtimeId: made.runtime.id, type: 'progress' }],
    ]);
    const late = await listed(acc.cookie, request.id);
    expect(late !== undefined && 'progress' in late).toBe(false);

    const second = await started(acc.cookie, made.runtime.id);
    send(client, { type: 'started', requestId: second.id });
    await waitForRow(second.id, { status: 'running' });
    send(client, { type: 'progress', requestId: second.id, done: 1, total: 3 });
    await waitForProgress(acc.cookie, second.id, { done: 1, total: 3 });
    send(client, { type: 'failed', requestId: second.id, error: 'made-up failure' });
    await waitForRow(second.id, { status: 'failed' });
    const failed = await listed(acc.cookie, second.id);
    expect(failed?.error).toBe('made-up failure');
    expect(failed !== undefined && 'progress' in failed).toBe(false);
  });

  it('SOCK-I-33: progress sent while waiting is not answered; a report after started is', async () => {
    const { cookie } = await account('sock-i-33');
    const { runtime, token } = await created(cookie);
    const client = await connect(token, runtime.id);
    const request = await started(cookie, runtime.id);

    send(client, { type: 'progress', requestId: request.id, done: 1, total: 2 });
    await barrier(client);
    const waiting = await listed(cookie, request.id);
    expect(waiting?.status).toBe('waiting');
    expect(waiting !== undefined && 'progress' in waiting).toBe(false);
    expect(client.ws.readyState).toBe(WebSocket.OPEN);

    send(client, { type: 'started', requestId: request.id });
    await waitForRow(request.id, { status: 'running' });
    send(client, { type: 'progress', requestId: request.id, done: 1, total: 3 });
    await waitForProgress(cookie, request.id, { done: 1, total: 3 });
  });

  it('SOCK-I-34: progress from another Runtime, another user’s Runtime or for an unknown uuid is ignored', async () => {
    const { account: acc, created: a, client, request } = await runningRequest('sock-i-34');
    const b = await created(acc.cookie, 'made-up b');
    const other = await account('sock-i-34-other');
    const theirs = await created(other.cookie, 'made-up theirs');
    const clientB = await connect(b.token, b.runtime.id);
    const clientTheirs = await connect(theirs.token, theirs.runtime.id);

    send(clientB, { type: 'progress', requestId: request.id, done: 1, total: 2 });
    await waitIgnored(1);
    send(clientTheirs, { type: 'progress', requestId: request.id, done: 1, total: 2 });
    await waitIgnored(2);
    send(client, { type: 'progress', requestId: randomUUID(), done: 1, total: 2 });
    await waitIgnored(3);

    expect(ignored()).toEqual([
      ['socket: ignored message', { runtimeId: b.runtime.id, type: 'progress' }],
      ['socket: ignored message', { runtimeId: theirs.runtime.id, type: 'progress' }],
      ['socket: ignored message', { runtimeId: a.runtime.id, type: 'progress' }],
    ]);
    const row = await listed(acc.cookie, request.id);
    expect(row?.status).toBe('running');
    expect(row !== undefined && 'progress' in row).toBe(false);
    for (const c of [client, clientB, clientTheirs]) expect(c.ws.readyState).toBe(WebSocket.OPEN);
  });

  it('SOCK-I-35: after a takeover the old request answers no progress, and progress for it on the new connection is ignored', async () => {
    const { cookie } = await account('sock-i-35');
    const { runtime, token } = await created(cookie);
    const first = await connect(token, runtime.id, { hold: true });
    const firstEntry = registryEntry(runtime.id);
    const request = await started(cookie, runtime.id);
    send(first, { type: 'started', requestId: request.id });
    await waitForRow(request.id, { status: 'running' });
    send(first, { type: 'progress', requestId: request.id, done: 1, total: 2 });
    await waitForProgress(cookie, request.id, { done: 1, total: 2 });
    first.raw()?.pause();

    const second = await connect(token, runtime.id);
    await waitClosing(firstEntry);
    const replaced = await listed(cookie, request.id);
    expect(replaced?.status).toBe('running');
    expect(replaced !== undefined && 'progress' in replaced).toBe(false);
    send(second, { type: 'progress', requestId: request.id, done: 2, total: 2 });
    await waitIgnored(1);
    expect(ignored()).toEqual([
      ['socket: ignored message', { runtimeId: runtime.id, type: 'progress' }],
    ]);

    first.raw()?.resume();
    expect((await first.closed).code).toBe(4409);
    await waitForRow(request.id, { status: 'failed', error: 'Runtime disconnected' });
    const failed = await listed(cookie, request.id);
    expect(failed !== undefined && 'progress' in failed).toBe(false);
  });

  it('SOCK-I-36: a close after applied progress fails the request, with no progress', async () => {
    const { account: acc, client, request } = await runningRequest('sock-i-36');
    send(client, { type: 'progress', requestId: request.id, done: 1, total: 2 });
    await waitForProgress(acc.cookie, request.id, { done: 1, total: 2 });

    client.ws.close();
    await client.closed;
    await waitForRow(request.id, { status: 'failed', error: 'Runtime disconnected' });
    const failed = await listed(acc.cookie, request.id);
    expect(failed !== undefined && 'progress' in failed).toBe(false);
  });

  it('SOCK-I-37: revoke after applied progress closes with 4401 and the request is Runtime revoked, with no progress', async () => {
    const { account: acc, created: made, client, request } = await runningRequest('sock-i-37');
    send(client, { type: 'progress', requestId: request.id, done: 1, total: 2 });
    await waitForProgress(acc.cookie, request.id, { done: 1, total: 2 });

    expect((await revoke(acc.cookie, made.runtime.id)).status).toBe(204);
    expect((await client.closed).code).toBe(4401);
    await waitForRow(request.id, { status: 'failed', error: 'Runtime revoked' });
    const failed = await listed(acc.cookie, request.id);
    expect(failed !== undefined && 'progress' in failed).toBe(false);
  });

  it('SOCK-I-38: another user’s list never shows the request or its progress', async () => {
    const { account: acc, client, request } = await runningRequest('sock-i-38');
    const other = await account('sock-i-38-other');
    send(client, { type: 'progress', requestId: request.id, done: 1, total: 2 });
    await waitForProgress(acc.cookie, request.id, { done: 1, total: 2 });

    const theirs = await requestsOf(other.cookie);
    expect(theirs.map((r) => r.id)).not.toContain(request.id);
    expect(theirs.some((r) => 'progress' in r)).toBe(false);
  });

  it('SOCK-I-39: a bad progress after a good one closes with 4400 and fails the open request', async () => {
    const { account: acc, created: made, client, request } = await runningRequest('sock-i-39');
    send(client, { type: 'progress', requestId: request.id, done: 1, total: 2 });
    await waitForProgress(acc.cookie, request.id, { done: 1, total: 2 });
    warn.mockClear();

    send(client, { type: 'progress', requestId: request.id, done: 3, total: 2 });
    expect((await client.closed).code).toBe(4400);
    expect(callsOf(warn, 'socket: bad message')).toEqual([
      ['socket: bad message', { runtimeId: made.runtime.id }],
    ]);
    await waitForRow(request.id, { status: 'failed', error: 'Runtime disconnected' });
  });

  it('SOCK-I-40: no log holds the counts of an applied or an ignored progress', async () => {
    const { account: acc, client, request } = await runningRequest('sock-i-40');
    send(client, { type: 'progress', requestId: request.id, done: 7654321, total: 9876543 });
    await waitForProgress(acc.cookie, request.id, { done: 7654321, total: 9876543 });
    send(client, { type: 'progress', requestId: randomUUID(), done: 1234567, total: 8765432 });
    await waitIgnored(1);

    const logs = allLogs();
    for (const count of ['7654321', '9876543', '1234567', '8765432']) {
      expect(logs).not.toContain(count);
    }
  });

  it('SOCK-I-22: no log holds a token, a hash, the Authorization header or message content', async () => {
    const { cookie } = await account('sock-i-22');
    const a = await created(cookie, 'made-up a');
    const b = await created(cookie, 'made-up b');
    const failureSentinel = `made-up-failure-${randomUUID()}`;
    const badSentinel = `made-up-bad-${randomUUID()}`;
    const unknown = wellFormedToken();

    const client = await connect(a.token, a.runtime.id);
    const first = await started(cookie, a.runtime.id);
    const doneMessage = JSON.stringify({
      type: 'done',
      requestId: first.id,
      counts: { graded: 4, skipped: 2, failed: 1 },
    });
    send(client, { type: 'started', requestId: first.id });
    await waitForRow(first.id, { status: 'running' });
    client.ws.send(doneMessage);
    await waitForRow(first.id, { status: 'done' });
    const second = await started(cookie, a.runtime.id);
    const failedMessage = JSON.stringify({
      type: 'failed',
      requestId: second.id,
      error: failureSentinel,
    });
    client.ws.send(failedMessage);
    await waitForRow(second.id, { status: 'failed' });
    send(client, { type: 'started', requestId: randomUUID() });
    await waitIgnored(1);

    const bad = await connect(b.token, b.runtime.id);
    const badMessage = JSON.stringify({
      type: 'failed',
      requestId: randomUUID(),
      error: badSentinel,
      extra: badSentinel,
    });
    bad.ws.send(badMessage);
    expect((await bad.closed).code).toBe(4400);

    expect(await refusedStatus(`Bearer ${unknown}`)).toBe(401);
    const takeover = await connect(a.token, a.runtime.id);
    expect((await client.closed).code).toBe(4409);
    expect((await revoke(cookie, a.runtime.id)).status).toBe(204);
    expect((await takeover.closed).code).toBe(4401);
    await vi.waitFor(() => expect(registryEntry(a.runtime.id)).toBeUndefined());

    const logs = allLogs();
    for (const token of [a.token, b.token, unknown]) {
      expect(logs).not.toContain(token);
      expect(logs).not.toContain(sha256(token));
    }
    expect(logs).not.toContain('Bearer');
    for (const hidden of [failureSentinel, badSentinel, doneMessage, failedMessage, badMessage]) {
      expect(logs).not.toContain(hidden);
    }
    // The socket and grading-request events hold only ids, counts, codes and types.
    const allowed = new Set(['userId', 'runtimeId', 'requestId', 'type', 'code', 'count']);
    for (const call of [...info.mock.calls, ...warn.mock.calls]) {
      const [first, ...rest] = call as unknown[];
      if (typeof first !== 'string') continue;
      if (!first.startsWith('socket: ') && !first.startsWith('grading-requests: ')) continue;
      if (first === 'socket: error') continue;
      for (const arg of rest) {
        expect(typeof arg, first).toBe('object');
        for (const [key, value] of Object.entries(arg as object)) {
          if (key === 'counts') {
            // Counts only: an object of numbers.
            expect(typeof value, `${first} counts`).toBe('object');
            expect(value, `${first} counts`).not.toBeNull();
            for (const count of Object.values(value as object)) {
              expect(typeof count, `${first} counts`).toBe('number');
            }
            continue;
          }
          expect(allowed.has(key), `${first} ${key}`).toBe(true);
          expect(['string', 'number'], `${first} ${key}`).toContain(typeof value);
        }
      }
    }
  });
});
