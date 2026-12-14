// Mock of the browser authorization API for local development only (docs/tech/web.md 1.10).
import { randomBytes, randomInt } from 'node:crypto';
import type { NextRequest } from 'next/server.js';
import { NextResponse } from 'next/server.js';
import type {
  Authorization,
  AuthorizationStatus,
  NewAuthorization,
  TokenPoll,
  User,
} from '../api.ts';
import { checkRuntimeName, RUNTIME_NAME_RULE } from '../runtime-name.ts';
import { USER_CODE_ALPHABET, normaliseUserCode } from '../user-code.ts';
import {
  badRequest,
  inProduction,
  notFound,
  readObject,
  requireUser as mockRequireUser,
} from './auth.ts';

// The user who authorized or denied a request; a pending request has none.
interface Owner {
  userId: string;
  email: string;
}

type MockAuthorization = {
  deviceCode: string;
  userCode: string; // XXXX-XXXX
  name: string; // trimmed
  expiresAt: number; // ms since the epoch
} & (
  | { status: 'pending'; owner?: undefined }
  | { status: 'authorized' | 'denied' | 'used'; owner: Owner }
);

interface MockAuthorizationsState {
  requests: Map<string, MockAuthorization>; // device code → request
}

// On globalThis so every route bundle and dev reload shares one state for the server's lifetime.
const store = globalThis as typeof globalThis & {
  skillScopeMockAuthorizations?: MockAuthorizationsState;
};
const state: MockAuthorizationsState = (store.skillScopeMockAuthorizations ??= {
  requests: new Map(),
});

const EXPIRES_IN = 600; // seconds
const INTERVAL = 5; // seconds

function randomCode(): string {
  return randomBytes(32).toString('base64url');
}

function find(userCode: string): MockAuthorization | undefined {
  return [...state.requests.values()].find((r) => r.userCode === userCode);
}

// A user code names one request: drawn again while any stored request, expired or used, has it.
function newUserCode(): string {
  for (;;) {
    let letters = '';
    for (let i = 0; i < 8; i++) {
      letters += USER_CODE_ALPHABET.charAt(randomInt(USER_CODE_ALPHABET.length));
    }
    const code = `${letters.slice(0, 4)}-${letters.slice(4)}`;
    if (find(code) === undefined) return code;
  }
}

// used and denied are final; otherwise an expired request answers expired.
function statusOf(request: MockAuthorization): AuthorizationStatus {
  if (request.status === 'used' || request.status === 'denied') return request.status;
  return Date.now() >= request.expiresAt ? 'expired' : request.status;
}

function toAuthorization(request: MockAuthorization): NextResponse {
  const authorization: Authorization = {
    userCode: request.userCode,
    name: request.name,
    status: statusOf(request),
    expiresAt: new Date(request.expiresAt).toISOString(),
  };
  return NextResponse.json({ authorization });
}

export async function createAuthorization(request: NextRequest): Promise<NextResponse> {
  if (inProduction()) return notFound();
  const body = await readObject(request);
  if (body instanceof NextResponse) return body;
  const name = checkRuntimeName(body.name);
  if (name === null) return badRequest(RUNTIME_NAME_RULE);
  const created: MockAuthorization = {
    deviceCode: randomCode(),
    userCode: newUserCode(),
    name,
    status: 'pending',
    expiresAt: Date.now() + EXPIRES_IN * 1000,
  };
  state.requests.set(created.deviceCode, created);
  const verificationUri = `${request.nextUrl.origin}/authorize`;
  const answer: NewAuthorization = {
    deviceCode: created.deviceCode,
    userCode: created.userCode,
    verificationUri,
    verificationUriComplete: `${verificationUri}?code=${created.userCode}`,
    expiresIn: EXPIRES_IN,
    interval: INTERVAL,
  };
  return NextResponse.json(answer, { status: 201 });
}

export async function pollToken(request: NextRequest): Promise<NextResponse> {
  if (inProduction()) return notFound();
  const body = await readObject(request);
  if (body instanceof NextResponse) return body;
  if (typeof body.deviceCode !== 'string') return badRequest('The deviceCode must be a string');
  // No await from here on, so two polls at once cannot both get the token.
  const found = state.requests.get(body.deviceCode);
  if (found === undefined) return notFound();
  const status = statusOf(found);
  if (status === 'authorized') {
    // statusOf answers authorized only for a stored authorized request, which always has an owner.
    const owner = found.owner as Owner;
    state.requests.set(found.deviceCode, { ...found, status: 'used', owner });
    const answer: TokenPoll = { status, token: `ssr_${randomCode()}`, email: owner.email };
    // The token is answered once: no cache may keep it.
    return NextResponse.json(answer, { headers: { 'Cache-Control': 'no-store' } });
  }
  return NextResponse.json({ status } satisfies TokenPoll);
}

/** How the page routes find the logged-in User: the mock's login, or the server's. */
export type RequireUser = (
  request: NextRequest,
) => User | NextResponse | Promise<User | NextResponse>;

// The logged-in user and the request they may see, or the error to answer (404, 401, 400).
// Production answers 404 first, also with the server's requireUser, which has no such guard.
// Nothing after the await is async, so two decisions at once cannot both change a request.
async function lookUp(
  request: NextRequest,
  userCode: string,
  requireUser: RequireUser,
): Promise<{ user: User; found: MockAuthorization } | NextResponse> {
  if (inProduction()) return notFound();
  const user = await requireUser(request);
  if (user instanceof NextResponse) return user;
  const code = normaliseUserCode(userCode);
  if (code === null) return badRequest('The code is not valid');
  const found = find(code);
  // A request bound to another user answers 404, as if it did not exist.
  if (found === undefined || (found.owner !== undefined && found.owner.userId !== user.id)) {
    return notFound();
  }
  return { user, found };
}

export async function readAuthorization(
  request: NextRequest,
  userCode: string,
  requireUser: RequireUser = mockRequireUser,
): Promise<NextResponse> {
  const looked = await lookUp(request, userCode, requireUser);
  if (looked instanceof NextResponse) return looked;
  return toAuthorization(looked.found);
}

// Only a pending, unexpired request changes; any other answers its current state.
async function decide(
  request: NextRequest,
  userCode: string,
  status: 'authorized' | 'denied',
  requireUser: RequireUser,
): Promise<NextResponse> {
  const looked = await lookUp(request, userCode, requireUser);
  if (looked instanceof NextResponse) return looked;
  const { user, found } = looked;
  if (statusOf(found) !== 'pending') return toAuthorization(found);
  const decided: MockAuthorization = {
    ...found,
    status,
    owner: { userId: user.id, email: user.email },
  };
  state.requests.set(decided.deviceCode, decided);
  return toAuthorization(decided);
}

export function authorize(
  request: NextRequest,
  userCode: string,
  requireUser: RequireUser = mockRequireUser,
): Promise<NextResponse> {
  return decide(request, userCode, 'authorized', requireUser);
}

export function deny(
  request: NextRequest,
  userCode: string,
  requireUser: RequireUser = mockRequireUser,
): Promise<NextResponse> {
  return decide(request, userCode, 'denied', requireUser);
}
