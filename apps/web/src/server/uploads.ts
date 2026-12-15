// Uploads of Grader outputs, the Upload history and the report over Postgres (docs/tech/web.md 1.5, 1.6).
import type { GradeOutput } from '@skill-scope/grader';
import { buildReport } from '@skill-scope/report';
import type { NextRequest } from 'next/server.js';
import { NextResponse } from 'next/server.js';
import type { Upload, UploadResult } from '../api.ts';
import { requireUser } from './auth.ts';
import { query } from './db.ts';
import {
  badRequest,
  internalError,
  isCostUsd,
  MAX_UPLOAD_BYTES,
  readJsonObject,
  unauthorized,
} from './http.ts';
import { INVALID_TOKEN, requireRuntime } from './runtimes.ts';

export const MAX_OUTPUTS = 100;
export const MAX_SESSION_ID_LENGTH = 200;
// Like text() in packages/grader/src/validate.ts: at most 1,000 `.length` (UTF-16 code units),
// so no output the Grader accepts is refused.
const MAX_TEXT_LENGTH = 1000;
// With the u flag, a surrogate class matches only an unpaired surrogate.
const LONE_SURROGATE_RE = /[\uD800-\uDFFF]/u;

const INVOCATIONS = ['used_as_needed', 'missed', 'unwarranted', 'not_relevant', 'cannot_judge'];
const SKILL_EXECUTIONS = ['followed', 'not_followed', 'cannot_judge'];
const SUBAGENT_EXECUTIONS = ['done_well', 'done_poorly', 'cannot_judge'];
const ADHERENCES = ['followed', 'violated', 'not_applicable', 'cannot_judge'];
const CANNOT_JUDGE_CAUSES = ['grader_failed', 'insufficient_evidence'];

// The keys of each GradeOutput object: any other key is refused (docs/dev/security.md A06).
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

type Check = (value: unknown, path: string) => void;
type Fields = Record<string, unknown>;

class Refused extends Error {}

// The message names the path and the rule, never a value or an unknown key.
function fail(path: string, rule: string): never {
  throw new Refused(`${path} ${rule}`);
}

function object(value: unknown, path: string): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(path, 'must be an object');
  }
  return value as Fields;
}

function onlyKeys(fields: Fields, path: string, allowed: readonly string[]): void {
  if (Object.keys(fields).some((key) => !allowed.includes(key))) {
    fail(path, 'has a field that is not allowed');
  }
}

// Postgres jsonb refuses NUL and lone surrogates; refusing them here keeps them a 400.
function string(value: unknown, path: string): string {
  if (typeof value !== 'string') fail(path, 'must be a string');
  if (value.includes('\u0000') || LONE_SURROGATE_RE.test(value)) {
    fail(path, 'must not hold NUL or a lone surrogate');
  }
  return value;
}

function text(value: unknown, path: string): void {
  if (string(value, path).length > MAX_TEXT_LENGTH) {
    fail(path, 'must be at most 1,000 characters');
  }
}

function number(value: unknown, path: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(path, 'must be a number');
}

function costUsd(value: unknown, path: string): void {
  if (!isCostUsd(value)) fail(path, 'must be a number of at least 0');
}

function label(value: unknown, path: string, allowed: readonly string[]): string {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    fail(path, `must be one of: ${allowed.join(', ')}`);
  }
  return value;
}

function each(value: unknown, path: string, check: Check): void {
  if (!Array.isArray(value)) fail(path, 'must be an array');
  value.forEach((item: unknown, k) => check(item, `${path}[${k}]`));
}

function evidence(value: unknown, path: string): void {
  each(value, path, (item, itemPath) => {
    if (!Array.isArray(item) || item.length === 0 || !item.every((n) => Number.isInteger(n))) {
      fail(itemPath, 'must be a non-empty array of integers');
    }
  });
}

// Present means it must pass its check; JSON null never passes.
function optional(fields: Fields, key: string, path: string, check: Check): void {
  if (fields[key] !== undefined) check(fields[key], `${path}.${key}`);
}

function suggestion(value: unknown, path: string): void {
  const fields = object(value, path);
  onlyKeys(fields, path, SUGGESTION_KEYS);
  text(fields.change, `${path}.change`);
  text(fields.reason, `${path}.reason`);
}

