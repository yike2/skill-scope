import { randomUUID } from 'node:crypto';
import type { GradeOutput, GradedSession } from '@skill-scope/grader';
import { NextRequest } from 'next/server';
import type { NextResponse } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ErrorBody, GradingRequest, Runtime, Upload } from '../api.ts';
import { LOGIN_COOKIE } from '../login-check.ts';
import { login, logout, register } from './auth.ts';
import { MOCK_GRADE_OUTPUTS, MOCK_GRADE_OUTPUTS_WITHOUT_TEXT } from './grade-outputs.ts';
import { listGradingRequests, listRuntimes, revokeRuntime, startGrading } from './runtimes.ts';
import { listUploads } from './uploads.ts';
import testAccounts from './test-accounts.json';

const AUTH = 'http://localhost/api/auth';
const UPLOADS_URL = 'http://localhost/api/uploads';
const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';
const S3 = '00000000-0000-4000-8000-000000000003';
const HTML = '<img src=x onerror=alert(1)><script>alert(1)</script>';
const WORK_UPLOAD = '2026-12-10T14:20:00.000Z';
const REVOKED_UPLOAD = '2026-12-03T11:15:00.000Z';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RUNTIMES_URL = 'http://localhost/api/runtimes';
const BASE = 'http://localhost/api';

function account(email: string): (typeof testAccounts)[number] {
  const found = testAccounts.find((a) => a.email === email);
  if (found === undefined) throw new Error(`test account ${email} missing`);
  return found;
}

