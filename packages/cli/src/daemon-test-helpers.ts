// Shared fixtures of the daemon tests (connect, allowlist, upload, grading request, daemon).
// Made-up data only: no real Session content, no real ~/.skill-scope or ~/.claude, no model call.
import { createServer } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

import type { GradedSession, GradeOutput } from '@skill-scope/grader';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';

import type { TerminalInput } from './terminal.ts';

/** A `pickModel` step for fake steps: rejects, so no test reaches the real claude CLI by accident. */
export function refusePick(): Promise<string> {
  return Promise.reject(new Error('pickModel called'));
}

/** A valid made-up Runtime token: `ssr_` + 43 base64url characters. */
export const TOKEN = 'ssr_' + 'A'.repeat(20) + '-_' + 'b'.repeat(21);
/** Another valid made-up Runtime token. */
export const OTHER_TOKEN = 'ssr_' + 'Z'.repeat(43);

// Text that must never appear where a test says "no marker".
export const PLANTED = 'PLANTED-SESSION-TEXT';
export const SESSION_MARKER = 'SESSION-CONTENT-MARKER';
export const ERROR_MARKER = 'ERROR-MESSAGE-MARKER';
export const VALUE_MARKER = 'REJECTED-VALUE-MARKER';

/** `PLANTED-SESSION-TEXT-<field>-<level>`. */
export function planted(field: string, level: string): string {
  return `${PLANTED}-${field}-${level}`;
}

/**
 * A graded output whose every free-text field holds its own planted text: a Skill result, a
 * Subagent result and a Rule File result with a violated and a followed instruction.
 */
export function plantedOutput(
  sessionId = 'planted',
  rulePath = '/home/u/proj/CLAUDE.md',
): GradedSession {
  return {
    status: 'graded',
    sessionId,
    grader: { model: 'sonnet', promptVersion: 'v-test' },
    usage: [{ model: 'claude-sonnet-test', input: 100, output: 20, cacheRead: 5, cacheWrite: 1 }],
    results: [
      {
        target: { kind: 'skill', name: 'tdd' },
        reason: planted('reason', 'skill'),
        invocation: 'used_as_needed',
        execution: 'not_followed',
        evidence: [[3], [5, 1]],
        quote: planted('quote', 'skill'),
        cause: planted('cause', 'skill'),
        suggestion: {
          change: planted('suggestion.change', 'skill'),
          reason: planted('suggestion.reason', 'skill'),
        },
      },
      {
        target: { kind: 'subagent', name: 'reviewer' },
        reason: planted('reason', 'subagent'),
        invocation: 'used_as_needed',
        execution: 'done_poorly',
        evidence: [[7]],
        quote: planted('quote', 'subagent'),
        cause: planted('cause', 'subagent'),
        suggestion: {
          change: planted('suggestion.change', 'subagent'),
          reason: planted('suggestion.reason', 'subagent'),
        },
      },
      {
        target: { kind: 'rule_file', path: rulePath, contentHash: 'c'.repeat(64) },
        reason: planted('reason', 'rule-file'),
        instructions: [
          {
            quote: planted('quote', 'instruction'),
            reason: planted('reason', 'instruction'),
            adherence: 'violated',
            evidence: [[4]],
            cause: planted('cause', 'instruction'),
            suggestion: {
              change: planted('suggestion.change', 'instruction'),
              reason: planted('suggestion.reason', 'instruction'),
            },
          },
          {
            quote: planted('quote', 'followed-instruction'),
            reason: planted('reason', 'followed-instruction'),
            adherence: 'followed',
            evidence: [[2]],
          },
        ],
      },
    ],
  };
}

type Loose = Record<string, unknown>;

/**
 * A copy of `output` with `extra: 'PLANTED-SESSION-TEXT-extra'` on every object level: the
 * output, `grader`, each `usage` row, each result, each `target`, each `suggestion`, each
 * instruction.
 */
