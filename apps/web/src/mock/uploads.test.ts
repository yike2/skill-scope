import { randomUUID } from 'node:crypto';
import type { GradeOutput, GradedSession } from '@skill-scope/grader';
import { NextRequest } from 'next/server';
import type { NextResponse } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ErrorBody, Upload } from '../api.ts';
import { LOGIN_COOKIE } from '../login-check.ts';
import { login, logout, register } from './auth.ts';
import { MOCK_GRADE_OUTPUTS, MOCK_GRADE_OUTPUTS_WITHOUT_TEXT } from './grade-outputs.ts';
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
        ['output', 'runtimeName', 'sessionId', 'uploadedAt'].sort(),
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
      { sessionId: S1, runtimeName: null, uploadedAt: REVOKED_UPLOAD },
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

  it('UPL-06: a user registered in this process gets the same three uploads', async () => {
    const registered = await register(
      post('register', { email: `upl06-${randomUUID()}@example.com`, password: 'valid-password' }),
    );
    expect(registered.status).toBe(201);
    const uploads = await uploadsOf(getUploads(loginCookieOf(registered)));
    expect(uploads).toEqual(await fullUploads());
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
      { sessionId: S1, runtimeName: null, uploadedAt: REVOKED_UPLOAD },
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