function instruction(value: unknown, path: string): void {
  const fields = object(value, path);
  onlyKeys(fields, path, INSTRUCTION_KEYS);
  text(fields.quote, `${path}.quote`);
  text(fields.reason, `${path}.reason`);
  label(fields.adherence, `${path}.adherence`, ADHERENCES);
  evidence(fields.evidence, `${path}.evidence`);
  optional(fields, 'cannotJudgeCause', path, (v, p) => label(v, p, ['insufficient_evidence']));
  optional(fields, 'cause', path, text);
  optional(fields, 'suggestion', path, suggestion);
}

function result(value: unknown, path: string): void {
  const fields = object(value, path);
  const target = object(fields.target, `${path}.target`);
  const kind = label(target.kind, `${path}.target.kind`, ['skill', 'subagent', 'rule_file']);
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
}

function usage(value: unknown, path: string): void {
  const fields = object(value, path);
  onlyKeys(fields, path, USAGE_KEYS);
  string(fields.model, `${path}.model`);
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) {
    number(fields[key], `${path}.${key}`);
  }
}

function output(value: unknown, path: string): void {
  const fields = object(value, path);
  const status = label(fields.status, `${path}.status`, ['graded', 'skipped']);
  onlyKeys(fields, path, status === 'graded' ? GRADED_KEYS : SKIPPED_KEYS);
  const id = string(fields.sessionId, `${path}.sessionId`);
  if (id.length < 1 || id.length > MAX_SESSION_ID_LENGTH) {
    fail(`${path}.sessionId`, 'must be 1 to 200 characters');
  }
  if (status === 'skipped') {
    label(fields.reason, `${path}.reason`, ['session_too_long']);
    number(fields.chars, `${path}.chars`);
    number(fields.limit, `${path}.limit`);
    return;
  }
  const grader = object(fields.grader, `${path}.grader`);
  onlyKeys(grader, `${path}.grader`, GRADER_KEYS);
  string(grader.model, `${path}.grader.model`);
  string(grader.promptVersion, `${path}.grader.promptVersion`);
  each(fields.usage, `${path}.usage`, usage);
  optional(fields, 'estimatedCostUsd', path, costUsd);
  each(fields.results, `${path}.results`, result);
}

/** The outputs of an upload body, or the 400 message naming the first field that fails. */
export function readOutputs(body: Record<string, unknown>): GradeOutput[] | string {
  try {
    onlyKeys(body, 'body', ['outputs']);
    const { outputs } = body;
    if (!Array.isArray(outputs) || outputs.length < 1 || outputs.length > MAX_OUTPUTS) {
      fail('outputs', 'must be an array of 1 to 100 Grader outputs');
    }
    outputs.forEach((item: unknown, i) => output(item, `outputs[${i}]`));
    return outputs as GradeOutput[];
  } catch (cause) {
    if (cause instanceof Refused) return cause.message;
    throw cause;
  }
}