export function withExtraKeys(output: GradeOutput): GradeOutput {
  const extra = `${PLANTED}-extra`;
  const copy = structuredClone(output) as unknown as Loose;
  const add = (value: unknown): void => {
    if (typeof value === 'object' && value !== null) (value as Loose).extra = extra;
  };
  add(copy);
  add(copy.grader);
  for (const row of (copy.usage as unknown[] | undefined) ?? []) add(row);
  for (const result of (copy.results as Loose[] | undefined) ?? []) {
    add(result);
    add(result.target);
    add(result.suggestion);
    for (const instruction of (result.instructions as Loose[] | undefined) ?? []) {
      add(instruction);
      add(instruction.suggestion);
    }
  }
  return copy as unknown as GradeOutput;
}

/** A graded output with one Skill result and no model-written text, so the allowlist keeps it as is. */
export function plainOutput(sessionId: string, skillName = 'tdd'): GradedSession {
  return {
    status: 'graded',
    sessionId,
    grader: { model: 'haiku', promptVersion: 'v-test' },
    usage: [],
    results: [
      {
        target: { kind: 'skill', name: skillName },
        reason: '',
        invocation: 'used_as_needed',
        execution: 'followed',
        evidence: [[0]],
      },
    ],
  };
}

// The rules of readOutputs in apps/web/src/server/uploads.ts, copied (never imported). Unlike the
// server, the checker reports every violation instead of stopping at the first one.
const MAX_OUTPUTS = 100;
const MAX_SESSION_ID_LENGTH = 200;
const MAX_TEXT_LENGTH = 1000;
// With the u flag, a surrogate class matches only an unpaired surrogate.
const LONE_SURROGATE_RE = /[\uD800-\uDFFF]/u;

const INVOCATIONS = ['used_as_needed', 'missed', 'unwarranted', 'not_relevant', 'cannot_judge'];
const SKILL_EXECUTIONS = ['followed', 'not_followed', 'cannot_judge'];
const SUBAGENT_EXECUTIONS = ['done_well', 'done_poorly', 'cannot_judge'];
const ADHERENCES = ['followed', 'violated', 'not_applicable', 'cannot_judge'];
const CANNOT_JUDGE_CAUSES = ['grader_failed', 'insufficient_evidence'];

const GRADED_KEYS = ['status', 'sessionId', 'grader', 'usage', 'estimatedCostUsd', 'results'];
const SKIPPED_KEYS = ['status', 'sessionId', 'reason', 'chars', 'limit'];
const GRADER_KEYS = ['model', 'promptVersion'];
const USAGE_KEYS = ['model', 'input', 'output', 'cacheRead', 'cacheWrite'];
const OBJECT_RESULT_KEYS = [
  'target',
  'reason',
  'invocation',
  'execution',
  'evidence',
  'cannotJudgeCause',
  'failure',
  'quote',
  'cause',
  'suggestion',
];
const RULE_FILE_RESULT_KEYS = ['target', 'reason', 'instructions', 'cannotJudgeCause', 'failure'];
const INSTRUCTION_KEYS = [
  'quote',
  'reason',
  'adherence',
  'evidence',
  'cannotJudgeCause',
  'cause',
  'suggestion',
];
const SUGGESTION_KEYS = ['change', 'reason'];

