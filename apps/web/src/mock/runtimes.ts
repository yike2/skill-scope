// Mock of the Runtime and grading request API for local development only (docs/tech/web.md 1.10).
import { randomBytes, randomUUID } from 'node:crypto';
import type { NextRequest } from 'next/server.js';
import { NextResponse } from 'next/server.js';
import type { ErrorBody, GradingRequest, Runtime, User } from '../api.ts';
import { checkGradingOptions } from '../grading-options.ts';
import { checkRuntimeName, RUNTIME_NAME_RULE } from '../runtime-name.ts';
import { readJsonObject, UUID_RE } from '../server/http.ts';
import { noSuchRuntime } from '../server/runtimes.ts';
import { badRequest, requireUser } from './auth.ts';
import { MOCK_GRADING_REQUESTS, MOCK_RUNTIMES, NO_SEED_EMAIL } from './seed-data.ts';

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

const MAX_REQUESTS = 20;

function conflict(code: string, message: string): NextResponse {
  const body: ErrorBody = { error: { code, message } };
  return NextResponse.json(body, { status: 409 });
}

// Once per user, except empty@example.com: the Runtimes and grading requests of seed-data.ts.
function seed(user: User): void {
  const { runtimes, requests, seeded } = state();
  if (seeded.has(user.id) || user.email === NO_SEED_EMAIL) return;
  seeded.add(user.id);
  const userId = user.id;
  const idOf = new Map<string, string>();
  for (const runtime of MOCK_RUNTIMES) {
    const id = randomUUID();
    idOf.set(runtime.name, id);
    runtimes.push({ ...runtime, id, userId });
  }
  for (const { runtimeName, ...request } of MOCK_GRADING_REQUESTS) {
    requests.push({
      ...request,
      id: randomUUID(),
      runtimeId: idOf.get(runtimeName) ?? null,
      userId,
    });
  }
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

// counts, error and progress are undefined unless done, failed or running, so the JSON leaves them out.
function toRequest(request: MockGradingRequest): GradingRequest {
  const { id, runtimeId, status, options, createdAt, finishedAt, counts, error, progress } =
    request;
  return { id, runtimeId, status, options, createdAt, finishedAt, counts, error, progress };
}

// Mock ids are lower-case randomUUID()s; an id in another case names the same Runtime, as on the
// server, where Postgres compares uuid values.
function findRuntime(user: User, id: string): MockRuntime | undefined {
  if (!UUID_RE.test(id)) return undefined;
  const lower = id.toLowerCase();
  return state().runtimes.find((r) => r.id === lower && r.userId === user.id);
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
  const body = await readJsonObject(request);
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
  if (runtime === undefined) return noSuchRuntime();
  const current = state();
  current.runtimes = current.runtimes.filter((r) => r !== runtime);
  const now = new Date().toISOString();
  current.requests = current.requests.map((r) => {
    if (r.runtimeId !== runtime.id) return r;
    if (!isOpen(r)) return { ...r, runtimeId: null };
    // Built field by field, so a failed request never carries progress.
    const { id, userId, options, createdAt } = r;
    return {
      id,
      userId,
      runtimeId: null,
      status: 'failed',
      options,
      createdAt,
      finishedAt: now,
      error: 'Runtime revoked',
    };
  });
  return new NextResponse(null, { status: 204 });
}

export async function startGrading(request: NextRequest, id: string): Promise<NextResponse> {
  const user = signedIn(request);
  if (user instanceof NextResponse) return user;
  // Not a uuid: no such Runtime, before the body is read, as on the server.
  if (!UUID_RE.test(id)) return noSuchRuntime();
  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  // No await from here on: two starts at once cannot both pass, and a revoke cannot slip in.
  const options = checkGradingOptions(body);
  if (typeof options === 'string') return badRequest(options);
  const runtime = findRuntime(user, id);
  if (runtime === undefined) return noSuchRuntime();
  if (!runtime.online) return conflict('runtime_offline', 'The Runtime is not connected');
  if (state().requests.some((r) => r.runtimeId === runtime.id && isOpen(r))) {
    return conflict(
      'run_in_progress',
      'The Runtime already has a grading request waiting or running',
    );
  }
  const started: MockGradingRequest = {
    id: randomUUID(),
    runtimeId: runtime.id,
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