/** POST /api/uploads */
export async function storeUploads(request: NextRequest): Promise<NextResponse> {
  try {
    // The token first, so no unauthenticated body is read.
    const runtime = await requireRuntime(request);
    if (runtime instanceof NextResponse) return runtime;
    const body = await readJsonObject(request, MAX_UPLOAD_BYTES);
    if (body instanceof NextResponse) return body;
    const outputs = readOutputs(body);
    if (typeof outputs === 'string') return badRequest(outputs);
    // The first output of each Session id; later repeats in the body are already stored.
    const firsts = new Map<string, GradeOutput>();
    for (const output of outputs) {
      if (!firsts.has(output.sessionId)) firsts.set(output.sessionId, output);
    }
    // One statement, so the Runtime check, storing and lastUploadAt commit together with one now().
    // The lock on the active Runtime makes a revoke wait until this commits. It is FOR NO KEY UPDATE,
    // the lock the lastUploadAt update takes, so two uploads from one Runtime queue instead of each
    // holding FOR SHARE and deadlocking on that update.
    const [row] = await query<{ live: boolean; stored: string[] }>(
      'WITH live AS (' +
        'SELECT id FROM active_runtimes WHERE id = $2 AND user_id = $1 FOR NO KEY UPDATE' +
        '), stored AS (' +
        'INSERT INTO grade_outputs (user_id, session_id, runtime_id, output, uploaded_at) ' +
        "SELECT $1, value->>'sessionId', $2, value, now() FROM jsonb_array_elements($3::jsonb) " +
        'WHERE EXISTS (SELECT 1 FROM live) ' +
        'ON CONFLICT (user_id, session_id) DO NOTHING RETURNING session_id' +
        '), touched AS (' +
        'UPDATE runtimes SET last_upload_at = now() ' +
        'WHERE id = $2 AND user_id = $1 AND EXISTS (SELECT 1 FROM stored)' +
        ') SELECT EXISTS (SELECT 1 FROM live) AS live, ARRAY(SELECT session_id FROM stored) AS stored',
      [runtime.userId, runtime.id, JSON.stringify([...firsts.values()])],
    );
    if (row === undefined) throw new Error('SELECT answered no row');
    if (!row.live) {
      // The Runtime was revoked after the token check: the same 401 as a revoked token.
      console.warn('uploads: Runtime revoked during upload', {
        userId: runtime.userId,
        runtimeId: runtime.id,
      });
      return unauthorized(INVALID_TOKEN);
    }
    const storedNow = new Set(row.stored);
    const answer: UploadResult = { stored: [], alreadyStored: [] };
    for (const output of outputs) {
      const isStored = firsts.get(output.sessionId) === output && storedNow.has(output.sessionId);
      (isStored ? answer.stored : answer.alreadyStored).push(output.sessionId);
    }
    console.info('uploads: stored', {
      userId: runtime.userId,
      runtimeId: runtime.id,
      stored: answer.stored.length,
      alreadyStored: answer.alreadyStored.length,
    });
    return NextResponse.json(answer);
  } catch (cause) {
    return internalError('uploads', cause);
  }
}

/** GET /api/uploads */
export async function listUploads(request: NextRequest): Promise<NextResponse> {
  try {
    const user = await requireUser(request);
    if (user instanceof NextResponse) return user;
    // The base table, not active_runtimes, so a revoked Runtime keeps its name (docs/tech/web.md 1.9).
    const rows = await query<{
      session_id: string;
      runtime_id: string | null;
      runtime_name: string | null;
      runtime_revoked: boolean;
      runtime_created_at: Date | null;
      uploaded_at: Date;
      output: GradeOutput;
    }>(
      'SELECT g.session_id, g.runtime_id, r.name AS runtime_name, ' +
        'r.revoked_at IS NOT NULL AS runtime_revoked, r.created_at AS runtime_created_at, ' +
        'g.uploaded_at, g.output FROM grade_outputs g ' +
        'LEFT JOIN runtimes r ON r.id = g.runtime_id AND r.user_id = g.user_id ' +
        'WHERE g.user_id = $1 ORDER BY g.uploaded_at DESC, g.session_id DESC',
      [user.id],
    );
    const uploads: Upload[] = rows.map((row) => ({
      sessionId: row.session_id,
      runtimeId: row.runtime_id,
      runtimeName: row.runtime_name,
      runtimeRevoked: row.runtime_revoked,
      runtimeCreatedAt: row.runtime_created_at?.toISOString() ?? null,
      uploadedAt: row.uploaded_at.toISOString(),
      output: row.output,
    }));
    return NextResponse.json({ uploads });
  } catch (cause) {
    return internalError('uploads', cause);
  }
}

/** GET /api/report */
export async function report(request: NextRequest): Promise<NextResponse> {
  try {
    const user = await requireUser(request);
    if (user instanceof NextResponse) return user;
    // Upload order: the exact reverse of the Upload history.
    const rows = await query<{ output: GradeOutput }>(
      'SELECT output FROM grade_outputs WHERE user_id = $1 ORDER BY uploaded_at, session_id',
      [user.id],
    );
    return NextResponse.json({ report: buildReport(rows.map((row) => row.output)) });
  } catch (cause) {
    return internalError('uploads', cause);
  }
}
