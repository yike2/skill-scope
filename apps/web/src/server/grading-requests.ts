// Grading requests over Postgres (docs/tech/web.md 1.4).
import type { NextRequest } from 'next/server.js';
import type { NextResponse } from 'next/server.js';
import type { DaemonMessage, GradingOptions } from '../api.ts';

type DoneCounts = Extract<DaemonMessage, { type: 'done' }>['counts'];

/** The checked options with defaults, or the 400 message naming the first field that fails. */
export function readGradingOptions(
  body: Record<string, unknown>,
): Required<GradingOptions> | string {
  void body;
  throw new Error('not implemented');
}

/** POST /api/runtimes/:id/grading-requests */
export async function startGradingRequest(
  request: NextRequest,
  runtimeId: string,
): Promise<NextResponse> {
  void request;
  void runtimeId;
  throw new Error('not implemented');
}

/** GET /api/grading-requests */
export async function listGradingRequests(request: NextRequest): Promise<NextResponse> {
  void request;
  throw new Error('not implemented');
}

/** waiting → running; true when it changed. */
export async function markStarted(runtimeId: string, requestId: string): Promise<boolean> {
  void runtimeId;
  void requestId;
  throw new Error('not implemented');
}

/** running → done with the counts plus `uploaded`; true when it changed. */
export async function markDone(
  runtimeId: string,
  requestId: string,
  counts: DoneCounts,
): Promise<boolean> {
  void runtimeId;
  void requestId;
  void counts;
  throw new Error('not implemented');
}

/** waiting or running → failed with `error`; true when it changed. */
export async function markFailed(
  runtimeId: string,
  requestId: string,
  error: string,
): Promise<boolean> {
  void runtimeId;
  void requestId;
  void error;
  throw new Error('not implemented');
}

/** Every listed request of the Runtime still waiting or running → failed with `error`. */
export async function failRequests(
  runtimeId: string,
  requestIds: string[],
  error: string,
): Promise<void> {
  void runtimeId;
  void requestIds;
  void error;
  throw new Error('not implemented');
}

/** Every waiting or running request → failed with `Server restarted`; answers how many. */
export async function failOpenRequestsAtStartup(): Promise<number> {
  throw new Error('not implemented');
}
