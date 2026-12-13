// Mock of the Runtime and grading request API for local development only (docs/tech/web.md 1.10).
import { randomBytes, randomUUID } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import type { ErrorBody, GradingRequest, Runtime, User } from '../api.ts';
import { checkGradingOptions } from '../grading-options.ts';
import { checkRuntimeName, RUNTIME_NAME_RULE } from '../runtime-name.ts';
import { badRequest, notFound, readObject, requireUser } from './auth.ts';

interface MockRuntime extends Runtime {
  userId: string;
}

interface MockGradingRequest extends GradingRequest {
  userId: string;
}

interface MockRuntimesState {
  runtimes: MockRuntime[];
  requests: MockGradingRequest[];
  seeded: Set<string>; // user ids whose seed was added
}

// On globalThis so every route bundle and dev reload shares one state for the server's lifetime.
// Created lazily, so tests can start again by deleting the property.
const store = globalThis as typeof globalThis & { skillScopeMockRuntimes?: MockRuntimesState };

function state(): MockRuntimesState {
  return (store.skillScopeMockRuntimes ??= { runtimes: [], requests: [], seeded: new Set() });
}

const NO_SEED = 'empty@example.com';
const MAX_REQUESTS = 20;

function conflict(code: string, message: string): NextResponse {
  const body: ErrorBody = { error: { code, message } };
  return NextResponse.json(body, { status: 409 });
}

// Once per user, except empty@example.com: an online and an offline Runtime, and one request in
// each status. Both open requests sit on the offline Runtime, so the online one can start a run.
function seed(user: User): void {
  const { runtimes, requests, seeded } = state();
  if (seeded.has(user.id) || user.email === NO_SEED) return;
  seeded.add(user.id);
  const userId = user.id;
  const work = randomUUID();
  const home = randomUUID();
  runtimes.push(
    {
      id: work,
      name: 'work-laptop',
      online: true,
      createdAt: '2026-12-05T09:00:00.000Z',
      lastUploadAt: '2026-12-10T14:20:00.000Z',
      userId,
    },
    {
      id: home,
      name: 'home-desktop',
      online: false,
      createdAt: '2026-12-02T18:30:00.000Z',
      lastUploadAt: null,
      userId,
    },
  );
  requests.push(
    {
      id: randomUUID(),
      runtimeId: home,
      status: 'waiting',
      options: { model: 'sonnet', days: 7, skipChangedWithinMinutes: 30, limit: 20 },
      createdAt: '2026-12-11T10:00:00.000Z',
      finishedAt: null,
      userId,
    },
    {
      id: randomUUID(),
      runtimeId: home,
      status: 'running',
      options: { model: 'opus', days: 3, skipChangedWithinMinutes: 0, limit: 5 },
      createdAt: '2026-12-11T09:55:00.000Z',
      finishedAt: null,
      userId,
    },
    {
      id: randomUUID(),
      runtimeId: work,
      status: 'done',
      options: { model: 'sonnet', days: 7, skipChangedWithinMinutes: 30, limit: 20 },
      createdAt: '2026-12-10T14:00:00.000Z',
      finishedAt: '2026-12-10T14:20:00.000Z',
      counts: { graded: 12, skipped: 3, failed: 1, uploaded: 15, estimatedCostUsd: 1.84 },
      userId,
    },
    {
      id: randomUUID(),
      runtimeId: work,
      status: 'failed',
      options: { model: 'haiku', days: 7, skipChangedWithinMinutes: 30, limit: 5 },
      createdAt: '2026-12-09T08:00:00.000Z',
      finishedAt: '2026-12-09T08:00:05.000Z',
      error: 'Another grading run is using this database',
      userId,
    },
  );
}

// The logged-in user with their seed added, or the 404 (production) or 401 to answer.
function signedIn(request: NextRequest): User | NextResponse {
  const user = requireUser(request);
  if (user instanceof NextResponse) return user;
  seed(user);
  return user;
}