/** Collects the violations of one output or body; each check pushes and never throws. */
function shapeChecker() {
  const problems: string[] = [];
  const fail = (path: string, rule: string): void => {
    problems.push(`${path} ${rule}`);
  };
  const object = (value: unknown, path: string): Loose | undefined => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      fail(path, 'must be an object');
      return undefined;
    }
    return value as Loose;
  };
  const onlyKeys = (fields: Loose, path: string, allowed: readonly string[]): void => {
    for (const key of Object.keys(fields)) {
      if (!allowed.includes(key)) fail(`${path}.${key}`, 'is not allowed');
    }
  };
  const string = (value: unknown, path: string): string | undefined => {
    if (typeof value !== 'string') {
      fail(path, 'must be a string');
      return undefined;
    }
    if (value.includes('\u0000') || LONE_SURROGATE_RE.test(value)) {
      fail(path, 'must not hold NUL or a lone surrogate');
    }
    return value;
  };
  const text = (value: unknown, path: string): void => {
    const s = string(value, path);
    if (s !== undefined && s.length > MAX_TEXT_LENGTH)
      fail(path, 'must be at most 1,000 characters');
  };
  const number = (value: unknown, path: string): void => {
    if (typeof value !== 'number' || !Number.isFinite(value)) fail(path, 'must be a number');
  };
  const label = (value: unknown, path: string, allowed: readonly string[]): string | undefined => {
    if (typeof value !== 'string' || !allowed.includes(value)) {
      fail(path, `must be one of: ${allowed.join(', ')}`);
      return undefined;
    }
    return value;
  };
  const each = (value: unknown, path: string, check: (item: unknown, p: string) => void): void => {
    if (!Array.isArray(value)) {
      fail(path, 'must be an array');
      return;
    }
    value.forEach((item: unknown, k) => check(item, `${path}[${k}]`));
  };
  const evidence = (value: unknown, path: string): void => {
    each(value, path, (item, itemPath) => {
      if (!Array.isArray(item) || item.length === 0 || !item.every((n) => Number.isInteger(n))) {
        fail(itemPath, 'must be a non-empty array of integers');
      }
    });
  };
  // Present means it must pass its check; JSON null never passes.
  const optional = (
    fields: Loose,
    key: string,
    path: string,
    check: (value: unknown, p: string) => void,
  ): void => {
    if (fields[key] !== undefined) check(fields[key], `${path}.${key}`);
  };
  const suggestion = (value: unknown, path: string): void => {
    const fields = object(value, path);
    if (fields === undefined) return;
    onlyKeys(fields, path, SUGGESTION_KEYS);
    text(fields.change, `${path}.change`);
    text(fields.reason, `${path}.reason`);
  };
  const instruction = (value: unknown, path: string): void => {
    const fields = object(value, path);
    if (fields === undefined) return;
    onlyKeys(fields, path, INSTRUCTION_KEYS);
    text(fields.quote, `${path}.quote`);
    text(fields.reason, `${path}.reason`);
    label(fields.adherence, `${path}.adherence`, ADHERENCES);
    evidence(fields.evidence, `${path}.evidence`);
    optional(fields, 'cannotJudgeCause', path, (v, p) => label(v, p, ['insufficient_evidence']));
    optional(fields, 'cause', path, text);
    optional(fields, 'suggestion', path, suggestion);
  };
  const result = (value: unknown, path: string): void => {
    const fields = object(value, path);
    if (fields === undefined) return;
    const target = object(fields.target, `${path}.target`);
    if (target === undefined) return;
    const kind = label(target.kind, `${path}.target.kind`, ['skill', 'subagent', 'rule_file']);
    if (kind === undefined) return;
    if (kind === 'rule_file') {
      onlyKeys(fields, path, RULE_FILE_RESULT_KEYS);
      onlyKeys(target, `${path}.target`, ['kind', 'path', 'contentHash']);
      string(target.path, `${path}.target.path`);
      string(target.contentHash, `${path}.target.contentHash`);
      text(fields.reason, `${path}.reason`);
      each(fields.instructions, `${path}.instructions`, instruction);
      optional(fields, 'cannotJudgeCause', path, (v, p) => label(v, p, ['grader_failed']));
      optional(fields, 'failure', path, string);
      return;
    }
    const executions = kind === 'skill' ? SKILL_EXECUTIONS : SUBAGENT_EXECUTIONS;
    onlyKeys(fields, path, OBJECT_RESULT_KEYS);
    onlyKeys(target, `${path}.target`, ['kind', 'name']);
    string(target.name, `${path}.target.name`);
    text(fields.reason, `${path}.reason`);
    label(fields.invocation, `${path}.invocation`, INVOCATIONS);
    optional(fields, 'execution', path, (v, p) => label(v, p, executions));
    evidence(fields.evidence, `${path}.evidence`);
    optional(fields, 'cannotJudgeCause', path, (v, p) => label(v, p, CANNOT_JUDGE_CAUSES));
    optional(fields, 'failure', path, string);
    optional(fields, 'quote', path, text);
    optional(fields, 'cause', path, text);
    optional(fields, 'suggestion', path, suggestion);
  };
  const usage = (value: unknown, path: string): void => {
    const fields = object(value, path);
    if (fields === undefined) return;
    onlyKeys(fields, path, USAGE_KEYS);
    string(fields.model, `${path}.model`);
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) {
      number(fields[key], `${path}.${key}`);
    }
  };
  const output = (value: unknown, path: string): void => {
    const fields = object(value, path);
    if (fields === undefined) return;
    const status = label(fields.status, `${path}.status`, ['graded', 'skipped']);
    if (status === undefined) return;
    onlyKeys(fields, path, status === 'graded' ? GRADED_KEYS : SKIPPED_KEYS);
    const id = string(fields.sessionId, `${path}.sessionId`);
    if (id !== undefined && (id.length < 1 || id.length > MAX_SESSION_ID_LENGTH)) {
      fail(`${path}.sessionId`, 'must be 1 to 200 characters');
    }
    if (status === 'skipped') {
      label(fields.reason, `${path}.reason`, ['session_too_long']);
      number(fields.chars, `${path}.chars`);
      number(fields.limit, `${path}.limit`);
      return;
    }
    const grader = object(fields.grader, `${path}.grader`);
    if (grader !== undefined) {
      onlyKeys(grader, `${path}.grader`, GRADER_KEYS);
      string(grader.model, `${path}.grader.model`);
      string(grader.promptVersion, `${path}.grader.promptVersion`);
    }
    each(fields.usage, `${path}.usage`, usage);
    optional(fields, 'estimatedCostUsd', path, (v, p) => {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
        fail(p, 'must be a number of at least 0');
      }
    });
    each(fields.results, `${path}.results`, result);
  };
  const body = (value: unknown): void => {
    const fields = object(value, 'body');
    if (fields === undefined) return;
    onlyKeys(fields, 'body', ['outputs']);
    const { outputs } = fields;
    if (!Array.isArray(outputs) || outputs.length < 1 || outputs.length > MAX_OUTPUTS) {
      fail('outputs', 'must be an array of 1 to 100 Grader outputs');
      return;
    }
    outputs.forEach((item: unknown, i) => output(item, `outputs[${i}]`));
  };
  return { problems, output, body };
}