function post(path: string, body: unknown): NextRequest {
  return new NextRequest(`${AUTH}/${path}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

function withCookie(url: string, method: string, value: string): NextRequest {
  return new NextRequest(url, { method, headers: { cookie: `${LOGIN_COOKIE}=${value}` } });
}

function loginCookieOf(response: NextResponse): string {
  const value = response.cookies.get(LOGIN_COOKIE)?.value;
  if (value === undefined || value === '') throw new Error('no login cookie in the answer');
  return value;
}

async function loginCookie(email: string): Promise<string> {
  const found = account(email);
  return loginCookieOf(
    await login(post('login', { email: found.email, password: found.password })),
  );
}

function getUploads(value?: string): NextResponse {
  if (value === undefined) return listUploads(new NextRequest(UPLOADS_URL));
  return listUploads(withCookie(UPLOADS_URL, 'GET', value));
}

async function uploadsOf(response: NextResponse): Promise<Upload[]> {
  expect(response.status).toBe(200);
  const body = (await response.json()) as { uploads: Upload[] };
  expect(Object.keys(body)).toEqual(['uploads']);
  return body.uploads;
}

async function fullUploads(): Promise<Upload[]> {
  return uploadsOf(getUploads(await loginCookie('full@example.com')));
}

async function expectError(response: NextResponse, status: number, code: string): Promise<void> {
  expect(response.status).toBe(status);
  const body = (await response.json()) as ErrorBody;
  expect(body).toEqual({ error: { code, message: expect.any(String) } });
  expect('uploads' in body).toBe(false);
}

function mockOutput(sessionId: string): GradeOutput {
  const found = MOCK_GRADE_OUTPUTS.find((o) => o.sessionId === sessionId);
  if (found === undefined) throw new Error(`no mock Grader output ${sessionId}`);
  return found;
}

function uploadOf(uploads: Upload[], sessionId: string): Upload {
  const found = uploads.filter((u) => u.sessionId === sessionId);
  expect(found, `one upload of ${sessionId}`).toHaveLength(1);
  const [upload] = found;
  if (upload === undefined) throw new Error(`no upload of ${sessionId}`);
  return upload;
}

describe('Upload history mock', () => {
  it('UPL-01: a full@example.com login gets the three uploads, newest first, each as stored', async () => {
    const uploads = await fullUploads();
    expect(uploads.map((u) => u.sessionId)).toEqual([S3, S2, S1]);
    for (const upload of uploads) {
      expect(Object.keys(upload).sort(), upload.sessionId).toEqual(
        [
          'output',
          'runtimeCreatedAt',
          'runtimeId',
          'runtimeName',
          'runtimeRevoked',
          'sessionId',
          'uploadedAt',
        ].sort(),
      );
      expect(upload.output).toEqual(mockOutput(upload.sessionId));
      expect(upload.sessionId).toBe(upload.output.sessionId);
    }
  });

  it('UPL-02: upload times and Runtime names, the tie broken by Session id descending', async () => {
    const uploads = await fullUploads();
    expect(
      uploads.map(({ sessionId, runtimeName, uploadedAt }) => ({
        sessionId,
        runtimeName,
        uploadedAt,
      })),
    ).toEqual([
      { sessionId: S3, runtimeName: 'work-laptop', uploadedAt: WORK_UPLOAD },
      { sessionId: S2, runtimeName: 'work-laptop', uploadedAt: WORK_UPLOAD },
      { sessionId: S1, runtimeName: 'old-laptop', uploadedAt: REVOKED_UPLOAD },
    ]);
  });

  it('UPL-03: every mock Grader output appears once and unchanged, HTML and failures included', async () => {
    const uploads = await fullUploads();
    expect(uploads).toHaveLength(MOCK_GRADE_OUTPUTS.length);
    for (const output of MOCK_GRADE_OUTPUTS) {
      expect(uploadOf(uploads, output.sessionId).output).toEqual(output);
    }
    expect(uploadOf(uploads, S3).output).toMatchObject({
      status: 'skipped',
      reason: 'session_too_long',
    });
    const s2 = uploadOf(uploads, S2).output;
    expect(s2.status).toBe('graded');
    const results = (s2 as GradedSession).results;
    const failures = results.filter((r) => r.failure !== undefined);
    expect(failures).toHaveLength(2);
    for (const result of failures) expect(result.failure).toBe('model call failed');
    const htmlSkill = results.find((r) => r.target.kind === 'skill' && r.reason === HTML);
    expect(htmlSkill, 'the Skill reason holding HTML, unchanged').toBeDefined();
  });

  it('UPL-04: the answer holds no user id and no email', async () => {
    const found = account('full@example.com');
    const loggedIn = await login(post('login', { email: found.email, password: found.password }));
    const { user } = (await loggedIn.json()) as { user: { id: string; email: string } };
    const response = getUploads(loginCookieOf(loggedIn));
    expect(response.status).toBe(200);
    const text = JSON.stringify(await response.json());
    expect(text).not.toContain(user.id);
    expect(text).not.toContain(user.email);
    expect(text).not.toContain('"userId"');
    expect(text).not.toContain('"email"');
  });

  it('UPL-05: an empty@example.com login gets no uploads, before and after full@example.com read its history', async () => {
    const empty = await loginCookie('empty@example.com');
    expect(await uploadsOf(getUploads(empty))).toEqual([]);
    expect(await fullUploads()).toHaveLength(3);
    expect(await uploadsOf(getUploads(empty))).toEqual([]);
  });

  it('UPL-06: a user registered in this process gets the same three uploads, with Runtime ids of its own', async () => {
    const registered = await register(
      post('register', { email: `upl06-${randomUUID()}@example.com`, password: 'valid-password' }),
    );
    expect(registered.status).toBe(201);
    const uploads = await uploadsOf(getUploads(loginCookieOf(registered)));
    const full = await fullUploads();
    const withoutId = (list: Upload[]) =>
      list.map((upload) => ({ ...upload, runtimeId: 'ignored' }));
    expect(withoutId(uploads)).toEqual(withoutId(full));
    for (const [i, upload] of uploads.entries()) {
      expect(upload.runtimeId, upload.sessionId).toMatch(UUID_RE);
      expect(upload.runtimeId, upload.sessionId).not.toBe(full[i]?.runtimeId);
    }
  });

  it('UPL-07: no cookie answers 401', async () => {
    await expectError(getUploads(), 401, 'unauthorized');
  });

  it('UPL-08: an empty cookie value answers 401', async () => {
    await expectError(getUploads(''), 401, 'unauthorized');
  });

  it('UPL-09: a cookie value no login has answers 401', async () => {
    await expectError(getUploads(randomUUID()), 401, 'unauthorized');
  });

  it('UPL-10: the cookie of a login that logged out answers 401', async () => {
    const value = await loginCookie('full@example.com');
    expect(logout(withCookie(`${AUTH}/logout`, 'POST', value)).status).toBe(204);
    await expectError(getUploads(value), 401, 'unauthorized');
  });

  it('UPL-12: the graded uploads carry made-up estimated costs and the skipped one none', async () => {
    const uploads = await fullUploads();
    const s1 = uploadOf(uploads, S1).output;
    const s2 = uploadOf(uploads, S2).output;
    const s3 = uploadOf(uploads, S3).output;
    expect(s1.status === 'graded' && s1.estimatedCostUsd).toBe(0.31);
    expect(s2.status === 'graded' && s2.estimatedCostUsd).toBe(0.47);
    expect(s3.status).toBe('skipped');
    expect('estimatedCostUsd' in s3).toBe(false);
  });

  it('UPL-13: a no-consent@example.com login gets the same three uploads with the outputs without text', async () => {
    const found = account('no-consent@example.com');
    const loggedIn = await login(post('login', { email: found.email, password: found.password }));
    const { user } = (await loggedIn.json()) as { user: { id: string; email: string } };
    const uploads = await uploadsOf(getUploads(loginCookieOf(loggedIn)));
    const meta = (list: Upload[]) =>
      list.map(({ sessionId, runtimeName, uploadedAt }) => ({
        sessionId,
        runtimeName,
        uploadedAt,
      }));
    expect(meta(uploads)).toEqual(meta(await fullUploads()));
    expect(meta(uploads)).toEqual([
      { sessionId: S3, runtimeName: 'work-laptop', uploadedAt: WORK_UPLOAD },
      { sessionId: S2, runtimeName: 'work-laptop', uploadedAt: WORK_UPLOAD },
      { sessionId: S1, runtimeName: 'old-laptop', uploadedAt: REVOKED_UPLOAD },
    ]);
    for (const upload of uploads) {
      const expected = MOCK_GRADE_OUTPUTS_WITHOUT_TEXT.find(
        (o) => o.sessionId === upload.sessionId,
      );
      expect(expected, `output without text of ${upload.sessionId}`).toBeDefined();
      expect(upload.output).toEqual(expected);
    }
    const s1 = uploadOf(uploads, S1).output;
    const s2 = uploadOf(uploads, S2).output;
    const s3 = uploadOf(uploads, S3).output;
    for (const [output, cost] of [
      [s1, 0.31],
      [s2, 0.47],
    ] as const) {
      expect(output.status).toBe('graded');
      if (output.status !== 'graded') continue;
      expect(output.estimatedCostUsd).toBe(cost);
      expect(output.results.length).toBeGreaterThan(0);
      for (const result of output.results) expect(result.reason).toBe('');
    }
    expect(s3).toEqual(mockOutput(S3));
    expect('estimatedCostUsd' in s3).toBe(false);
    const text = JSON.stringify(uploads);
    expect(text).not.toContain(user.id);
    expect(text).not.toContain(user.email);
    expect(text).not.toContain('"userId"');
    expect(text).not.toContain('"email"');
  });

  describe('production', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('UPL-11: with NODE_ENV=production a valid login answers 404', async () => {
      const value = await loginCookie('full@example.com');
      vi.stubEnv('NODE_ENV', 'production');
      await expectError(getUploads(value), 404, 'not_found');
    });
  });
});

// --- The Runtime of each upload (#126) ---

const mockStore = globalThis as typeof globalThis & { skillScopeMockRuntimes?: unknown };

async function runtimesOf(cookie: string): Promise<Runtime[]> {
  const response = listRuntimes(withCookie(RUNTIMES_URL, 'GET', cookie));
  expect(response.status).toBe(200);
  return ((await response.json()) as { runtimes: Runtime[] }).runtimes;
}

async function requestsOf(cookie: string): Promise<GradingRequest[]> {
  const response = listGradingRequests(withCookie(`${BASE}/grading-requests`, 'GET', cookie));
  expect(response.status).toBe(200);
  return ((await response.json()) as { requests: GradingRequest[] }).requests;
}

function idOf(runtimes: Runtime[], name: string): string {
  const found = runtimes.find((r) => r.name === name);
  if (found === undefined) throw new Error(`no Runtime named ${name}`);
  return found.id;
}

async function registered(tag: string): Promise<string> {
  const response = await register(
    post('register', { email: `${tag}-${randomUUID()}@example.com`, password: 'valid-password' }),
  );
  expect(response.status).toBe(201);
  return loginCookieOf(response);
}

describe('Upload history mock: Runtimes', () => {
  it('MOCK-B-01: full@example.com rows carry the ids /runtimes lists, and old-laptop revoked', async () => {
    const cookie = await loginCookie('full@example.com');
    // The uploads first, before /runtimes was ever read.
    const uploads = await uploadsOf(getUploads(cookie));
    const runtimes = await runtimesOf(cookie);
    const workId = idOf(runtimes, 'work-laptop');
    expect(
      uploads.map(({ sessionId, runtimeId, runtimeName, runtimeRevoked, runtimeCreatedAt }) => ({
        sessionId,
        runtimeId,
        runtimeName,
        runtimeRevoked,
        runtimeCreatedAt,
      })),
    ).toEqual([
      {
        sessionId: S3,
        runtimeId: workId,
        runtimeName: 'work-laptop',
        runtimeRevoked: false,
        runtimeCreatedAt: '2026-12-05T09:00:00.000Z',
      },
      {
        sessionId: S2,
        runtimeId: workId,
        runtimeName: 'work-laptop',
        runtimeRevoked: false,
        runtimeCreatedAt: '2026-12-05T09:00:00.000Z',
      },
      {
        sessionId: S1,
        runtimeId: expect.stringMatching(UUID_RE),
        runtimeName: 'old-laptop',
        runtimeRevoked: true,
        runtimeCreatedAt: '2026-11-20T09:00:00.000Z',
      },
    ]);
    const oldId = uploadOf(uploads, S1).runtimeId ?? '';
    expect(runtimes.map((r) => r.name)).toEqual(['work-laptop', 'home-desktop']);
    expect(runtimes.map((r) => r.id)).not.toContain(oldId);

    // Filtered out: the revoked old-laptop can be neither revoked nor started.
    const revoked = revokeRuntime(withCookie(`${RUNTIMES_URL}/${oldId}`, 'DELETE', cookie), oldId);
    await expectError(revoked, 404, 'not_found');
    const started = await startGrading(
      new NextRequest(`${RUNTIMES_URL}/${oldId}/grading-requests`, {
        method: 'POST',
        body: JSON.stringify({ model: 'sonnet' }),
        headers: { 'content-type': 'application/json', cookie: `${LOGIN_COOKIE}=${cookie}` },
      }),
      oldId,
    );
    await expectError(started, 404, 'not_found');

    expect(await uploadsOf(getUploads(await loginCookie('empty@example.com')))).toEqual([]);
  });

  it('MOCK-B-02: revoking work-laptop hides it, nulls its requests and marks its uploads revoked', async () => {
    const cookie = await registered('mock-b-02');
    const other = await registered('mock-b-02-other');
    const workId = idOf(await runtimesOf(cookie), 'work-laptop');
    const before = await uploadsOf(getUploads(cookie));
    const revoked = revokeRuntime(
      withCookie(`${RUNTIMES_URL}/${workId}`, 'DELETE', cookie),
      workId,
    );
    expect(revoked.status).toBe(204);

    expect((await runtimesOf(cookie)).map((r) => r.name)).toEqual(['home-desktop']);
    const requests = await requestsOf(cookie);
    expect(requests.filter((r) => r.runtimeId === workId)).toEqual([]);
    expect(requests.filter((r) => r.runtimeId === null)).toHaveLength(2);

    const after = await uploadsOf(getUploads(cookie));
    expect(after).toEqual(
      before.map((u) =>
        u.runtimeName === 'work-laptop' ? { ...u, runtimeId: workId, runtimeRevoked: true } : u,
      ),
    );
    expect(uploadOf(after, S2)).toMatchObject({
      runtimeId: workId,
      runtimeName: 'work-laptop',
      runtimeRevoked: true,
    });
    expect(uploadOf(await uploadsOf(getUploads(other)), S2).runtimeRevoked).toBe(false);
  });

  it('MOCK-B-03: Runtime ids derive from the user and the name, so a restart keeps them', async () => {
    const cookie = await registered('mock-b-03');
    const other = await registered('mock-b-03-other');
    const ids = (await runtimesOf(cookie)).map((r) => [r.name, r.id]);
    const uploadIds = (await uploadsOf(getUploads(cookie))).map((u) => u.runtimeId);
    // Dropping the mock Runtimes' globalThis state is what a dev server restart does; derived ids
    // come back the same, random ones would not.
    delete mockStore.skillScopeMockRuntimes;
    expect((await runtimesOf(cookie)).map((r) => [r.name, r.id])).toEqual(ids);
    expect((await uploadsOf(getUploads(cookie))).map((u) => u.runtimeId)).toEqual(uploadIds);
    const otherIds = (await runtimesOf(other)).map((r) => r.id);
    for (const [, id] of ids) expect(otherIds).not.toContain(id);
  });
});
