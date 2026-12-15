// Deleting a user's stored Grader outputs, or one object in them (docs/tech/web.md 1.6).
import type { NextRequest } from 'next/server.js';
import { NextResponse } from 'next/server.js';
import type { DeleteOutputs } from '../api.ts';
import { requireUser } from './auth.ts';
import { query } from './db.ts';
import { badRequest, error, internalError, readJsonObject } from './http.ts';
import { MAX_SESSION_ID_LENGTH } from './uploads.ts';

const SESSION_IDS_RULE = `sessionIds must be a non-empty array of Session ids of 1 to ${MAX_SESSION_ID_LENGTH} characters with no NUL`;
const TARGET_RULE =
  'target must be { kind: "skill" | "subagent", name } or { kind: "rule_file", path }, with a string name or path';

function onlyKeys(fields: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(fields).every((key) => allowed.includes(key));
}

function isSessionId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= MAX_SESSION_ID_LENGTH &&
    !value.includes('\u0000')
  );
}

function readTarget(value: unknown): DeleteOutputs['target'] | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const fields = value as Record<string, unknown>;
  if (fields.kind === 'skill' || fields.kind === 'subagent') {
    if (!onlyKeys(fields, ['kind', 'name']) || typeof fields.name !== 'string') return undefined;
    return { kind: fields.kind, name: fields.name };
  }
  if (fields.kind === 'rule_file') {
    if (!onlyKeys(fields, ['kind', 'path']) || typeof fields.path !== 'string') return undefined;
    return { kind: 'rule_file', path: fields.path };
  }
  return undefined;
}

/** The checked body of DELETE /api/outputs, or the 400 message naming the field. */
export function readDeleteOutputs(body: Record<string, unknown>): DeleteOutputs | string {
  if (!onlyKeys(body, ['sessionIds', 'target'])) return 'body has a field that is not allowed';
  const { sessionIds, target } = body;
  if (!Array.isArray(sessionIds) || sessionIds.length === 0 || !sessionIds.every(isSessionId)) {
    return SESSION_IDS_RULE;
  }
  if (target === undefined) return { sessionIds };
  const checked = readTarget(target);
  return checked === undefined ? TARGET_RULE : { sessionIds, target: checked };
}

export function noSuchResults(): NextResponse {
  return error(404, 'not_found', 'No such results');
}

/** DELETE /api/outputs */
export async function deleteOutputs(request: NextRequest): Promise<NextResponse> {
  try {
    // The login first, so no unauthenticated body is read.
    const user = await requireUser(request);
    if (user instanceof NextResponse) return user;
    const body = await readJsonObject(request);
    if (body instanceof NextResponse) return body;
    const checked = readDeleteOutputs(body);
    if (typeof checked === 'string') return badRequest(checked);
    const ids = [...new Set(checked.sessionIds)];
    const { target } = checked;
    // One statement each: the user's rows are locked, and nothing changes unless every id is one.
    const mine =
      'WITH mine AS (SELECT session_id FROM grade_outputs ' +
      'WHERE user_id = $1 AND session_id = ANY($2) FOR UPDATE)';
    const [row] =
      target === undefined
        ? await query<{ found: string }>(
            mine +
              ', gone AS (DELETE FROM grade_outputs WHERE user_id = $1 ' +
              'AND session_id IN (SELECT session_id FROM mine) ' +
              'AND (SELECT count(*) FROM mine) = $3 RETURNING 1) ' +
              'SELECT (SELECT count(*) FROM mine) AS found',
            [user.id, ids, ids.length],
          )
        : await query<{ found: string }>(
            mine +
              ', changed AS (UPDATE grade_outputs g SET output = jsonb_set(g.output, ' +
              "'{results}', (SELECT coalesce(jsonb_agg(e.r ORDER BY e.i), '[]'::jsonb) " +
              "FROM jsonb_array_elements(g.output->'results') WITH ORDINALITY AS e(r, i) " +
              "WHERE NOT (e.r->'target'->>'kind' = $4 AND e.r->'target'->>$5 = $6))) " +
              'WHERE g.user_id = $1 AND g.session_id IN (SELECT session_id FROM mine) ' +
              "AND g.output->>'status' = 'graded' AND (SELECT count(*) FROM mine) = $3 " +
              'RETURNING 1) SELECT (SELECT count(*) FROM mine) AS found',
            [
              user.id,
              ids,
              ids.length,
              target.kind,
              // The JSON key comes from the checked kind, never from the body.
              target.kind === 'rule_file' ? 'path' : 'name',
              target.kind === 'rule_file' ? target.path : target.name,
            ],
          );
    if (Number(row?.found ?? 0) < ids.length) {
      console.warn('outputs: delete of unknown results', { userId: user.id });
      return noSuchResults();
    }
    console.info('outputs: deleted', {
      userId: user.id,
      outputs: ids.length,
      level: target?.kind ?? 'outputs',
    });
    return new NextResponse(null, { status: 204 });
  } catch (cause) {
    return internalError('outputs', cause);
  }
}