/**
 * Every rule the server's readOutputs applies to one output: keys at every level, labels
 * (`execution` per kind, `cannotJudgeCause` per level), evidence paths, usage numbers, the Session
 * id length, required strings, text of at most 1,000 characters, no NUL or lone surrogate.
 * Returns one line per violation; `[]` when the output passes.
 */
export function checkUploadShape(output: unknown): string[] {
  const checker = shapeChecker();
  checker.output(output, 'output');
  return checker.problems;
}

/** checkUploadShape for a whole upload body: only `outputs`, with 1 to 100 outputs. */
export function checkUploadBody(body: unknown): string[] {
  const checker = shapeChecker();
  checker.body(body);
  return checker.problems;
}

/** A fake `TerminalInput` with scripted answers that records each call. */
export interface FakeInput extends TerminalInput {
  /** The `hidden` flag of each `readLine` call. */
  readLineCalls: boolean[];
  readAllCalls: number;
}

/** `lines` answer `readLine` in order (an Error rejects; past the end resolves `''`); `all` answers `readAll`. */
export function fakeInput(isTTY: boolean, lines: (string | Error)[] = [], all = ''): FakeInput {
  const queue = [...lines];
  const input: FakeInput = {
    isTTY,
    readLineCalls: [],
    readAllCalls: 0,
    readLine: async (hidden) => {
      input.readLineCalls.push(hidden);
      const next = queue.shift() ?? '';
      if (next instanceof Error) throw next;
      return next;
    },
    readAll: async () => {
      input.readAllCalls += 1;
      return all;
    },
  };
  return input;
}

export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

export function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/**
 * Waits until `condition()` holds. Rejects when `guard` settles first (so a run that returned or
 * threw early fails the test with its own error, not a timeout), or after `timeoutMs`.
 */
