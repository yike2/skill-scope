import { randomBytes, randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import type {
  EvaluationResult,
  GradedSession,
  GradeOutput,
  SkippedSession,
} from '@skill-scope/grader';
import { NextRequest } from 'next/server';
import type { NextResponse } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import type { ErrorBody, Runtime, UploadResult, User } from '../api.ts';
import { LOGIN_COOKIE } from '../login-check.ts';
import { register, requireUser } from './auth.ts';
import { query } from './db.ts';
import { deleteOutputs } from './outputs.ts';
import { createRuntime } from './runtimes.ts';
import { TEST_DATABASE_URL, usePostgres } from './test-db.ts';
import { storeUploads } from './uploads.ts';

// Pass-through, so a unit test can answer a made-up user without a database.
vi.mock('./auth.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./auth.ts')>();
  return { ...original, requireUser: vi.fn(original.requireUser) };
});

const BASE = 'http://localhost/api';
const MB = 1_048_576;
const VALID_PASSWORD = 'valid-password';
const INTERNAL_BODY: ErrorBody = { error: { code: 'internal', message: 'Internal error' } };
const NO_SUCH_RESULTS: ErrorBody = { error: { code: 'not_found', message: 'No such results' } };
const MADE_UP_USER: User = {
  id: '6f1c2a4e-8b3d-4c7a-9e21-0d5b7f3a1c01',
  email: 'made-up@example.com',
  createdAt: '2026-12-01T00:00:00.000Z',
};

let info: MockInstance<typeof console.info>;
let warn: MockInstance<typeof console.warn>;
let error: MockInstance<typeof console.error>;

beforeEach(() => {
  vi.stubEnv('AUTH_SECRET', randomBytes(32).toString('base64url'));
  vi.stubEnv('USE_MOCK', undefined);
  info = vi.spyOn(console, 'info').mockImplementation(() => {});
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.mocked(requireUser).mockReset();
});

// --- Helpers ---

interface Options {
  cookie?: string;
  authorization?: string;
  contentType?: string | null;
  headers?: Record<string, string>;
}

function del(
  body: string,
  { cookie, authorization, contentType, headers = {} }: Options = {},
): NextRequest {
  const all: Record<string, string> = { ...headers };
  if (contentType !== null) all['content-type'] = contentType ?? 'application/json';
  if (cookie !== undefined) all.cookie = `${LOGIN_COOKIE}=${cookie}`;
  if (authorization !== undefined) all.authorization = authorization;
  return new NextRequest(`${BASE}/outputs`, {
    method: 'DELETE',
    body: contentType === null ? new TextEncoder().encode(body) : body,
    headers: all,
  });
}

function delJson(body: unknown, options: Options = {}): NextRequest {
  return del(JSON.stringify(body), options);
}

async function expectError(
  response: NextResponse | Response,
  status: number,
  code: string,
  field?: string,
): Promise<void> {
  expect(response.status).toBe(status);
  const body = (await response.json()) as ErrorBody;
  expect(body).toEqual({ error: { code, message: expect.any(String) } });
  if (field !== undefined) expect(body.error.message).toContain(field);
}

function logged(spy: MockInstance): string {
  return spy.mock.calls
    .flat()
    .map((arg) => inspect(arg, { depth: null }))
    .join('\n');
}

function allLogs(): string {
  return [logged(info), logged(warn), logged(error)].join('\n');
}

function asUser(): void {
  vi.mocked(requireUser).mockResolvedValue(MADE_UP_USER);
}

// --- Made-up outputs (never Session content) ---

function skill(name: string, reason = 'made-up reason'): EvaluationResult {
  return {
    target: { kind: 'skill', name },
    reason,
    invocation: 'used_as_needed',
    execution: 'followed',
    evidence: [[1]],
  };
}

function subagent(name: string): EvaluationResult {
  return {
    target: { kind: 'subagent', name },
    reason: 'made-up reason',
    invocation: 'used_as_needed',
    execution: 'done_well',
    evidence: [[2]],
  };
}

function ruleFile(path: string, contentHash: string): EvaluationResult {
  return {
    target: { kind: 'rule_file', path, contentHash },
    reason: 'made-up reason',
    instructions: [
      { quote: 'Made-up instruction.', reason: 'made-up', adherence: 'followed', evidence: [[1]] },
    ],
  };
}

