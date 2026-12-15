import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import type {
  GradedSession,
  GradeOutput,
  InstructionResult,
  RuleFileResult,
  SkillResult,
  SkippedSession,
  SubagentResult,
} from '@skill-scope/grader';
import { buildReport } from '@skill-scope/report';
import { SignJWT } from 'jose';
import { NextRequest, NextResponse } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import type { ErrorBody, GradingRequest, Runtime, Upload, UploadResult, User } from '../api.ts';
import { LOGIN_COOKIE } from '../login-check.ts';
import { register } from './auth.ts';
import { closeDb, query } from './db.ts';
import { listGradingRequests } from './grading-requests.ts';
import { createRuntime, listRuntimes, requireRuntime, revokeRuntime } from './runtimes.ts';
import { TEST_DATABASE_URL, usePostgres } from './test-db.ts';
import { listUploads, readOutputs, report, storeUploads } from './uploads.ts';

// Pass-through, so a test can act between the token check and the upload statement.
vi.mock('./runtimes.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./runtimes.ts')>();
  return { ...original, requireRuntime: vi.fn(original.requireRuntime) };
});

// Pass-through, so a test can make one query reject.
vi.mock('./db.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./db.ts')>();
  return { ...original, query: vi.fn(original.query) };
});

const BASE = 'http://localhost/api';
const VALID_PASSWORD = 'valid-password';
const MB = 1_048_576;
const MAX_UPLOAD_BYTES = 5 * MB;
const INVALID_TOKEN_BODY: ErrorBody = {
  error: { code: 'unauthorized', message: 'Not a valid Runtime token' },
};
const INTERNAL_BODY: ErrorBody = { error: { code: 'internal', message: 'Internal error' } };
const OUTPUTS_RULE = 'outputs must be an array of 1 to 100 Grader outputs';
const NOT_ALLOWED = 'has a field that is not allowed';
const NUL_RULE = 'must not hold NUL or a lone surrogate';
const TEXT_RULE = 'must be at most 1,000 characters';
const EVIDENCE_RULE = 'must be a non-empty array of integers';
const INVOCATIONS = 'used_as_needed, missed, unwarranted, not_relevant, cannot_judge';
const SKILL_EXECUTIONS = 'followed, not_followed, cannot_judge';
const SUBAGENT_EXECUTIONS = 'done_well, done_poorly, cannot_judge';
const ADHERENCES = 'followed, violated, not_applicable, cannot_judge';

// Paths into graded(): results[0] Skill, results[1] Subagent, results[2] Rule File.
const OUT = 'outputs[0]';
const SKILL = `${OUT}.results[0]`;
const SUBAGENT = `${OUT}.results[1]`;
const RULE_FILE = `${OUT}.results[2]`;
const INSTRUCTION = `${RULE_FILE}.instructions[0]`;

let secret: string;
let info: MockInstance<typeof console.info>;
let warn: MockInstance<typeof console.warn>;
let error: MockInstance<typeof console.error>;

beforeEach(() => {
  secret = randomBytes(32).toString('base64url');
  vi.stubEnv('AUTH_SECRET', secret);
  info = vi.spyOn(console, 'info').mockImplementation(() => {});
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  // Back to the pass-through, also when a test failed before a once-value was used.
  vi.mocked(requireRuntime).mockReset();
  vi.mocked(query).mockReset();
});

// --- Made-up Grader outputs (never Session content) ---

function sessionId(tag = 'up'): string {
  return `${tag}-${randomUUID()}`;
}

function suggestion(): { change: string; reason: string } {
  return { change: 'made-up change', reason: 'made-up suggestion reason' };
}

function skillResult(): SkillResult {
  return {
    target: { kind: 'skill', name: 'made-up-skill' },
    reason: 'made-up reason',
    invocation: 'used_as_needed',
    execution: 'not_followed',
    evidence: [[1], [2, 0]],
    cannotJudgeCause: 'insufficient_evidence',
    failure: 'made-up failure',
    quote: 'made-up quote',
    cause: 'made-up cause',
    suggestion: suggestion(),
  };
}

function subagentResult(): SubagentResult {
  return {
    target: { kind: 'subagent', name: 'made-up-subagent' },
    reason: 'made-up reason',
    invocation: 'used_as_needed',
    execution: 'done_poorly',
    evidence: [[3]],
    cannotJudgeCause: 'grader_failed',
    failure: 'made-up failure',
    quote: 'made-up quote',
    cause: 'made-up cause',
    suggestion: suggestion(),
  };
}

function instruction(): InstructionResult {
  return {
    quote: 'made-up instruction',
    reason: 'made-up reason',
    adherence: 'violated',
    evidence: [[4], [5, 1]],
    cannotJudgeCause: 'insufficient_evidence',
    cause: 'made-up cause',
    suggestion: suggestion(),
  };
}

function ruleFileResult(): RuleFileResult {
  return {
    target: { kind: 'rule_file', path: '/made/up/CLAUDE.md', contentHash: 'a'.repeat(64) },
    reason: 'made-up reason',
    instructions: [instruction(), instruction()],
    cannotJudgeCause: 'grader_failed',
    failure: 'made-up failure',
  };
}

/** One graded output with a Skill, a Subagent and a Rule File result, every optional field present. */
function graded(id = sessionId()): GradedSession {
  return {
    status: 'graded',
    sessionId: id,
    grader: { model: 'made-up-model', promptVersion: 'made-up-1' },
    usage: [{ model: 'made-up-model', input: 120, output: 30, cacheRead: 5, cacheWrite: 2 }],
    results: [skillResult(), subagentResult(), ruleFileResult()],
  };
}

function skipped(id = sessionId()): SkippedSession {
  return {
    status: 'skipped',
    sessionId: id,
    reason: 'session_too_long',
    chars: 500_001,
    limit: 400_000,
  };
}

const ABSENT = Symbol('absent');

/** A deep copy of `source` with the field at a dotted path (`results.0.reason`) set or removed. */
function changed<T>(source: T, path: string, value: unknown): T {
  const copy = structuredClone(source);
  const keys = path.split('.');
  const last = keys.pop() ?? '';
  let node = copy as Record<string, unknown>;
  for (const key of keys) node = node[key] as Record<string, unknown>;
  if (value === ABSENT) delete node[last];
  else node[last] = value;
  return copy;
}

/** readOutputs answers the outputs as given. */
function expectAccepted(outputs: unknown[]): void {
  expect(readOutputs({ outputs })).toEqual(outputs);
}

/** readOutputs answers exactly `message`, which holds none of `hidden`. */
function expectRefused(body: Record<string, unknown>, message: string, ...hidden: string[]): void {
  const answer = readOutputs(body);
  expect(answer).toBe(message);
  for (const value of hidden) expect(answer).not.toContain(value);
}

function refusedOutput(output: unknown, message: string, ...hidden: string[]): void {
  expectRefused({ outputs: [output] }, message, ...hidden);
}

// --- Requests ---

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function wellFormedToken(): string {
  return `ssr_${randomBytes(32).toString('base64url')}`;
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

function postText(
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

function uploadText(token: string, body: string, headers: Record<string, string> = {}) {
  return storeUploads(postText('uploads', body, { authorization: `Bearer ${token}` }, headers));
}

function upload(token: string, outputs: unknown[]): Promise<NextResponse> {
  return uploadText(token, JSON.stringify({ outputs }));
}

/** A request whose body is a stream of `chunk`-byte pulls of spaces; counts pulls. */
function streamed(
  auth: Auth,
  chunk: number,
  sentinelPull: number,
): { request: NextRequest; pulls: () => number; cancelled: () => boolean } {
  let pulls = 0;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        pulls += 1;
        if (pulls >= sentinelPull) {
          controller.error(new Error('read past the limit'));
          return;
        }
        controller.enqueue(new Uint8Array(chunk).fill(0x20));
      },
      cancel() {
        cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  const request = new NextRequest(`${BASE}/uploads`, {
    method: 'POST',
    body: stream,
    headers: { 'content-type': 'application/json', ...headersOf(auth) },
    duplex: 'half',
  } as ConstructorParameters<typeof NextRequest>[1]);
  return { request, pulls: () => pulls, cancelled: () => cancelled };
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

async function expectInvalidToken(response: NextResponse): Promise<void> {
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual(INVALID_TOKEN_BODY);
}

/** A login JWT for a made-up user, signed with the stubbed AUTH_SECRET. */
function loginJwt(): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ iat: now, exp: now + 3600 })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(randomUUID())
    .sign(new TextEncoder().encode(secret));
}