function newestFirst(a: { createdAt: string; id: string }, b: { createdAt: string; id: string }) {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

function toRuntime({ id, name, online, createdAt, lastUploadAt }: MockRuntime): Runtime {
  return { id, name, online, createdAt, lastUploadAt };
}

// counts and error are undefined unless done or failed, so the JSON leaves them out.
function toRequest(request: MockGradingRequest): GradingRequest {
  const { id, runtimeId, status, options, createdAt, finishedAt, counts, error } = request;
  return { id, runtimeId, status, options, createdAt, finishedAt, counts, error };
}

function findRuntime(user: User, id: string): MockRuntime | undefined {
  return state().runtimes.find((r) => r.id === id && r.userId === user.id);
}

function isOpen(request: GradingRequest): boolean {
  return request.status === 'waiting' || request.status === 'running';
}

export function listRuntimes(request: NextRequest): NextResponse {
  const user = signedIn(request);
  if (user instanceof NextResponse) return user;
  const runtimes = state()
    .runtimes.filter((r) => r.userId === user.id)
    .sort(newestFirst)
    .map(toRuntime);
  return NextResponse.json({ runtimes });
}

export async function createRuntime(request: NextRequest): Promise<NextResponse> {
  const user = signedIn(request);
  if (user instanceof NextResponse) return user;
  const body = await readObject(request);
  if (body instanceof NextResponse) return body;
  const name = checkRuntimeName(body.name);
  if (name === null) return badRequest(RUNTIME_NAME_RULE);
  // No daemon connects in the mock, so a created Runtime is offline. The token is not kept.
  const runtime: MockRuntime = {
    id: randomUUID(),
    name,
    online: false,
    createdAt: new Date().toISOString(),
    lastUploadAt: null,
    userId: user.id,
  };
  state().runtimes.push(runtime);
  const token = `ssr_${randomBytes(32).toString('base64url')}`;
  return NextResponse.json({ runtime: toRuntime(runtime), token }, { status: 201 });
}

// No await, so the steps cannot interleave with a start.
export function revokeRuntime(request: NextRequest, id: string): NextResponse {
  const user = signedIn(request);
  if (user instanceof NextResponse) return user;
  const runtime = findRuntime(user, id);
  if (runtime === undefined) return notFound();
  const current = state();
  current.runtimes = current.runtimes.filter((r) => r !== runtime);
  const now = new Date().toISOString();
  current.requests = current.requests.map((r) => {
    if (r.runtimeId !== id) return r;
    if (!isOpen(r)) return { ...r, runtimeId: null };
    return { ...r, runtimeId: null, status: 'failed', finishedAt: now, error: 'Runtime revoked' };
  });
  return new NextResponse(null, { status: 204 });
}

export async function startGrading(request: NextRequest, id: string): Promise<NextResponse> {
  const user = signedIn(request);
  if (user instanceof NextResponse) return user;
  const body = await readObject(request);
  // No await from here on: two starts at once cannot both pass, and a revoke cannot slip in.
  const runtime = findRuntime(user, id);
  if (runtime === undefined) return notFound();
  if (body instanceof NextResponse) return body;
  const options = checkGradingOptions(body);
  if (typeof options === 'string') return badRequest(options);
  if (!runtime.online) return conflict('runtime_offline', 'The Runtime is offline');
  if (state().requests.some((r) => r.runtimeId === id && isOpen(r))) {
    return conflict('run_in_progress', 'The Runtime already has a grading run waiting or running');
  }
  const started: MockGradingRequest = {
    id: randomUUID(),
    runtimeId: id,
    status: 'waiting',
    options,
    createdAt: new Date().toISOString(),
    finishedAt: null,
    userId: user.id,
  };
  state().requests.push(started);
  return NextResponse.json({ request: toRequest(started) }, { status: 202 });
}

export function listGradingRequests(request: NextRequest): NextResponse {
  const user = signedIn(request);
  if (user instanceof NextResponse) return user;
  const requests = state()
    .requests.filter((r) => r.userId === user.id)
    .sort(newestFirst)
    .slice(0, MAX_REQUESTS)
    .map(toRequest);
  return NextResponse.json({ requests });
}