function graded(sessionId: string, results: EvaluationResult[]): GradedSession {
  return {
    status: 'graded',
    sessionId,
    grader: { model: 'sonnet', promptVersion: 'test00000001' },
    usage: [],
    estimatedCostUsd: 0.1,
    results,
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

function sessionId(tag: string): string {
  return `${tag}-${randomUUID()}`;
}

// --- Unit (no database) ---

describe('unit (no DB)', () => {
  beforeEach(() => {
    vi.stubEnv('DATABASE_URL', '');
  });

  it('OUT-U-01: no login cookie answers 401 before the body is read, also with a Runtime token', async () => {
    for (const authorization of [
      undefined,
      `Bearer ssr_${randomBytes(32).toString('base64url')}`,
    ]) {
      const request = delJson({ sessionIds: ['s1'] }, { authorization });
      const response = await deleteOutputs(request);
      await expectError(response, 401, 'unauthorized');
      expect(request.bodyUsed).toBe(false);
    }
  });

  it('OUT-U-02: only a JSON object sent as application/json, of at most 1 MB', async () => {
    asUser();
    for (const contentType of [
      'text/plain;charset=UTF-8',
      'application/x-www-form-urlencoded',
      null,
    ]) {
      const response = await deleteOutputs(
        del(JSON.stringify({ sessionIds: ['s1'] }), { cookie: 'x', contentType }),
      );
      await expectError(response, 400, 'bad_request', 'body');
    }
    for (const body of ['[]', '"x"', 'not json']) {
      await expectError(
        await deleteOutputs(del(body, { cookie: 'x' })),
        400,
        'bad_request',
        'body',
      );
    }
    const big = await deleteOutputs(
      del('{}', { cookie: 'x', headers: { 'content-length': String(MB + 1) } }),
    );
    expect(big.status).toBe(413);
    const over = await deleteOutputs(
      del(JSON.stringify({ sessionIds: ['s1'], padding: 'x'.repeat(MB) }), { cookie: 'x' }),
    );
    expect(over.status).toBe(413);
  });

  it.each([
    ['sessionIds missing', {}, 'sessionIds'],
    ['sessionIds not an array', { sessionIds: 's1' }, 'sessionIds'],
    ['sessionIds empty', { sessionIds: [] }, 'sessionIds'],
    ['an id that is not a string', { sessionIds: [1] }, 'sessionIds'],
    ['an empty id', { sessionIds: [''] }, 'sessionIds'],
    ['an id of 201 characters', { sessionIds: ['a'.repeat(201)] }, 'sessionIds'],
    ['an id holding NUL', { sessionIds: ['a\u0000b'] }, 'sessionIds'],
    ['target not an object', { sessionIds: ['s1'], target: 'skill' }, 'target'],
    ['target an array', { sessionIds: ['s1'], target: [] }, 'target'],
    ['target null', { sessionIds: ['s1'], target: null }, 'target'],
    [
      'an unknown target kind',
      { sessionIds: ['s1'], target: { kind: 'hook', name: 'x' } },
      'target',
    ],
    [
      'a Skill target with path',
      { sessionIds: ['s1'], target: { kind: 'skill', path: '/x' } },
      'target',
    ],
    [
      'a Rule File target with name',
      { sessionIds: ['s1'], target: { kind: 'rule_file', name: 'x' } },
      'target',
    ],
    ['a non-string name', { sessionIds: ['s1'], target: { kind: 'subagent', name: 3 } }, 'target'],
    [
      'a non-string path',
      { sessionIds: ['s1'], target: { kind: 'rule_file', path: null } },
      'target',
    ],
    ['an unknown top-level key', { sessionIds: ['s1'], extra: 1 }, 'body'],
    [
      'an unknown target key',
      { sessionIds: ['s1'], target: { kind: 'skill', name: 'x', extra: 1 } },
      'target',
    ],
  ])('OUT-U-03: 400 naming the field: %s', async (_what, body, field) => {
    asUser();
    await expectError(
      await deleteOutputs(delJson(body, { cookie: 'x' })),
      400,
      'bad_request',
      field,
    );
  });

  it('OUT-U-03: a __proto__ key at either level is refused, and a 200-character id passes the check', async () => {
    asUser();
    for (const text of [
      '{"sessionIds":["s1"],"__proto__":{"x":1}}',
      '{"sessionIds":["s1"],"target":{"kind":"skill","name":"x","__proto__":{"x":1}}}',
    ]) {
      expect((await deleteOutputs(del(text, { cookie: 'x' }))).status, text).toBe(400);
    }
    // Valid, so it reaches the database step, which fails here with no database.
    const ok = await deleteOutputs(delJson({ sessionIds: ['a'.repeat(200)] }, { cookie: 'x' }));
    expect(ok.status).toBe(500);
  });

  it('OUT-U-04: no database answers 500 internal and logs no Session id, name or path', async () => {
    asUser();
    const hidden = ['made-up-session-out-u-04', 'made-up-skill-out-u-04', '/made-up/out-u-04.md'];
    for (const body of [
      { sessionIds: [hidden[0]] },
      { sessionIds: [hidden[0]], target: { kind: 'skill', name: hidden[1] } },
      { sessionIds: [hidden[0]], target: { kind: 'rule_file', path: hidden[2] } },
    ]) {
      const response = await deleteOutputs(delJson(body, { cookie: 'x' }));
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual(INTERNAL_BODY);
    }
    for (const value of hidden) expect(allLogs()).not.toContain(value);
  });
});

// --- Integration (TEST_DATABASE_URL) ---

describe.skipIf(!TEST_DATABASE_URL)('against Postgres', { timeout: 30_000 }, () => {
  usePostgres();

  interface Account {
    user: User;
    cookie: string;
  }

  async function account(tag: string): Promise<Account & { token: string }> {
    const response = await register(
      new NextRequest(`${BASE}/auth/register`, {
        method: 'POST',
        body: JSON.stringify({
          email: `${tag}-${randomUUID()}@example.com`,
          password: VALID_PASSWORD,
        }),
        headers: { 'content-type': 'application/json' },
      }),
    );
    expect(response.status).toBe(201);
    const cookie = response.cookies.get(LOGIN_COOKIE)?.value ?? '';
    const { user } = (await response.json()) as { user: User };
    const createdRuntime = await createRuntime(
      new NextRequest(`${BASE}/runtimes`, {
        method: 'POST',
        body: JSON.stringify({ name: 'made-up runtime' }),
        headers: { 'content-type': 'application/json', cookie: `${LOGIN_COOKIE}=${cookie}` },
      }),
    );
    expect(createdRuntime.status).toBe(201);
    const { token } = (await createdRuntime.json()) as { runtime: Runtime; token: string };
    return { user, cookie, token };
  }

  async function uploaded(token: string, outputs: GradeOutput[]): Promise<UploadResult> {
    const response = await storeUploads(
      new NextRequest(`${BASE}/uploads`, {
        method: 'POST',
        body: JSON.stringify({ outputs }),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      }),
    );
    expect(response.status).toBe(200);
    return (await response.json()) as UploadResult;
  }

  /** The user's stored outputs by Session id. */
  async function storedOf(userId: string): Promise<Map<string, GradeOutput>> {
    const rows = await query<{ session_id: string; output: GradeOutput }>(
      'SELECT session_id, output FROM grade_outputs WHERE user_id = $1',
      [userId],
    );
    return new Map(rows.map((row) => [row.session_id, row.output]));
  }

  async function deleting(cookie: string, body: unknown): Promise<NextResponse> {
    return deleteOutputs(delJson(body, { cookie }));
  }

  it('OUT-I-01: deleting a day’s ids removes exactly those rows and answers 204', async () => {
    const me = await account('out-i-01');
    const [a, b, c] = [sessionId('a'), sessionId('b'), sessionId('c')];
    await uploaded(me.token, [graded(a, [skill('s')]), skipped(b), graded(c, [skill('s')])]);
    const response = await deleting(me.cookie, { sessionIds: [a, b] });
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect([...(await storedOf(me.user.id)).keys()]).toEqual([c]);
  });

  it('OUT-I-02: one id that is not the user’s answers 404 and changes nothing, for a delete and a removal', async () => {
    const me = await account('out-i-02');
    const other = await account('out-i-02-other');
    const [a, b, theirs, gone] = [sessionId('a'), sessionId('b'), sessionId('t'), sessionId('g')];
    await uploaded(me.token, [graded(a, [skill('s'), skill('k')]), graded(b, [skill('s')])]);
    await uploaded(me.token, [graded(gone, [skill('s')])]);
    await uploaded(other.token, [graded(theirs, [skill('s')])]);
    expect((await deleting(me.cookie, { sessionIds: [gone] })).status).toBe(204);
    const mineBefore = await storedOf(me.user.id);
    const theirsBefore = await storedOf(other.user.id);

    for (const extra of [theirs, sessionId('unknown'), gone]) {
      for (const target of [undefined, { kind: 'skill', name: 's' }]) {
        const body =
          target === undefined
            ? { sessionIds: [a, extra, b] }
            : { sessionIds: [a, extra, b], target };
        const response = await deleting(me.cookie, body);
        expect(response.status, `${extra} ${JSON.stringify(target)}`).toBe(404);
        expect(await response.json()).toEqual(NO_SUCH_RESULTS);
        expect(await storedOf(me.user.id)).toEqual(mineBefore);
        expect(await storedOf(other.user.id)).toEqual(theirsBefore);
      }
    }
  });

  it('OUT-I-03: repeated ids count once', async () => {
    const me = await account('out-i-03');
    const [a, b] = [sessionId('a'), sessionId('b')];
    await uploaded(me.token, [graded(a, [skill('s')]), graded(b, [skill('s')])]);
    expect((await deleting(me.cookie, { sessionIds: [a, a, b] })).status).toBe(204);
    expect((await storedOf(me.user.id)).size).toBe(0);
  });

  it('OUT-I-04: a Skill target removes only that Skill from the listed graded outputs and keeps the outputs', async () => {
    const me = await account('out-i-04');
    const [a, only, sk, outside] = [sessionId('a'), sessionId('o'), sessionId('k'), sessionId('x')];
    const keepFirst = skill('keep-first');
    const keepLast = subagent('keep-last');
    await uploaded(me.token, [
      graded(a, [keepFirst, skill('target-skill', 'one'), keepLast, skill('target-skill', 'two')]),
      graded(only, [skill('target-skill')]),
      skipped(sk),
      graded(outside, [skill('target-skill')]),
    ]);
    const before = await storedOf(me.user.id);
    const response = await deleting(me.cookie, {
      sessionIds: [a, only, sk],
      target: { kind: 'skill', name: 'target-skill' },
    });
    expect(response.status).toBe(204);
    const after = await storedOf(me.user.id);
    expect(after.get(a)).toEqual({
      ...(before.get(a) as GradedSession),
      results: [keepFirst, keepLast],
    });
    expect(after.get(only)).toEqual({ ...(before.get(only) as GradedSession), results: [] });
    expect(after.get(sk)).toEqual(before.get(sk));
    expect(after.get(outside)).toEqual(before.get(outside));
  });

  it('OUT-I-05: a Rule File target removes every result with that path, whatever its contentHash', async () => {
    const me = await account('out-i-05');
    const [a, b] = [sessionId('a'), sessionId('b')];
    const prefix = ruleFile('/made-up/CLAUDE.md-old', 'h3');
    await uploaded(me.token, [
      graded(a, [ruleFile('/made-up/CLAUDE.md', 'h1'), prefix]),
      graded(b, [ruleFile('/made-up/CLAUDE.md', 'h2')]),
    ]);
    const response = await deleting(me.cookie, {
      sessionIds: [a, b],
      target: { kind: 'rule_file', path: '/made-up/CLAUDE.md' },
    });
    expect(response.status).toBe(204);
    const after = await storedOf(me.user.id);
    expect((after.get(a) as GradedSession).results).toEqual([prefix]);
    expect((after.get(b) as GradedSession).results).toEqual([]);
  });

  it('OUT-I-06: a Subagent target does not touch a Skill of the same name, and the other way round', async () => {
    const me = await account('out-i-06');
    const a = sessionId('a');
    const asSkill = skill('same-name');
    const asSubagent = subagent('same-name');
    await uploaded(me.token, [graded(a, [asSkill, asSubagent])]);
    const target = (kind: string) => ({ sessionIds: [a], target: { kind, name: 'same-name' } });
    expect((await deleting(me.cookie, target('subagent'))).status).toBe(204);
    expect(((await storedOf(me.user.id)).get(a) as GradedSession).results).toEqual([asSkill]);

    const b = sessionId('b');
    await uploaded(me.token, [graded(b, [asSkill, asSubagent])]);
    expect((await deleting(me.cookie, { ...target('skill'), sessionIds: [b] })).status).toBe(204);
    expect(((await storedOf(me.user.id)).get(b) as GradedSession).results).toEqual([asSubagent]);
  });

  it('OUT-I-07: after a delete the Session is stored again; after a removal it is already stored', async () => {
    const me = await account('out-i-07');
    const [a, b] = [sessionId('a'), sessionId('b')];
    await uploaded(me.token, [graded(a, [skill('s')]), graded(b, [skill('s')])]);
    expect((await deleting(me.cookie, { sessionIds: [a] })).status).toBe(204);
    expect(
      (await deleting(me.cookie, { sessionIds: [b], target: { kind: 'skill', name: 's' } })).status,
    ).toBe(204);
    expect(await uploaded(me.token, [graded(a, [skill('s')]), graded(b, [skill('s')])])).toEqual({
      stored: [a],
      alreadyStored: [b],
    });
  });

  it('OUT-I-08: the logs hold the user id, the count and the level, never ids, names or paths', async () => {
    const me = await account('out-i-08');
    const [a, b] = [sessionId('made-up-a'), sessionId('made-up-b')];
    const name = `made-up-skill-${randomUUID()}`;
    const path = `/made-up/${randomUUID()}.md`;
    await uploaded(me.token, [
      graded(a, [skill(name), ruleFile(path, 'h')]),
      graded(b, [skill(name)]),
    ]);
    info.mockClear();
    warn.mockClear();

    expect(
      (await deleting(me.cookie, { sessionIds: [a, b], target: { kind: 'skill', name } })).status,
    ).toBe(204);
    expect(
      (await deleting(me.cookie, { sessionIds: [a], target: { kind: 'rule_file', path } })).status,
    ).toBe(204);
    expect((await deleting(me.cookie, { sessionIds: [a, b] })).status).toBe(204);
    expect((await deleting(me.cookie, { sessionIds: [a] })).status).toBe(404);

    const deleted = info.mock.calls.filter(([first]) => first === 'outputs: deleted');
    expect(deleted.map(([, fields]) => fields)).toEqual([
      expect.objectContaining({ userId: me.user.id, level: 'skill' }),
      expect.objectContaining({ userId: me.user.id, level: 'rule_file' }),
      expect.objectContaining({ userId: me.user.id, level: 'outputs' }),
    ]);
    expect(Object.values(deleted[0]?.[1] as Record<string, unknown>)).toContain(2);
    expect(Object.values(deleted[2]?.[1] as Record<string, unknown>)).toContain(2);
    const unknown = warn.mock.calls.filter(
      ([first]) => first === 'outputs: delete of unknown results',
    );
    expect(unknown).toHaveLength(1);
    expect(unknown[0]?.[1]).toMatchObject({ userId: me.user.id });
    for (const hidden of [a, b, name, path]) expect(allLogs()).not.toContain(hidden);
  });

  it('OUT-I-09: two deletes of the same ids at once: one 204, one 404, and the rows are gone', async () => {
    const me = await account('out-i-09');
    const [a, b] = [sessionId('a'), sessionId('b')];
    await uploaded(me.token, [graded(a, [skill('s')]), graded(b, [skill('s')])]);
    const answers = await Promise.all([
      deleting(me.cookie, { sessionIds: [a, b] }),
      deleting(me.cookie, { sessionIds: [a, b] }),
    ]);
    expect(answers.map((r) => r.status).sort()).toEqual([204, 404]);
    const refused = answers.find((r) => r.status === 404);
    expect(await refused?.json()).toEqual(NO_SUCH_RESULTS);
    expect((await storedOf(me.user.id)).size).toBe(0);
  });
});
