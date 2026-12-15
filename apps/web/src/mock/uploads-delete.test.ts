import { randomUUID } from 'node:crypto';
import type { GradedSession } from '@skill-scope/grader';
import { NextRequest } from 'next/server';
import type { NextResponse } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ErrorBody, Upload } from '../api.ts';
import { LOGIN_COOKIE } from '../login-check.ts';
import { register } from './auth.ts';
import { deleteOutputs, listUploads } from './uploads.ts';

// The mock of DELETE /api/outputs over the per-user outputs state (docs/tech/web.md 1.10).

const BASE = 'http://localhost/api';
const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';
const S3 = '00000000-0000-4000-8000-000000000003';
const GRILLING = 'example-plugin:grilling';
const CLAUDE_MD = '/home/user/example/CLAUDE.md';

afterEach(() => {
  vi.unstubAllEnvs();
});

async function registered(tag: string): Promise<string> {
  const response = await register(
    new NextRequest(`${BASE}/auth/register`, {
      method: 'POST',
      body: JSON.stringify({
        email: `${tag}-${randomUUID()}@example.com`,
        password: 'valid-password',
      }),
      headers: { 'content-type': 'application/json' },
    }),
  );
  expect(response.status).toBe(201);
  const cookie = response.cookies.get(LOGIN_COOKIE)?.value;
  if (cookie === undefined || cookie === '') throw new Error('no login cookie');
  return cookie;
}

function deleting(body: unknown, cookie?: string): Promise<NextResponse> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (cookie !== undefined) headers.cookie = `${LOGIN_COOKIE}=${cookie}`;
  return deleteOutputs(
    new NextRequest(`${BASE}/outputs`, { method: 'DELETE', body: JSON.stringify(body), headers }),
  );
}

async function uploadsOf(cookie: string): Promise<Upload[]> {
  const response = listUploads(
    new NextRequest(`${BASE}/uploads`, { headers: { cookie: `${LOGIN_COOKIE}=${cookie}` } }),
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { uploads: Upload[] }).uploads;
}

function outputOf(uploads: Upload[], sessionId: string): GradedSession {
  const found = uploads.find((u) => u.sessionId === sessionId)?.output;
  if (found?.status !== 'graded') throw new Error(`no graded output ${sessionId}`);
  return found;
}

async function expectError(response: NextResponse, status: number, code: string, field?: string) {
  expect(response.status).toBe(status);
  const body = (await response.json()) as ErrorBody;
  expect(body).toEqual({ error: { code, message: expect.any(String) } });
  if (field !== undefined) expect(body.error.message).toContain(field);
}

describe('deleteOutputs mock', () => {
  it('MOCK-D-01: deleting one of the user’s ids answers 204 and only that user’s list changes', async () => {
    const me = await registered('mock-d-01');
    const other = await registered('mock-d-01-other');
    const theirsBefore = await uploadsOf(other);
    const response = await deleting({ sessionIds: [S2] }, me);
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect((await uploadsOf(me)).map((u) => u.sessionId)).toEqual([S3, S1]);
    expect(await uploadsOf(other)).toEqual(theirsBefore);
  });

  it('MOCK-D-02: an unknown id, or one this user already deleted (another user still has it), answers 404', async () => {
    const me = await registered('mock-d-02');
    const other = await registered('mock-d-02-other');
    expect((await deleting({ sessionIds: [S3] }, me)).status).toBe(204);
    const before = await uploadsOf(me);
    for (const extra of [randomUUID(), S3]) {
      const response = await deleting({ sessionIds: [S1, extra] }, me);
      await expectError(response, 404, 'not_found');
      const removal = await deleting(
        { sessionIds: [S1, extra], target: { kind: 'skill', name: GRILLING } },
        me,
      );
      await expectError(removal, 404, 'not_found');
      expect(await uploadsOf(me)).toEqual(before);
    }
    expect((await uploadsOf(other)).map((u) => u.sessionId)).toContain(S3);
  });

  it('MOCK-D-03: a Skill target removes that Skill and keeps the output; a Rule File matches by path', async () => {
    const me = await registered('mock-d-03');
    const before = await uploadsOf(me);
    expect(
      (await deleting({ sessionIds: [S1, S2], target: { kind: 'skill', name: GRILLING } }, me))
        .status,
    ).toBe(204);
    const afterSkill = await uploadsOf(me);
    expect(afterSkill.map((u) => u.sessionId)).toEqual(before.map((u) => u.sessionId));
    for (const id of [S1, S2]) {
      const kept = outputOf(before, id).results.filter(
        (r) => !(r.target.kind === 'skill' && r.target.name === GRILLING),
      );
      expect(outputOf(afterSkill, id).results, id).toEqual(kept);
    }
    expect(
      (await deleting({ sessionIds: [S1, S2], target: { kind: 'rule_file', path: CLAUDE_MD } }, me))
        .status,
    ).toBe(204);
    for (const id of [S1, S2]) {
      expect(
        outputOf(await uploadsOf(me), id).results.some(
          (r) => r.target.kind === 'rule_file' && r.target.path === CLAUDE_MD,
        ),
        id,
      ).toBe(false);
    }
  });

  it('MOCK-D-04: no cookie 401, a bad body 400 naming the field, production 404', async () => {
    const me = await registered('mock-d-04');
    await expectError(await deleting({ sessionIds: [S1] }), 401, 'unauthorized');
    await expectError(await deleting({ sessionIds: [] }, me), 400, 'bad_request', 'sessionIds');
    await expectError(
      await deleting({ sessionIds: [S1], target: { kind: 'hook', name: 'x' } }, me),
      400,
      'bad_request',
      'target',
    );
    vi.stubEnv('NODE_ENV', 'production');
    await expectError(await deleting({ sessionIds: [S1] }, me), 404, 'not_found');
    vi.unstubAllEnvs();
    expect((await uploadsOf(me)).map((u) => u.sessionId)).toEqual([S3, S2, S1]);
  });
});