export async function waitUntil(
  condition: () => boolean,
  guard?: Promise<unknown>,
  timeoutMs = 4000,
): Promise<void> {
  let settled: { error: unknown } | undefined;
  guard?.then(
    () => {
      settled = { error: new Error('the run returned before the awaited condition') };
    },
    (error: unknown) => {
      settled = { error };
    },
  );
  const start = Date.now();
  while (!condition()) {
    if (settled !== undefined) throw settled.error;
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for a condition');
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Lets pending I/O callbacks and timers of 0 ms run. */
export async function macrotasks(n = 5): Promise<void> {
  for (let i = 0; i < n; i += 1) await new Promise((r) => setImmediate(r));
}

export interface RecordedUpload {
  method: string;
  path: string;
  query: string;
  headers: IncomingMessage['headers'];
  /** Bytes of the raw body. */
  bytes: number;
  raw: string;
  /** The parsed body, or undefined when it is not JSON. */
  body: unknown;
  /** The Session ids of `body.outputs`, in body order. */
  ids: string[];
}

/** One request to POST /api/authorizations or POST /api/authorizations/token. */
export interface RecordedAuthorization {
  method: string;
  path: string;
  headers: IncomingMessage['headers'];
  raw: string;
  /** The parsed body, or undefined when it is not JSON. */
  body: unknown;
}

export interface RecordedUpgrade {
  method: string;
  path: string;
  query: string;
  headers: IncomingMessage['headers'];
}

export interface FakeConnection {
  ws: WebSocket;
  /** Every message the daemon sent on this connection, parsed. */
  messages: Loose[];
  pongs: string[];
  closed: boolean;
  /** The close code the server side saw, once closed. */
  closeCode?: number;
  /** Resolves when the server sees this connection close. */
  closedEvent: Promise<void>;
}

/** What the uploads endpoint answers; `'destroy'` destroys the socket without an answer. */
export type UploadAnswer =
  { status: number; body?: string; headers?: Record<string, string> } | 'destroy';

/** What the socket endpoint answers to the nth upgrade (0-based). */
export type UpgradeAnswer = 'accept' | { status: number; headers?: Record<string, string> };

export interface FakeServer {
  url: string;
  port: number;
  uploads: RecordedUpload[];
  upgrades: RecordedUpgrade[];
  connections: FakeConnection[];
  /** Shape violations of every received body (checkUploadBody). */
  violations: string[];
  /** `upload` for each request to /api/uploads and the `type` of each socket message, in order. */
  timeline: string[];
  /** Every POST to /api/authorizations and /api/authorizations/token, in order. */
  authorizations: RecordedAuthorization[];
  /** Every request to any other path. */
  otherRequests: string[];
  onUpload: (upload: RecordedUpload) => UploadAnswer;
  /** What the two authorization routes answer; default 404. */
  onAuthorization: (request: RecordedAuthorization) => UploadAnswer;
  onUpgrade: (n: number) => UpgradeAnswer;
  /** Called for each accepted connection (0-based). */
  onConnection: (connection: FakeConnection, n: number) => void;
  close(): Promise<void>;
}

/** 200 with every Session id of the body as stored. */
export function storeAll(upload: RecordedUpload): UploadAnswer {
  return { status: 200, body: JSON.stringify({ stored: upload.ids, alreadyStored: [] }) };
}

const AUTHORIZATION_PATHS = ['/api/authorizations', '/api/authorizations/token'];

/** Reads the whole request body, then calls `done` with it. */
function readBody(req: IncomingMessage, done: (raw: Buffer) => void): void {
  const chunks: Buffer[] = [];
  req.on('data', (chunk: Buffer) => chunks.push(chunk));
  req.on('end', () => done(Buffer.concat(chunks)));
}

function parseJson(raw: Buffer): unknown {
  try {
    return JSON.parse(raw.toString('utf8'));
  } catch {
    return undefined;
  }
}

const REASONS: Record<number, string> = {
  302: 'Found',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
};

/**
 * An HTTP server on 127.0.0.1:0 with POST /api/uploads, POST /api/authorizations,
 * POST /api/authorizations/token and the WebSocket at /api/runtime/socket.
 */
export async function startFakeServer(): Promise<FakeServer> {
  const sockets = new Set<Socket>();
  const wss = new WebSocketServer({ noServer: true });
  const http: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'POST' && AUTHORIZATION_PATHS.includes(url.pathname)) {
      readBody(req, (raw) => {
        const recorded: RecordedAuthorization = {
          method: req.method ?? '',
          path: url.pathname,
          headers: req.headers,
          raw: raw.toString('utf8'),
          body: parseJson(raw),
        };
        fake.authorizations.push(recorded);
        const answer = fake.onAuthorization(recorded);
        if (answer === 'destroy') {
          req.socket.destroy();
          return;
        }
        res.writeHead(answer.status, { 'content-type': 'application/json', ...answer.headers });
        res.end(answer.body ?? '');
      });
      return;
    }
    if (url.pathname !== '/api/uploads') {
      fake.otherRequests.push(`${req.method} ${req.url}`);
      res.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      let body: unknown;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        body = undefined;
      }
      const outputs =
        typeof body === 'object' && body !== null && Array.isArray((body as Loose).outputs)
          ? ((body as Loose).outputs as unknown[])
          : [];
      fake.violations.push(...checkUploadBody(body));
      const upload: RecordedUpload = {
        method: req.method ?? '',
        path: url.pathname,
        query: url.search,
        headers: req.headers,
        bytes: raw.length,
        raw: raw.toString('utf8'),
        body,
        ids: outputs.map((o) => String((o as Loose).sessionId)),
      };
      fake.uploads.push(upload);
      fake.timeline.push('upload');
      const answer = fake.onUpload(upload);
      if (answer === 'destroy') {
        req.socket.destroy();
        return;
      }
      res.writeHead(answer.status, { 'content-type': 'application/json', ...answer.headers });
      res.end(answer.body ?? '');
    });
  });
  http.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  http.on('upgrade', (req, socket: Socket, head) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const n = fake.upgrades.length;
    fake.upgrades.push({
      method: req.method ?? '',
      path: url.pathname,
      query: url.search,
      headers: req.headers,
    });
    const answer = url.pathname === '/api/runtime/socket' ? fake.onUpgrade(n) : { status: 404 };
    if (answer !== 'accept') {
      const headers = Object.entries(answer.headers ?? {})
        .map(([k, v]) => `${k}: ${v}\r\n`)
        .join('');
      socket.end(
        `HTTP/1.1 ${answer.status} ${REASONS[answer.status] ?? 'Error'}\r\n` +
          `${headers}Connection: close\r\nContent-Length: 0\r\n\r\n`,
      );
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      let markClosed!: () => void;
      const connection: FakeConnection = {
        ws,
        messages: [],
        pongs: [],
        closed: false,
        closedEvent: new Promise((r) => {
          markClosed = r;
        }),
      };
      ws.on('message', (data) => {
        let message: Loose;
        try {
          message = JSON.parse(String(data)) as Loose;
        } catch {
          message = { unparsed: String(data) };
        }
        connection.messages.push(message);
        fake.timeline.push(String(message.type));
      });
      ws.on('pong', (data) => connection.pongs.push(String(data)));
      ws.on('close', (code) => {
        connection.closed = true;
        connection.closeCode = code;
        markClosed();
      });
      fake.connections.push(connection);
      fake.onConnection(connection, fake.connections.length - 1);
    });
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  const { port } = http.address() as AddressInfo;
  const fake: FakeServer = {
    url: `http://127.0.0.1:${port}`,
    port,
    uploads: [],
    upgrades: [],
    connections: [],
    violations: [],
    timeline: [],
    authorizations: [],
    otherRequests: [],
    onUpload: storeAll,
    onAuthorization: () => ({ status: 404 }),
    onUpgrade: () => 'accept',
    onConnection: () => {},
    close: async () => {
      for (const client of wss.clients) client.terminate();
      wss.close();
      http.closeAllConnections();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((r) => http.close(() => r()));
    },
  };
  return fake;
}

/** Every Session id of the received uploads, in request order. */
export function uploadedIds(server: FakeServer): string[][] {
  return server.uploads.map((u) => u.ids);
}