// --- Unit (no DB): readOutputs ---

describe('unit (no DB)', () => {
  beforeEach(async () => {
    vi.stubEnv('DATABASE_URL', '');
    await closeDb();
  });

  describe('readOutputs: accepted', () => {
    it('UP-U-01: the full graded output and a skipped output are answered as given', () => {
      expectAccepted([graded(), skipped()]);
    });

    it('UP-U-02: results with every optional field absent are accepted', () => {
      const output: GradedSession = {
        ...graded(),
        results: [
          {
            target: { kind: 'skill', name: 'made-up-skill' },
            reason: 'made-up reason',
            invocation: 'not_relevant',
            evidence: [],
          },
          {
            target: { kind: 'subagent', name: 'made-up-subagent' },
            reason: 'made-up reason',
            invocation: 'missed',
            evidence: [[1]],
          },
          {
            target: { kind: 'rule_file', path: '/made/up/AGENTS.md', contentHash: 'b'.repeat(64) },
            reason: 'made-up reason',
            instructions: [
              {
                quote: 'made-up instruction',
                reason: 'made-up reason',
                adherence: 'followed',
                evidence: [[2]],
              },
            ],
          },
        ],
      };
      expectAccepted([output]);
    });

    it('UP-U-03: the failure shapes the Grader produces are accepted', () => {
      const failedUnusedSkill: SkillResult = {
        target: { kind: 'skill', name: 'made-up-skill' },
        reason: 'made-up grader failure reason',
        invocation: 'cannot_judge',
        evidence: [],
        cannotJudgeCause: 'grader_failed',
        failure: 'made-up failure',
      };
      const failedUsedSubagent: SubagentResult = {
        target: { kind: 'subagent', name: 'made-up-subagent' },
        reason: 'made-up grader failure reason',
        invocation: 'cannot_judge',
        execution: 'cannot_judge',
        evidence: [],
        cannotJudgeCause: 'grader_failed',
        failure: 'made-up failure',
      };
      const failedRuleFile: RuleFileResult = {
        target: { kind: 'rule_file', path: '/made/up/CLAUDE.md', contentHash: 'c'.repeat(64) },
        reason: 'made-up grader failure reason',
        instructions: [],
        cannotJudgeCause: 'grader_failed',
        failure: 'made-up failure',
      };
      expectAccepted([
        { ...graded(), results: [failedUnusedSkill, failedUsedSubagent, failedRuleFile] },
        { ...graded(), usage: [] },
        { ...graded(), results: [] },
      ]);
    });

    it('UP-U-04: every label value is accepted', () => {
      const cases: [string, string[]][] = [
        ['results.0.invocation', INVOCATIONS.split(', ')],
        ['results.1.invocation', INVOCATIONS.split(', ')],
        ['results.0.execution', SKILL_EXECUTIONS.split(', ')],
        ['results.1.execution', SUBAGENT_EXECUTIONS.split(', ')],
        ['results.2.instructions.0.adherence', ADHERENCES.split(', ')],
        ['results.0.cannotJudgeCause', ['grader_failed', 'insufficient_evidence']],
        ['results.1.cannotJudgeCause', ['grader_failed', 'insufficient_evidence']],
        ['results.2.cannotJudgeCause', ['grader_failed']],
        ['results.2.instructions.0.cannotJudgeCause', ['insufficient_evidence']],
      ];
      for (const [path, values] of cases) {
        for (const value of values) expectAccepted([changed(graded(), path, value)]);
      }
    });

    it('UP-U-05: 1 output and 100 outputs are accepted', () => {
      expectAccepted([graded()]);
      expectAccepted(Array.from({ length: 100 }, (_, i) => (i % 2 ? skipped() : graded())));
    });

    it('UP-U-06: any finite number, and evidence paths of one or several integers, are accepted', () => {
      for (const value of [0, 1.5, -3]) {
        for (const field of ['input', 'output', 'cacheRead', 'cacheWrite']) {
          expectAccepted([changed(graded(), `usage.0.${field}`, value)]);
        }
        expectAccepted([changed(skipped(), 'chars', value), changed(skipped(), 'limit', value)]);
      }
      expectAccepted([changed(graded(), 'results.0.evidence', [[0]])]);
      expectAccepted([changed(graded(), 'results.2.instructions.1.evidence', [[0, 1, 2], [7]])]);
    });

    it('UP-U-07: text fields of exactly 1,000 UTF-16 units are accepted, plain and as surrogate pairs', () => {
      const textPaths = [
        'results.0.reason',
        'results.0.quote',
        'results.0.cause',
        'results.0.suggestion.change',
        'results.0.suggestion.reason',
        'results.1.reason',
        'results.2.reason',
        'results.2.instructions.0.quote',
        'results.2.instructions.0.reason',
        'results.2.instructions.0.cause',
        'results.2.instructions.0.suggestion.change',
        'results.2.instructions.0.suggestion.reason',
      ];
      const pairs = '😀'.repeat(500);
      expect(pairs.length).toBe(1000);
      for (const path of textPaths) {
        expectAccepted([changed(graded(), path, 'a'.repeat(1000))]);
        expectAccepted([changed(graded(), path, pairs)]);
      }
      expectAccepted([changed(graded(), 'results.0.target.name', 'made-up-😀-skill')]);
    });

    it('UP-U-08: string fields that are not text may be over 1,000 characters', () => {
      const long = 'x'.repeat(1001);
      for (const path of [
        'results.0.target.name',
        'results.1.target.name',
        'results.2.target.path',
        'results.2.target.contentHash',
        'results.0.failure',
        'results.2.failure',
        'grader.model',
        'grader.promptVersion',
        'usage.0.model',
      ]) {
        expectAccepted([changed(graded(), path, long)]);
      }
    });

    it('UP-U-09: a sessionId of 1 and of 200 characters is accepted', () => {
      expectAccepted([graded('s')]);
      expectAccepted([graded('s'.repeat(200)), skipped('k'.repeat(200))]);
    });
  });

  describe('readOutputs: refused', () => {
    it('UP-U-10: a body key besides outputs is refused without naming it', () => {
      const key = `made-up-key-${randomUUID()}`;
      expectRefused({ outputs: [graded()], [key]: 1 }, 'body has a field that is not allowed', key);
      const proto = JSON.parse(
        `{"__proto__":{},"outputs":${JSON.stringify([graded()])}}`,
      ) as Record<string, unknown>;
      expect(Object.keys(proto)).toContain('__proto__');
      expectRefused(proto, 'body has a field that is not allowed', '__proto__');
    });

    it('UP-U-11: outputs missing, not an array, empty or over 100 is refused', () => {
      const many = Array.from({ length: 101 }, () => graded());
      expectRefused({}, OUTPUTS_RULE);
      for (const outputs of [null, { 0: graded() }, 'made-up', [], many]) {
        expectRefused({ outputs }, OUTPUTS_RULE);
      }
    });

    it('UP-U-12: an output or nested object that is not an object is refused at its path', () => {
      for (const value of [null, [], 'made-up', 42]) {
        expectRefused({ outputs: [value] }, `${OUT} must be an object`);
        expectRefused({ outputs: [graded(), value] }, `outputs[1] must be an object`);
      }
      const cases: [string, string][] = [
        ['grader', `${OUT}.grader`],
        ['usage.0', `${OUT}.usage[0]`],
        ['results.0', SKILL],
        ['results.0.target', `${SKILL}.target`],
        ['results.2.target', `${RULE_FILE}.target`],
        ['results.2.instructions.0', INSTRUCTION],
        ['results.0.suggestion', `${SKILL}.suggestion`],
        ['results.2.instructions.0.suggestion', `${INSTRUCTION}.suggestion`],
      ];
      for (const [path, at] of cases) {
        for (const value of [null, []]) {
          refusedOutput(changed(graded(), path, value), `${at} must be an object`);
        }
      }
    });

    it('UP-U-13: a status or target kind outside its list is refused', () => {
      for (const value of [ABSENT, 'failed', 'Graded']) {
        refusedOutput(
          changed(graded(), 'status', value),
          `${OUT}.status must be one of: graded, skipped`,
        );
      }
      for (const value of [ABSENT, 'hook']) {
        refusedOutput(
          changed(graded(), 'results.0.target.kind', value),
          `${SKILL}.target.kind must be one of: skill, subagent, rule_file`,
        );
      }
    });

    it('UP-U-14: an unknown key at any level is refused at its path, without the key', () => {
      const key = `made-up-key-${randomUUID()}`;
      const cases: [unknown, string][] = [
        [graded(), OUT],
        [skipped(), OUT],
      ];
      const nested: [string, string][] = [
        ['grader', `${OUT}.grader`],
        ['usage.0', `${OUT}.usage[0]`],
        ['results.0', SKILL],
        ['results.1', SUBAGENT],
        ['results.2', RULE_FILE],
        ['results.0.target', `${SKILL}.target`],
        ['results.1.target', `${SUBAGENT}.target`],
        ['results.2.target', `${RULE_FILE}.target`],
        ['results.2.instructions.1', `${RULE_FILE}.instructions[1]`],
        ['results.0.suggestion', `${SKILL}.suggestion`],
        ['results.2.instructions.0.suggestion', `${INSTRUCTION}.suggestion`],
      ];
      for (const [output, at] of cases) {
        refusedOutput(changed(output, key, 'made-up'), `${at} ${NOT_ALLOWED}`, key);
      }
      for (const [path, at] of nested) {
        refusedOutput(changed(graded(), `${path}.${key}`, 'made-up'), `${at} ${NOT_ALLOWED}`, key);
      }

      // Keys of another shape.
      const otherShape: [unknown, string, string][] = [
        [changed(skipped(), 'results', []), OUT, 'results'],
        [changed(graded(), 'reason', 'session_too_long'), OUT, 'reason'],
        [changed(graded(), 'results.0.instructions', []), SKILL, 'instructions'],
        [changed(graded(), 'results.2.invocation', 'missed'), RULE_FILE, 'invocation'],
        [changed(graded(), 'results.0.target.path', '/made/up'), `${SKILL}.target`, 'path'],
        [changed(graded(), 'results.2.target.name', 'made-up'), `${RULE_FILE}.target`, 'name'],
        [changed(graded(), 'results.0.constructor', 'made-up'), SKILL, 'constructor'],
      ];
      for (const [output, at, field] of otherShape) {
        refusedOutput(output, `${at} ${NOT_ALLOWED}`, field);
      }
      const withProto = graded();
      const protoResult = JSON.parse(
        JSON.stringify(skillResult()).replace(/^\{/, '{"__proto__":{},'),
      ) as SkillResult;
      expect(Object.keys(protoResult)).toContain('__proto__');
      withProto.results[0] = protoResult;
      refusedOutput(withProto, `${SKILL} ${NOT_ALLOWED}`, '__proto__');
    });

    it('UP-U-15: a value outside its label list is refused at its path', () => {
      const cases: [unknown, string][] = [
        [
          changed(graded(), 'results.0.invocation', 'used'),
          `${SKILL}.invocation must be one of: ${INVOCATIONS}`,
        ],
        [
          changed(graded(), 'results.0.execution', 'done_well'),
          `${SKILL}.execution must be one of: ${SKILL_EXECUTIONS}`,
        ],
        [
          changed(graded(), 'results.1.execution', 'followed'),
          `${SUBAGENT}.execution must be one of: ${SUBAGENT_EXECUTIONS}`,
        ],
        [
          changed(graded(), 'results.2.instructions.0.adherence', 'broken'),
          `${INSTRUCTION}.adherence must be one of: ${ADHERENCES}`,
        ],
        [
          changed(graded(), 'results.0.cannotJudgeCause', 'unknown'),
          `${SKILL}.cannotJudgeCause must be one of: grader_failed, insufficient_evidence`,
        ],
        [
          changed(graded(), 'results.2.cannotJudgeCause', 'insufficient_evidence'),
          `${RULE_FILE}.cannotJudgeCause must be one of: grader_failed`,
        ],
        [
          changed(graded(), 'results.2.instructions.0.cannotJudgeCause', 'grader_failed'),
          `${INSTRUCTION}.cannotJudgeCause must be one of: insufficient_evidence`,
        ],
        [
          changed(skipped(), 'reason', 'too_long'),
          `${OUT}.reason must be one of: session_too_long`,
        ],
      ];
      for (const [output, message] of cases) refusedOutput(output, message);
    });

    it('UP-U-16: a required string missing or not a string is refused at its path', () => {
      const cases: [string, unknown, string][] = [
        ['sessionId', 42, `${OUT}.sessionId`],
        ['grader.model', ABSENT, `${OUT}.grader.model`],
        ['results.0.target.name', 42, `${SKILL}.target.name`],
        ['results.2.target.contentHash', ABSENT, `${RULE_FILE}.target.contentHash`],
        ['results.0.reason', ABSENT, `${SKILL}.reason`],
        ['results.0.failure', 42, `${SKILL}.failure`],
      ];
      for (const [path, value, at] of cases) {
        refusedOutput(changed(graded(), path, value), `${at} must be a string`);
      }
    });

    it('UP-U-17: an optional field given as null is refused at its path', () => {
      const cases: [string, string][] = [
        ['results.0.execution', `${SKILL}.execution must be one of: ${SKILL_EXECUTIONS}`],
        ['results.0.quote', `${SKILL}.quote must be a string`],
        ['results.0.cause', `${SKILL}.cause must be a string`],
        ['results.0.suggestion', `${SKILL}.suggestion must be an object`],
        [
          'results.0.cannotJudgeCause',
          `${SKILL}.cannotJudgeCause must be one of: grader_failed, insufficient_evidence`,
        ],
        ['results.0.failure', `${SKILL}.failure must be a string`],
      ];
      for (const [path, message] of cases) refusedOutput(changed(graded(), path, null), message);
    });

    it('UP-U-18: a number field holding a string, null or a non-finite number is refused', () => {
      for (const value of ['12', null, NaN, Infinity, -Infinity]) {
        refusedOutput(
          changed(graded(), 'usage.0.input', value),
          `${OUT}.usage[0].input must be a number`,
        );
        refusedOutput(changed(skipped(), 'chars', value), `${OUT}.chars must be a number`);
        refusedOutput(changed(skipped(), 'limit', value), `${OUT}.limit must be a number`);
      }
    });

    it('UP-U-19: usage, results, instructions and evidence that are not arrays are refused', () => {
      const cases: [string, string][] = [
        ['usage', `${OUT}.usage`],
        ['results', `${OUT}.results`],
        ['results.2.instructions', `${RULE_FILE}.instructions`],
        ['results.0.evidence', `${SKILL}.evidence`],
        ['results.2.instructions.0.evidence', `${INSTRUCTION}.evidence`],
      ];
      for (const [path, at] of cases) {
        for (const value of [{}, 'made-up', 3, null]) {
          refusedOutput(changed(graded(), path, value), `${at} must be an array`);
        }
      }
    });

    it('UP-U-20: an evidence item that is not a non-empty array of integers is refused at its index', () => {
      for (const item of [[], [1.5], ['3'], [null], 3]) {
        refusedOutput(
          changed(graded(), 'results.0.evidence.1', item),
          `${SKILL}.evidence[1] ${EVIDENCE_RULE}`,
        );
        refusedOutput(
          changed(graded(), 'results.2.instructions.0.evidence.1', item),
          `${INSTRUCTION}.evidence[1] ${EVIDENCE_RULE}`,
        );
      }
    });

    it('UP-U-21: a text field of 1,001 UTF-16 units is refused', () => {
      const cases: [string, string][] = [
        ['results.0.reason', `${SKILL}.reason`],
        ['results.0.quote', `${SKILL}.quote`],
        ['results.0.cause', `${SKILL}.cause`],
        ['results.0.suggestion.change', `${SKILL}.suggestion.change`],
        ['results.0.suggestion.reason', `${SKILL}.suggestion.reason`],
        ['results.1.reason', `${SUBAGENT}.reason`],
        ['results.1.quote', `${SUBAGENT}.quote`],
        ['results.1.cause', `${SUBAGENT}.cause`],
        ['results.1.suggestion.change', `${SUBAGENT}.suggestion.change`],
        ['results.1.suggestion.reason', `${SUBAGENT}.suggestion.reason`],
        ['results.2.reason', `${RULE_FILE}.reason`],
        ['results.2.instructions.0.quote', `${INSTRUCTION}.quote`],
        ['results.2.instructions.0.reason', `${INSTRUCTION}.reason`],
        ['results.2.instructions.0.cause', `${INSTRUCTION}.cause`],
        ['results.2.instructions.0.suggestion.change', `${INSTRUCTION}.suggestion.change`],
        ['results.2.instructions.0.suggestion.reason', `${INSTRUCTION}.suggestion.reason`],
      ];
      for (const [path, at] of cases) {
        refusedOutput(changed(graded(), path, 'a'.repeat(1001)), `${at} ${TEXT_RULE}`);
      }
      const units = 'a'.repeat(999) + '😀';
      expect(units.length).toBe(1001);
      expect([...units]).toHaveLength(1000);
      refusedOutput(changed(graded(), 'results.0.reason', units), `${SKILL}.reason ${TEXT_RULE}`);
    });

    it('UP-U-22: a sessionId of 0 or 201 characters is refused', () => {
      const message = `${OUT}.sessionId must be 1 to 200 characters`;
      refusedOutput(graded(''), message);
      refusedOutput(skipped('s'.repeat(201)), message);
    });

    it('UP-U-23: NUL in a nested string is refused at its path, without the value', () => {
      const value = `made-up-${randomUUID()}\u0000tail`;
      const cases: [string, string][] = [
        ['sessionId', `${OUT}.sessionId`],
        ['grader.model', `${OUT}.grader.model`],
        ['usage.0.model', `${OUT}.usage[0].model`],
        ['results.0.target.name', `${SKILL}.target.name`],
        ['results.2.target.path', `${RULE_FILE}.target.path`],
        ['results.2.instructions.0.quote', `${INSTRUCTION}.quote`],
        ['results.0.suggestion.change', `${SKILL}.suggestion.change`],
        ['results.0.failure', `${SKILL}.failure`],
      ];
      for (const [path, at] of cases) {
        refusedOutput(changed(graded(), path, value), `${at} ${NUL_RULE}`, value, 'made-up-');
      }
    });

    it('UP-U-24: a lone or reversed surrogate is refused like NUL', () => {
      for (const value of ['\uD800', '\uDC00', '\uDC00\uD800']) {
        refusedOutput(
          changed(graded(), 'results.0.reason', `made-up ${value}`),
          `${SKILL}.reason ${NUL_RULE}`,
        );
        refusedOutput(
          changed(graded(), 'results.0.target.name', `made-up ${value}`),
          `${SKILL}.target.name ${NUL_RULE}`,
        );
      }
    });

    it('UP-U-25: an absent required object, array or number is refused with its type rule', () => {
      const cases: [unknown, string][] = [
        [changed(graded(), 'grader', ABSENT), `${OUT}.grader must be an object`],
        [changed(graded(), 'results.0.target', ABSENT), `${SKILL}.target must be an object`],
        [changed(graded(), 'usage', ABSENT), `${OUT}.usage must be an array`],
        [changed(graded(), 'results', ABSENT), `${OUT}.results must be an array`],
        [
          changed(graded(), 'results.2.instructions', ABSENT),
          `${RULE_FILE}.instructions must be an array`,
        ],
        [changed(graded(), 'results.0.evidence', ABSENT), `${SKILL}.evidence must be an array`],
        [changed(skipped(), 'chars', ABSENT), `${OUT}.chars must be a number`],
        [changed(skipped(), 'limit', ABSENT), `${OUT}.limit must be a number`],
      ];
      for (const [output, message] of cases) refusedOutput(output, message);
    });

    it('UP-U-26: checking stops at the first failure and names its full path', () => {
      expectRefused(
        {
          outputs: [
            graded(),
            changed(graded(), 'status', 'made-up'),
            changed(graded(), 'sessionId', 42),
          ],
        },
        'outputs[1].status must be one of: graded, skipped',
      );
      expectRefused(
        {
          outputs: [
            graded(),
            changed(graded(), 'results.2.instructions.1.evidence.0', []),
            changed(graded(), 'sessionId', 42),
          ],
        },
        `outputs[1].results[2].instructions[1].evidence[0] ${EVIDENCE_RULE}`,
      );
    });
  });

  // --- Unit (no DB): readOutputs, estimatedCostUsd ---

  describe('readOutputs: estimatedCostUsd', () => {
    const COST_RULE = `${OUT}.estimatedCostUsd must be a number of at least 0`;

    it('UP-U-31: a graded output with an estimatedCostUsd of 0, 0.31 or 1e6 is accepted', () => {
      for (const value of [0, 0.31, 1e6]) {
        expectAccepted([changed(graded(), 'estimatedCostUsd', value)]);
      }
    });

    it('UP-U-32: an estimatedCostUsd that is not a finite number of at least 0 is refused', () => {
      for (const value of [-0.01, '0.5', null, true, NaN, Infinity, -Infinity, [], {}]) {
        refusedOutput(changed(graded(), 'estimatedCostUsd', value), COST_RULE);
      }
      const text = JSON.stringify({ outputs: [graded()] }).replace(
        '{"status":"graded",',
        '{"status":"graded","estimatedCostUsd":1e400,',
      );
      expect(text).toContain('1e400');
      const body = JSON.parse(text) as Record<string, unknown>;
      expectRefused(body, COST_RULE);
    });

    it('UP-U-33: a skipped output with estimatedCostUsd is refused as a field that is not allowed', () => {
      refusedOutput(
        changed(skipped(), 'estimatedCostUsd', 0.31),
        `${OUT} ${NOT_ALLOWED}`,
        'estimatedCostUsd',
      );
    });
  });

  // --- Unit (no DB): handlers ---

  describe('handlers', () => {
    it('UP-U-27: storeUploads with no Runtime token answers the token 401 before reading the body', async () => {
      for (const authorization of [undefined, '']) {
        const auth: Auth = authorization === undefined ? {} : { authorization };
        await expectInvalidToken(await storeUploads(postText('uploads', 'not json', auth)));
        const bytes = new NextRequest(`${BASE}/uploads`, {
          method: 'POST',
          body: new TextEncoder().encode(JSON.stringify({ outputs: [graded()] })),
          headers: { 'content-type': 'text/plain', ...headersOf(auth) },
        });
        await expectInvalidToken(await storeUploads(bytes));
        const stream = streamed(auth, 65_536, 2);
        const pullsBefore = stream.pulls();
        await expectInvalidToken(await storeUploads(stream.request));
        expect(stream.pulls()).toBe(pullsBefore);
      }
      const cookie = await loginJwt();
      await expectInvalidToken(
        await storeUploads(
          postText('uploads', JSON.stringify({ outputs: [graded()] }), { cookie }),
        ),
      );
      expect(error).not.toHaveBeenCalled();
    });

    it('UP-U-28: storeUploads with a malformed Authorization header answers the token 401 with one warning', async () => {
      const body = randomBytes(32).toString('base64url');
      for (const header of [`bearer ssr_${body}`, `Bearer ssr_${body.slice(0, 42)}`]) {
        warn.mockClear();
        const response = await storeUploads(
          postText('uploads', JSON.stringify({ outputs: [graded()] }), { authorization: header }),
        );
        await expectInvalidToken(response);
        expect(warn, header).toHaveBeenCalledTimes(1);
        expect(logged(warn), header).not.toContain(body.slice(0, 42));
        expect(error, header).not.toHaveBeenCalled();
      }
    });

    it('UP-U-29: storeUploads with no database answers 500 internal and logs no token or body', async () => {
      const token = wellFormedToken();
      const reason = `made-up-sentinel-${randomUUID()}`;
      const body = JSON.stringify({ outputs: [changed(graded(), 'results.0.reason', reason)] });

      // The token check itself meets the missing database.
      const response = await uploadText(token, body);
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual(INTERNAL_BODY);
      expect(error).toHaveBeenCalled();
      expect(error.mock.calls[0]?.[0]).toBe('runtimes: internal error');
      const hidden = [token, sha256(token), reason, body];
      for (const value of hidden) expect(allLogs()).not.toContain(value);

      // With the token check passed, the upload statement meets it: the uploads prefix.
      error.mockClear();
      vi.mocked(requireRuntime).mockResolvedValueOnce({ id: randomUUID(), userId: randomUUID() });
      const statement = await uploadText(token, body);
      expect(statement.status).toBe(500);
      expect(await statement.json()).toEqual(INTERNAL_BODY);
      expect(error).toHaveBeenCalled();
      expect(error.mock.calls[0]?.[0]).toBe('uploads: internal error');

      for (const value of hidden) expect(allLogs()).not.toContain(value);
    });

    it('UP-U-30: listUploads and report with no login cookie answer 401, also with a Runtime token', async () => {
      for (const auth of [{}, { authorization: `Bearer ${wellFormedToken()}` }] as Auth[]) {
        for (const [name, call] of [
          ['listUploads', () => listUploads(get('uploads', auth))],
          ['report', () => report(get('report', auth))],
        ] as const) {
          const response = await call();
          expect(response.status, name).toBe(401);
          await expectError(response, 401, 'unauthorized');
        }
      }
      expect(error).not.toHaveBeenCalled();
    });
  });
});

// --- Integration (TEST_DATABASE_URL) ---

describe.skipIf(!TEST_DATABASE_URL)('against Postgres', { timeout: 30_000 }, () => {
  usePostgres();

  interface Account {
    user: User;
    cookie: string;
  }

  interface Created {
    runtime: Runtime;
    token: string;
  }

  interface OutputRow {
    user_id: string;
    session_id: string;
    runtime_id: string | null;
    output: unknown;
    uploaded_at: Date;
  }

  async function account(tag: string): Promise<Account> {
    const response = await register(
      postText(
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
    const response = await createRuntime(
      postText('runtimes', JSON.stringify({ name }), { cookie }),
    );
    expect(response.status).toBe(201);
    return (await response.json()) as Created;
  }

  async function revoke(cookie: string, id: string): Promise<void> {
    const response = await revokeRuntime(
      new NextRequest(`${BASE}/runtimes/${id}`, {
        method: 'DELETE',
        headers: headersOf({ cookie }),
      }),
      id,
    );
    expect(response.status).toBe(204);
  }

  async function runtimeOf(cookie: string, id: string): Promise<Runtime | undefined> {
    const response = await listRuntimes(get('runtimes', { cookie }));
    expect(response.status).toBe(200);
    const { runtimes } = (await response.json()) as { runtimes: Runtime[] };
    return runtimes.find((runtime) => runtime.id === id);
  }

  async function stored(token: string, outputs: unknown[]): Promise<UploadResult> {
    const response = await upload(token, outputs);
    expect(response.status).toBe(200);
    return (await response.json()) as UploadResult;
  }

  async function rows(userId: string): Promise<OutputRow[]> {
    return query<OutputRow>(
      'SELECT user_id, session_id, runtime_id, output, uploaded_at FROM grade_outputs ' +
        'WHERE user_id = $1',
      [userId],
    );
  }

  async function rowOf(userId: string, id: string): Promise<OutputRow | undefined> {
    const [row] = await query<OutputRow>(
      'SELECT user_id, session_id, runtime_id, output, uploaded_at FROM grade_outputs ' +
        'WHERE user_id = $1 AND session_id = $2',
      [userId, id],
    );
    return row;
  }

  async function history(cookie: string): Promise<Upload[]> {
    const response = await listUploads(get('uploads', { cookie }));
    expect(response.status).toBe(200);
    const { uploads } = (await response.json()) as { uploads: Upload[] };
    return uploads;
  }

  async function reportOf(cookie: string): Promise<unknown> {
    const response = await report(get('report', { cookie }));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { report: unknown };
    expect(Object.keys(body)).toEqual(['report']);
    return body.report;
  }

  /** A JSON body of exactly `bytes` UTF-8 bytes: the outputs, padded with JSON whitespace. */
  function bodyOfBytes(bytes: number, outputs: unknown[]): string {
    const json = JSON.stringify({ outputs });
    const body = json + ' '.repeat(bytes - Buffer.byteLength(json, 'utf8'));
    expect(Buffer.byteLength(body, 'utf8')).toBe(bytes);
    return body;
  }

  /** Runs one upload with requireRuntime answering the real result, then `after(runtime)`. */
  function afterTokenCheck(
    after: (runtime: { id: string; userId: string }) => Promise<void>,
  ): void {
    vi.mocked(requireRuntime).mockImplementationOnce(async (request) => {
      const actual = await vi.importActual<typeof import('./runtimes.ts')>('./runtimes.ts');
      const result = await actual.requireRuntime(request);
      if (!(result instanceof NextResponse)) await after(result);
      return result;
    });
  }

  // storeUploads

  it('UP-I-01: a first upload stores every output, in body order, with one upload time', async () => {
    const { user, cookie } = await account('up-i-01');
    const { runtime, token } = await created(cookie);
    const a = graded(sessionId('up-i-01-a'));
    const b = skipped(sessionId('up-i-01-b'));
    expect(await stored(token, [a, b])).toEqual({
      stored: [a.sessionId, b.sessionId],
      alreadyStored: [],
    });
    const [rowA, rowB] = [await rowOf(user.id, a.sessionId), await rowOf(user.id, b.sessionId)];
    expect(rowA).toMatchObject({ user_id: user.id, runtime_id: runtime.id, output: a });
    expect(rowB).toMatchObject({ user_id: user.id, runtime_id: runtime.id, output: b });
    expect(rowA?.output).toEqual(a);
    expect(rowB?.output).toEqual(b);
    expect(rowA?.uploaded_at).toEqual(rowB?.uploaded_at);
    expect(await rows(user.id)).toHaveLength(2);
  });

  it('UP-I-02: a repeat upload stores only the new output and keeps the first ones', async () => {
    const { user, cookie } = await account('up-i-02');
    const { token } = await created(cookie);
    const a = graded(sessionId('up-i-02-a'));
    const b = graded(sessionId('up-i-02-b'));
    const c = graded(sessionId('up-i-02-c'));
    await stored(token, [a, b]);
    const changedA = changed(a, 'results.0.reason', 'made-up changed reason');
    const changedB = changed(b, 'results.0.reason', 'made-up changed reason');
    expect(await stored(token, [changedA, changedB, c])).toEqual({
      stored: [c.sessionId],
      alreadyStored: [a.sessionId, b.sessionId],
    });
    expect((await rowOf(user.id, a.sessionId))?.output).toEqual(a);
    expect((await rowOf(user.id, b.sessionId))?.output).toEqual(b);
    expect(await rows(user.id)).toHaveLength(3);
  });

  it('UP-I-03: a Session id twice in one body: the first is stored, the later one is already stored', async () => {
    const { user, cookie } = await account('up-i-03');
    const { token } = await created(cookie);
    const a = graded(sessionId('up-i-03-a'));
    const b = graded(sessionId('up-i-03-b'));
    const later = changed(a, 'results.0.reason', 'made-up later reason');
    expect(await stored(token, [a, b, later])).toEqual({
      stored: [a.sessionId, b.sessionId],
      alreadyStored: [a.sessionId],
    });
    expect((await rowOf(user.id, a.sessionId))?.output).toEqual(a);
    expect(await rows(user.id)).toHaveLength(2);
  });

  it('UP-I-04: a Session id is stored once per user, not per Runtime', async () => {
    const { user, cookie } = await account('up-i-04');
    const other = await account('up-i-04-other');
    const first = await created(cookie, 'made-up first');
    const second = await created(cookie, 'made-up second');
    const theirs = await created(other.cookie);
    const a = graded(sessionId('up-i-04'));
    await stored(first.token, [a]);
    const before = await rowOf(user.id, a.sessionId);

    expect(await stored(second.token, [changed(a, 'results.0.reason', 'made-up second')])).toEqual({
      stored: [],
      alreadyStored: [a.sessionId],
    });
    const theirOutput = changed(a, 'results.0.reason', 'made-up other user');
    expect(await stored(theirs.token, [theirOutput])).toEqual({
      stored: [a.sessionId],
      alreadyStored: [],
    });

    expect(await rowOf(user.id, a.sessionId)).toEqual(before);
    expect(before?.runtime_id).toBe(first.runtime.id);
    const theirRow = await rowOf(other.user.id, a.sessionId);
    expect(theirRow).toMatchObject({ runtime_id: theirs.runtime.id, output: theirOutput });
    expect(theirRow?.output).toEqual(theirOutput);
  });

  it('UP-I-05: two uploads of one new Session id at once store it once, with no 500', async () => {
    const { user, cookie } = await account('up-i-05');
    const first = await created(cookie, 'made-up first');
    const second = await created(cookie, 'made-up second');
    const a = graded(sessionId('up-i-05'));
    const responses = await Promise.all([upload(first.token, [a]), upload(second.token, [a])]);
    const results: UploadResult[] = [];
    for (const response of responses) {
      expect(response.status).toBe(200);
      results.push((await response.json()) as UploadResult);
    }
    const sorted = [...results].sort((x, y) => y.stored.length - x.stored.length);
    expect(sorted).toEqual([
      { stored: [a.sessionId], alreadyStored: [] },
      { stored: [], alreadyStored: [a.sessionId] },
    ]);
    expect(await rows(user.id)).toHaveLength(1);
    expect(error).not.toHaveBeenCalled();
  });

  it('UP-I-06: lastUploadAt is set only when an upload stores an output', async () => {
    const { user, cookie } = await account('up-i-06');
    const { runtime, token } = await created(cookie, 'made-up uploading');
    const idle = await created(cookie, 'made-up idle');
    expect((await runtimeOf(cookie, runtime.id))?.lastUploadAt).toBeNull();

    const a = graded(sessionId('up-i-06'));
    const start = Date.now();
    await stored(token, [a]);
    const end = Date.now();
    const lastUploadAt = (await runtimeOf(cookie, runtime.id))?.lastUploadAt ?? '';
    expect(new Date(lastUploadAt).toISOString()).toBe(lastUploadAt);
    // One second of slack for the clock of the Postgres container.
    expect(new Date(lastUploadAt).getTime()).toBeGreaterThanOrEqual(start - 1000);
    expect(new Date(lastUploadAt).getTime()).toBeLessThanOrEqual(end + 1000);
    expect((await rowOf(user.id, a.sessionId))?.uploaded_at.toISOString()).toBe(lastUploadAt);

    expect(await stored(token, [a])).toEqual({ stored: [], alreadyStored: [a.sessionId] });
    expect((await runtimeOf(cookie, runtime.id))?.lastUploadAt).toBe(lastUploadAt);
    expect((await runtimeOf(cookie, idle.runtime.id))?.lastUploadAt).toBeNull();
  });

  it('UP-I-07: one invalid output rejects the whole body', async () => {
    const { user, cookie } = await account('up-i-07');
    const { runtime, token } = await created(cookie);
    const response = await upload(token, [
      graded(sessionId('up-i-07-valid')),
      changed(graded(sessionId('up-i-07-invalid')), 'status', 'made-up'),
    ]);
    await expectError(response, 400, 'bad_request', 'outputs[1]');
    expect(await rows(user.id)).toEqual([]);
    expect((await runtimeOf(cookie, runtime.id))?.lastUploadAt).toBeNull();
  });

  it('UP-I-08: NUL, a lone surrogate and 1e400 answer 400 and store nothing', async () => {
    const { user, cookie } = await account('up-i-08');
    const { token } = await created(cookie);
    const nul = JSON.stringify({
      outputs: [changed(graded(sessionId('up-i-08')), 'results.0.reason', 'made-up\u0000reason')],
    });
    const lone = JSON.stringify({
      outputs: [changed(graded(sessionId('up-i-08')), 'results.0.reason', 'made-up \ud800')],
    });
    expect(lone).toContain('\\ud800');
    const huge = JSON.stringify({ outputs: [graded(sessionId('up-i-08'))] }).replace(
      '"input":120',
      '"input":1e400',
    );
    expect(huge).toContain('1e400');
    const cases: [string, string][] = [
      [nul, `${SKILL}.reason`],
      [lone, `${SKILL}.reason`],
      [huge, `${OUT}.usage[0].input`],
    ];
    for (const [body, at] of cases) {
      await expectError(await uploadText(token, body), 400, 'bad_request', at);
    }
    expect(await rows(user.id)).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });

  it('UP-I-09: an unknown or revoked token answers 401 before the body is read', async () => {
    const { user, cookie } = await account('up-i-09');
    const { runtime, token: revokedToken } = await created(cookie);
    await revoke(cookie, runtime.id);
    for (const token of [wellFormedToken(), revokedToken]) {
      await expectInvalidToken(await uploadText(token, 'not json'));
      await expectInvalidToken(
        await uploadText(token, JSON.stringify({ outputs: [graded()] }), {
          'content-length': String(MAX_UPLOAD_BYTES + 1),
        }),
      );
    }
    expect(await rows(user.id)).toEqual([]);
    // The token is refused while the row stays (SELECT *: a missing column is a missing value).
    const [row] = await query<Record<string, unknown>>('SELECT * FROM runtimes WHERE id = $1', [
      runtime.id,
    ]);
    expect(row, 'the revoked Runtime’s row').toBeDefined();
    expect(row?.revoked_at).toBeInstanceOf(Date);
  });

  it('UP-I-10: a body not sent as JSON, or not a JSON object, answers 400 naming body', async () => {
    const { user, cookie } = await account('up-i-10');
    const { token } = await created(cookie);
    for (const contentType of ['text/plain', undefined]) {
      // A byte body, so no content-type is added when none is given.
      const request = new NextRequest(`${BASE}/uploads`, {
        method: 'POST',
        body: new TextEncoder().encode(JSON.stringify({ outputs: [graded()] })),
        headers: {
          authorization: `Bearer ${token}`,
          ...(contentType === undefined ? {} : { 'content-type': contentType }),
        },
      });
      expect(request.headers.get('content-type')).toBe(contentType ?? null);
      await expectError(await storeUploads(request), 400, 'bad_request', 'body');
    }
    for (const text of ['null', '[]']) {
      await expectError(await uploadText(token, text), 400, 'bad_request', 'body');
    }
    expect(await rows(user.id)).toEqual([]);
  });

  it('UP-I-11: a content-length of 5 MB + 1 answers 413 naming 5 MB', async () => {
    const { user, cookie } = await account('up-i-11');
    const { token } = await created(cookie);
    const response = await uploadText(token, JSON.stringify({ outputs: [graded()] }), {
      'content-length': String(MAX_UPLOAD_BYTES + 1),
    });
    const body = await expectError(response, 413, 'payload_too_large');
    expect(body.error.message).toContain('5 MB');
    expect(await rows(user.id)).toEqual([]);
  });

  it('UP-I-12: a streamed body is refused with 413 once past 5 MB, without reading the rest', async () => {
    const { user, cookie } = await account('up-i-12');
    const { token } = await created(cookie);
    const CHUNK = 65_536; // 80 chunks are exactly 5 MB; the 81st passes the limit
    const SENTINEL_PULL = 90; // never reached by a reader that stops after the 81st chunk
    const stream = streamed({ authorization: `Bearer ${token}` }, CHUNK, SENTINEL_PULL);
    expect(stream.request.headers.get('content-length')).toBeNull();
    await expectError(await storeUploads(stream.request), 413, 'payload_too_large');
    expect(stream.pulls()).toBeLessThan(SENTINEL_PULL);
    expect(stream.cancelled()).toBe(true);
    expect(await rows(user.id)).toEqual([]);
  });

  it('UP-I-13: a body of exactly 5 MB, a content-length of 5 MB and a 2 MB body are stored', async () => {
    const { user, cookie } = await account('up-i-13');
    const { token } = await created(cookie);
    const exact = graded(sessionId('up-i-13-exact'));
    const header = graded(sessionId('up-i-13-header'));
    const twoMb = graded(sessionId('up-i-13-two'));
    const answers = [
      await uploadText(token, bodyOfBytes(MAX_UPLOAD_BYTES, [exact])),
      await uploadText(token, JSON.stringify({ outputs: [header] }), {
        'content-length': String(MAX_UPLOAD_BYTES),
      }),
      await uploadText(token, bodyOfBytes(2 * MB, [twoMb])),
    ];
    const expected = [exact, header, twoMb];
    for (const [i, response] of answers.entries()) {
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        stored: [expected[i]?.sessionId],
        alreadyStored: [],
      });
    }
    expect(await rows(user.id)).toHaveLength(3);
  });

  it('UP-I-14: a Runtime revoked after the token check answers the token 401 and stores nothing', async () => {
    const { user, cookie } = await account('up-i-14');
    const { runtime, token } = await created(cookie);
    // The real revoke, so the row stays (soft delete) and only active_runtimes leaves it out.
    afterTokenCheck(async (checked) => {
      await revoke(cookie, checked.id);
    });
    warn.mockClear();
    await expectInvalidToken(await upload(token, [graded(sessionId('up-i-14'))]));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toBe('uploads: Runtime revoked during upload');
    expect(allLogs()).not.toContain(token);
    expect(allLogs()).not.toContain(sha256(token));
    expect(await rows(user.id)).toEqual([]);
    const [row] = await query<Record<string, unknown>>('SELECT * FROM runtimes WHERE id = $1', [
      runtime.id,
    ]);
    expect(row, 'the revoked Runtime’s row').toBeDefined();
    expect(row?.revoked_at).toBeInstanceOf(Date);
  });

  it('UP-I-15: any other error of the upload statement answers 500 and logs no detail, token or body', async () => {
    const { user, cookie } = await account('up-i-15');
    const { token } = await created(cookie);
    const sentinel = `made-up-sentinel-${randomUUID()}`;
    // loggableError keeps `code`, so the sentinel sits in the fields it must drop.
    const failure = Object.assign(new Error('made-up statement failure'), {
      code: 'XX000',
      detail: `Failing row contains (${sentinel}).`,
      parameters: [sentinel],
    });
    afterTokenCheck(async () => {
      vi.mocked(query).mockRejectedValueOnce(failure);
    });
    const reason = `made-up-reason-${randomUUID()}`;
    const body = JSON.stringify({
      outputs: [changed(graded(sessionId('up-i-15')), 'results.0.reason', reason)],
    });
    error.mockClear();
    const response = await uploadText(token, body);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual(INTERNAL_BODY);
    expect(error).toHaveBeenCalled();
    expect(error.mock.calls[0]?.[0]).toBe('uploads: internal error');
    const logs = allLogs();
    for (const hidden of [sentinel, token, sha256(token), reason, body]) {
      expect(logs).not.toContain(hidden);
    }
    expect(await rows(user.id)).toEqual([]);
  });

  // listUploads and report

  it('UP-I-16: listUploads answers each upload with its Session id, Runtime, time and output', async () => {
    const { cookie } = await account('up-i-16');
    const { runtime, token } = await created(cookie, 'made-up named runtime');
    const a = graded(sessionId('up-i-16'));
    await stored(token, [a]);
    const response = await listUploads(get('uploads', { cookie }));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { uploads: Upload[] };
    expect(Object.keys(body)).toEqual(['uploads']);
    expect(body.uploads).toHaveLength(1);
    const [item] = body.uploads;
    expect(Object.keys(item ?? {}).sort()).toEqual([
      'output',
      'runtimeCreatedAt',
      'runtimeId',
      'runtimeName',
      'runtimeRevoked',
      'sessionId',
      'uploadedAt',
    ]);
    expect(item).toEqual({
      sessionId: a.sessionId,
      runtimeId: runtime.id,
      runtimeName: 'made-up named runtime',
      runtimeRevoked: false,
      runtimeCreatedAt: runtime.createdAt,
      uploadedAt: expect.any(String),
      output: a,
    });
    expect((await runtimeOf(cookie, runtime.id))?.createdAt).toBe(item?.runtimeCreatedAt);
    expect(new Date(item?.uploadedAt ?? '').toISOString()).toBe(item?.uploadedAt);
  });

  it('INT-126-01: two Runtimes of one user with the same name each name their own id and created time', async () => {
    const { cookie } = await account('int-126-01');
    const first = await created(cookie, 'made-up twin');
    const second = await created(cookie, 'made-up twin');
    expect(first.runtime.id).not.toBe(second.runtime.id);
    const a = graded(sessionId('int-126-01-a'));
    const b = graded(sessionId('int-126-01-b'));
    await stored(first.token, [a]);
    await stored(second.token, [b]);
    const items = await history(cookie);
    const fields = ({
      sessionId,
      runtimeId,
      runtimeName,
      runtimeRevoked,
      runtimeCreatedAt,
    }: Upload) => ({
      sessionId,
      runtimeId,
      runtimeName,
      runtimeRevoked,
      runtimeCreatedAt,
    });
    expect(items.map(fields)).toEqual([
      {
        sessionId: b.sessionId,
        runtimeId: second.runtime.id,
        runtimeName: 'made-up twin',
        runtimeRevoked: false,
        runtimeCreatedAt: second.runtime.createdAt,
      },
      {
        sessionId: a.sessionId,
        runtimeId: first.runtime.id,
        runtimeName: 'made-up twin',
        runtimeRevoked: false,
        runtimeCreatedAt: first.runtime.createdAt,
      },
    ]);
  });

  it('INT-126-02: a legacy row with no Runtime answers null id, name and created time, not revoked', async () => {
    const { user, cookie } = await account('int-126-02');
    const legacy = graded(sessionId('int-126-02'));
    await query(
      'INSERT INTO grade_outputs (user_id, session_id, runtime_id, output, uploaded_at) ' +
        'VALUES ($1, $2, NULL, $3::jsonb, now())',
      [user.id, legacy.sessionId, JSON.stringify(legacy)],
    );
    const items = await history(cookie);
    expect(items).toEqual([
      {
        sessionId: legacy.sessionId,
        runtimeId: null,
        runtimeName: null,
        runtimeRevoked: false,
        runtimeCreatedAt: null,
        uploadedAt: expect.any(String),
        output: legacy,
      },
    ]);
  });

  it('INT-126-03: another user’s outputs and Runtimes never appear, also with the same Runtime name', async () => {
    const { cookie } = await account('int-126-03');
    const other = await account('int-126-03-other');
    const none = await account('int-126-03-none');
    const mine = await created(cookie, 'made-up shared name');
    const theirs = await created(other.cookie, 'made-up shared name');
    const a = graded(sessionId('int-126-03-a'));
    const b = graded(sessionId('int-126-03-b'));
    await stored(mine.token, [a]);
    await stored(theirs.token, [b]);
    const items = await history(cookie);
    expect(items.map((item) => [item.sessionId, item.runtimeId])).toEqual([
      [a.sessionId, mine.runtime.id],
    ]);
    const text = JSON.stringify(items);
    expect(text).not.toContain(theirs.runtime.id);
    expect(text).not.toContain(b.sessionId);
    expect(await history(none.cookie)).toEqual([]);
  });

  it('UP-I-17: the history lists the newest upload first, ties by Session id descending', async () => {
    const { cookie } = await account('up-i-17');
    const { token } = await created(cookie);
    const tag = randomUUID();
    const [z, a, m] = ['z', 'a', 'm'].map((letter) => graded(`${letter}-${tag}`));
    if (z === undefined || a === undefined || m === undefined) throw new Error('no outputs');
    await stored(token, [z, a]);
    await stored(token, [m]);
    expect((await history(cookie)).map((item) => item.sessionId)).toEqual([
      m.sessionId,
      z.sessionId,
      a.sessionId,
    ]);
  });

  it('UP-I-19: report is buildReport over the outputs in upload order, the reverse of the history', async () => {
    const { cookie } = await account('up-i-19');
    const { token } = await created(cookie);
    const tag = randomUUID();
    const [z, a, m] = ['z', 'a', 'm'].map((letter) => graded(`${letter}-${tag}`));
    const s = skipped(`s-${tag}`);
    if (z === undefined || a === undefined || m === undefined) throw new Error('no outputs');
    await stored(token, [z, a]);
    await stored(token, [m]);
    await stored(token, [s]);
    const answered = (await reportOf(cookie)) as ReturnType<typeof buildReport>;
    expect(answered).toEqual(buildReport([a, z, m, s]));
    expect(answered.conditions.gradedSessionIds).toEqual([a.sessionId, z.sessionId, m.sessionId]);
    expect(answered.conditions.skippedSessions).toEqual([
      { sessionId: s.sessionId, reason: 'session_too_long', chars: s.chars, limit: s.limit },
    ]);
    expect((await history(cookie)).map((item) => item.sessionId)).toEqual([
      s.sessionId,
      m.sessionId,
      z.sessionId,
      a.sessionId,
    ]);
  });

  it('UP-I-20: history and report hold only the user’s own outputs', async () => {
    const { cookie } = await account('up-i-20');
    const other = await account('up-i-20-other');
    const none = await account('up-i-20-none');
    const mine = await created(cookie);
    const theirs = await created(other.cookie);
    // One upload, so the tie breaks by Session id: s-… after b-….
    const tag = randomUUID();
    const shared = `s-${tag}`;
    const a = graded(shared);
    const b = skipped(`b-${tag}`);
    const theirA: GradeOutput = changed(graded(shared), 'results.0.reason', 'made-up theirs');
    const theirC = graded(sessionId('up-i-20-c'));
    await stored(mine.token, [a, b]);
    await stored(theirs.token, [theirA, theirC]);

    const items = await history(cookie);
    expect(items.map((item) => item.output)).toEqual([a, b]);
    expect(JSON.stringify(items)).not.toContain('made-up theirs');
    expect(JSON.stringify(items)).not.toContain(theirC.sessionId);
    expect(await reportOf(cookie)).toEqual(buildReport([b, a]));

    expect(await history(none.cookie)).toEqual([]);
    expect(await reportOf(none.cookie)).toEqual(buildReport([]));
  });

  it('UP-I-21: logs and refusals leak no token, hash, header or output text', async () => {
    const { cookie } = await account('up-i-21');
    const { token } = await created(cookie);
    const sentinel = `made-up-sentinel-${randomUUID()}`;
    const output = graded(sessionId('up-i-21'));
    const withText = changed(
      changed(
        changed(output, 'results.0.reason', `${sentinel}-reason`),
        'results.0.quote',
        `${sentinel}-quote`,
      ),
      'results.0.suggestion.change',
      `${sentinel}-suggestion`,
    );
    const key = `made-up-key-${randomUUID()}`;
    info.mockClear();
    warn.mockClear();
    error.mockClear();

    await stored(token, [withText]);
    await stored(token, [withText]);
    const refusedResponse = await upload(token, [
      changed(graded(sessionId('up-i-21-refused')), `results.0.${key}`, `${sentinel}-unknown`),
    ]);
    const refusedText = await refusedResponse.text();
    expect(refusedResponse.status).toBe(400);
    await history(cookie);
    await reportOf(cookie);

    const logs = allLogs();
    for (const hidden of [token, sha256(token), `Bearer ${token}`, sentinel, key]) {
      expect(logs).not.toContain(hidden);
    }
    expect(refusedText).not.toContain(sentinel);
    expect(refusedText).not.toContain(key);
  });

  it('UP-I-22: an estimatedCostUsd is stored, answered in the history and in the report', async () => {
    const { cookie } = await account('up-i-22');
    const { token } = await created(cookie);
    const output = changed(graded(sessionId('up-i-22')), 'estimatedCostUsd', 0.31);

    expect(await stored(token, [output])).toEqual({
      stored: [output.sessionId],
      alreadyStored: [],
    });
    const items = await history(cookie);
    expect(items.map((item) => item.output)).toEqual([output]);
    const answered = (await reportOf(cookie)) as ReturnType<typeof buildReport>;
    expect(answered.conditions.gradedSessionCostsUsd).toEqual([0.31]);
  });

  it('UP-I-23: a live Runtime sending only Session ids already stored gets them all in alreadyStored, not 401 (regression guard)', async () => {
    const { user, cookie } = await account('up-i-23');
    const first = await created(cookie, 'made-up first');
    const second = await created(cookie, 'made-up second');
    const a = graded(sessionId('up-i-23-a'));
    const b = skipped(sessionId('up-i-23-b'));
    await stored(first.token, [a, b]);
    const before = await rows(user.id);
    warn.mockClear();

    for (const token of [first.token, second.token]) {
      const response = await upload(token, [a, b]);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        stored: [],
        alreadyStored: [a.sessionId, b.sessionId],
      });
    }
    expect(
      warn.mock.calls.filter((call) => call[0] === 'uploads: Runtime revoked during upload'),
    ).toEqual([]);
    expect(await rows(user.id)).toEqual(before);
  });

  // The lock window is short, so one run may not hit it; several rounds make a deadlock likely.
  it('UP-I-24: concurrent uploads from one Runtime with different Session ids all answer 200 and store every output', async () => {
    const { user, cookie } = await account('up-i-24');
    const runtime = await created(cookie);
    const ids: string[] = [];
    for (let round = 0; round < 5; round += 1) {
      const outputs = [0, 1, 2, 3].map((i) => graded(sessionId(`up-i-24-${round}-${i}`)));
      const responses = await Promise.all(outputs.map((o) => upload(runtime.token, [o])));
      for (const [i, response] of responses.entries()) {
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
          stored: [outputs[i]?.sessionId],
          alreadyStored: [],
        });
      }
      ids.push(...outputs.map((o) => o.sessionId));
    }
    expect((await rows(user.id)).map((row) => row.session_id).sort()).toEqual(ids.sort());
    expect(error).not.toHaveBeenCalled();
  });

  // --- On #127's soft-delete revoke (revoked_at, active_runtimes) ---

  describe('the Upload history after a revoke (needs #127)', () => {
    async function finishedRequest(userId: string, runtimeId: string): Promise<void> {
      await query(
        'INSERT INTO grading_requests ' +
          '(id, user_id, runtime_id, status, options, counts, created_at, finished_at) ' +
          "VALUES ($1, $2, $3, 'done', $4::jsonb, $5::jsonb, now(), now())",
        [
          randomUUID(),
          userId,
          runtimeId,
          JSON.stringify({ model: 'sonnet', days: 7, skipChangedWithinMinutes: 30, limit: 20 }),
          JSON.stringify({ graded: 1, skipped: 0, failed: 0, uploaded: 1 }),
        ],
      );
    }

    it('UP-I-18: outputs of a revoked Runtime stay, with its name, id and created time, marked revoked', async () => {
      const { cookie } = await account('up-i-18');
      const revoked = await created(cookie, 'made-up revoked');
      const kept = await created(cookie, 'made-up kept');
      const a = graded(sessionId('up-i-18-a'));
      const b = graded(sessionId('up-i-18-b'));
      await stored(revoked.token, [a]);
      await stored(kept.token, [b]);
      await revoke(cookie, revoked.runtime.id);
      const items = await history(cookie);
      expect(
        items.map(({ sessionId, runtimeId, runtimeName, runtimeRevoked, runtimeCreatedAt }) => ({
          sessionId,
          runtimeId,
          runtimeName,
          runtimeRevoked,
          runtimeCreatedAt,
        })),
      ).toEqual([
        {
          sessionId: b.sessionId,
          runtimeId: kept.runtime.id,
          runtimeName: 'made-up kept',
          runtimeRevoked: false,
          runtimeCreatedAt: kept.runtime.createdAt,
        },
        {
          sessionId: a.sessionId,
          runtimeId: revoked.runtime.id,
          runtimeName: 'made-up revoked',
          runtimeRevoked: true,
          runtimeCreatedAt: revoked.runtime.createdAt,
        },
      ]);
      expect(await reportOf(cookie)).toEqual(buildReport([a, b]));
    });

    it('INT-126-04: after a revoke only the Upload history names the Runtime; the other answers are unchanged', async () => {
      const { user, cookie } = await account('int-126-04');
      const { runtime, token } = await created(cookie, 'made-up gone');
      const a = graded(sessionId('int-126-04'));
      await stored(token, [a]);
      await finishedRequest(user.id, runtime.id);
      await revoke(cookie, runtime.id);

      expect(await runtimeOf(cookie, runtime.id)).toBeUndefined();
      const requests = await listGradingRequests(get('grading-requests', { cookie }));
      expect(requests.status).toBe(200);
      const { requests: listed } = (await requests.json()) as { requests: GradingRequest[] };
      expect(listed.map((r) => r.runtimeId)).toEqual([null]);
      expect(await reportOf(cookie)).toEqual(buildReport([a]));

      const [item] = await history(cookie);
      expect(item?.runtimeId).toBe(runtime.id);
      expect(item?.runtimeName).toBe('made-up gone');
      expect(item?.runtimeRevoked).toBe(true);
    });

    it('INT-126-05: a revoked and a live Runtime with one name stay apart', async () => {
      const { cookie } = await account('int-126-05');
      const old = await created(cookie, 'made-up laptop');
      const a = graded(sessionId('int-126-05-a'));
      await stored(old.token, [a]);
      await revoke(cookie, old.runtime.id);
      const fresh = await created(cookie, 'made-up laptop');
      const b = graded(sessionId('int-126-05-b'));
      await stored(fresh.token, [b]);
      const items = await history(cookie);
      expect(items.map((item) => [item.sessionId, item.runtimeId, item.runtimeRevoked])).toEqual([
        [b.sessionId, fresh.runtime.id, false],
        [a.sessionId, old.runtime.id, true],
      ]);
    });
  });
});
