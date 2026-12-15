// Grading requests over Postgres (docs/tech/web.md 1.4).
import { randomUUID } from 'node:crypto';
import type { NextRequest } from 'next/server.js';
import { NextResponse } from 'next/server.js';
import type {
  CheckedGradingOptions,
  DaemonMessage,
  GradingRequest,
  ServerMessage,
} from '../api.ts';
import { checkGradingOptions } from '../grading-options.ts';
import { requireUser } from './auth.ts';
import { isUniqueViolation, query } from './db.ts';
import { badRequest, error, internalError, readJsonObject, UUID_RE } from './http.ts';
import { noSuchRuntime, openSocket, runtimeSockets } from './runtimes.ts';

type DoneCounts = Extract<DaemonMessage, { type: 'done' }>['counts'];

interface RequestRow {
  id: string;
  runtime_id: string | null;
  status: GradingRequest['status'];
  options: CheckedGradingOptions;
  counts: GradingRequest['counts'] | null;
  error: string | null;
  created_at: Date;
  finished_at: Date | null;
}

const MAX_REQUESTS = 20;
const COLUMNS = 'id, runtime_id, status, options, counts, error, created_at, finished_at';

function toGradingRequest(row: RequestRow): GradingRequest {
  const request: GradingRequest = {
    id: row.id,
    runtimeId: row.runtime_id,
    status: row.status,
    options: row.options,
    createdAt: row.created_at.toISOString(),
    finishedAt: row.finished_at?.toISOString() ?? null,
  };
  if (row.status === 'done' && row.counts) request.counts = row.counts;
  if (row.status === 'failed' && row.error !== null) request.error = row.error;
  // The last progress kept on the Runtime's open connection, only while running (1.4).
  if (row.status === 'running' && row.runtime_id !== null) {
    const progress = runtimeSockets().get(row.runtime_id)?.progress.get(row.id);
    if (progress !== undefined) request.progress = { done: progress.done, total: progress.total };
  }
  return request;
}

/** POST /api/runtimes/:id/grading-requests */
export async function startGradingRequest(
  request: NextRequest,
  runtimeId: string,
): Promise<NextResponse> {
  try {
    const user = await requireUser(request);
    if (user instanceof NextResponse) return user;
    // Postgres would refuse it as a uuid: no such Runtime, with no query.
    if (!UUID_RE.test(runtimeId)) return noSuchRuntime();
    const body = await readJsonObject(request);
    if (body instanceof NextResponse) return body;
    const options = checkGradingOptions(body);
    if (typeof options === 'string') return badRequest(options);

    const runtimes = await query('SELECT id FROM active_runtimes WHERE id = $1 AND user_id = $2', [
      runtimeId,
      user.id,
    ]);
    if (runtimes.length === 0) {
      // It may be another user's id (docs/dev/security.md A09).
      console.warn('grading-requests: start on an unknown Runtime', { userId: user.id });
      return noSuchRuntime();
    }
    const entry = openSocket(runtimeId);
    if (entry === undefined) return error(409, 'runtime_offline', 'The Runtime is not connected');

    let row: RequestRow | undefined;
    try {
      // Inserted only while the Runtime is active; the lock makes a revoke wait for the commit.
      [row] = await query<RequestRow>(
        'INSERT INTO grading_requests (id, user_id, runtime_id, status, options, created_at) ' +
          "SELECT $1, $2, $3, 'waiting', $4::jsonb, now() WHERE EXISTS (" +
          'SELECT 1 FROM active_runtimes WHERE id = $3 AND user_id = $2 FOR SHARE' +
          `) RETURNING ${COLUMNS}`,
        [randomUUID(), user.id, runtimeId, JSON.stringify(options)],
      );
    } catch (cause) {
      if (isUniqueViolation(cause)) {
        return error(
          409,
          'run_in_progress',
          'The Runtime already has a grading request waiting or running',
        );
      }
      throw cause;
    }
    // Revoked since the lookup above.
    if (row === undefined) return noSuchRuntime();

    // Only these three keys, options built from the checked fields (docs/dev/security.md A06).
    const message: ServerMessage = { type: 'grade', requestId: row.id, options };
    entry.sent.add(row.id);
    // ws calls back with an error when the socket is no longer open.
    const sendError = await new Promise<Error | undefined>((resolve) => {
      entry.socket.send(JSON.stringify(message), (cause) => resolve(cause ?? undefined));
    });
    if (sendError) {
      // Never left waiting. The id stays in the sent list, so if this fails the close still does.
      await failRequests([row.id], 'Runtime disconnected');
      [row] = await query<RequestRow>(`SELECT ${COLUMNS} FROM grading_requests WHERE id = $1`, [
        row.id,
      ]);
      if (row === undefined) throw new Error('SELECT answered no row');
    } else {
      console.info('grading-requests: started', {
        userId: user.id,
        runtimeId,
        requestId: row.id,
      });
    }
    return NextResponse.json({ request: toGradingRequest(row) }, { status: 202 });
  } catch (cause) {
    return internalError('grading-requests', cause);
  }
}

/** GET /api/grading-requests */
export async function listGradingRequests(request: NextRequest): Promise<NextResponse> {
  try {
    const user = await requireUser(request);
    if (user instanceof NextResponse) return user;
    // A request on a revoked Runtime answers runtimeId null; the stored runtime_id keeps its id.
    const rows = await query<RequestRow>(
      'SELECT g.id, a.id AS runtime_id, g.status, g.options, g.counts, g.error, g.created_at, ' +
        'g.finished_at FROM grading_requests g LEFT JOIN active_runtimes a ON a.id = g.runtime_id ' +
        'WHERE g.user_id = $1 ORDER BY g.created_at DESC, g.id DESC LIMIT $2',
      [user.id, MAX_REQUESTS],
    );
    return NextResponse.json({ requests: rows.map(toGradingRequest) });
  } catch (cause) {
    return internalError('grading-requests', cause);
  }
}

/** waiting → running; true when it changed. */
export async function markStarted(runtimeId: string, requestId: string): Promise<boolean> {
  const rows = await query(
    "UPDATE grading_requests SET status = 'running' " +
      "WHERE id = $1 AND runtime_id = $2 AND status = 'waiting' RETURNING id",
    [requestId, runtimeId],
  );
  return rows.length > 0;
}

/** running → done with the counts plus `uploaded`; true when it changed. */
export async function markDone(
  runtimeId: string,
  requestId: string,
  counts: DoneCounts,
): Promise<boolean> {
  // uploaded: this Runtime's outputs uploaded between the request's creation and now.
  const rows = await query(
    "UPDATE grading_requests SET status = 'done', finished_at = now(), counts = jsonb_build_object(" +
      "'graded', $3::bigint, 'skipped', $4::bigint, 'failed', $5::bigint, 'uploaded', " +
      '(SELECT count(*) FROM grade_outputs WHERE runtime_id = $2 ' +
      'AND uploaded_at >= grading_requests.created_at AND uploaded_at <= now())) ' +
      // The cost only when sent: jsonb_strip_nulls gives {} for a NULL $6 (1.4).
      "|| jsonb_strip_nulls(jsonb_build_object('estimatedCostUsd', $6::numeric)) " +
      "WHERE id = $1 AND runtime_id = $2 AND status = 'running' RETURNING id",
    [
      requestId,
      runtimeId,
      counts.graded,
      counts.skipped,
      counts.failed,
      counts.estimatedCostUsd ?? null,
    ],
  );
  return rows.length > 0;
}

/** waiting or running → failed with `error`; true when it changed. */
export async function markFailed(
  runtimeId: string,
  requestId: string,
  error: string,
): Promise<boolean> {
  const rows = await query(
    "UPDATE grading_requests SET status = 'failed', error = $3, finished_at = now() " +
      "WHERE id = $1 AND runtime_id = $2 AND status IN ('waiting', 'running') RETURNING id",
    [requestId, runtimeId, error],
  );
  return rows.length > 0;
}

/**
 * Every listed request still waiting or running → failed with `error`. The ids come only from this
 * connection's sent list, so `runtime_id` is not checked.
 */
export async function failRequests(requestIds: string[], error: string): Promise<void> {
  if (requestIds.length === 0) return;
  await query(
    "UPDATE grading_requests SET status = 'failed', error = $2, finished_at = now() " +
      "WHERE id = ANY($1::uuid[]) AND status IN ('waiting', 'running')",
    [requestIds, error],
  );
}

/** Every waiting or running request → failed with `Server restarted`; answers how many. */
export async function failOpenRequestsAtStartup(): Promise<number> {
  const rows = await query(
    "UPDATE grading_requests SET status = 'failed', error = 'Server restarted', " +
      "finished_at = now() WHERE status IN ('waiting', 'running') RETURNING id",
  );
  console.info('grading-requests: failed at start-up', { count: rows.length });
  return rows.length;
}
