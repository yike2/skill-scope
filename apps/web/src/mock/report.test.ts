import { randomUUID } from 'node:crypto';
import type { EvaluationResult, GradedSession } from '@skill-scope/grader';
import { buildReport } from '@skill-scope/report';
import type { Report } from '@skill-scope/report';
import { NextRequest } from 'next/server';
import type { NextResponse } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ErrorBody } from '../api.ts';
import { LOGIN_COOKIE } from '../login-check.ts';
import { login, logout, register } from './auth.ts';
import { MOCK_GRADE_OUTPUTS } from './grade-outputs.ts';
import { report } from './report.ts';
import testAccounts from './test-accounts.json';

const AUTH = 'http://localhost/api/auth';
const REPORT_URL = 'http://localhost/api/report';
const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';
const S3 = '00000000-0000-4000-8000-000000000003';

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

function getReport(value?: string): NextResponse {
  if (value === undefined) return report(new NextRequest(REPORT_URL));
  return report(withCookie(REPORT_URL, 'GET', value));
}

async function expectError(response: NextResponse, status: number, code: string): Promise<void> {
  expect(response.status).toBe(status);
  const body = (await response.json()) as ErrorBody;
  expect(body).toEqual({ error: { code, message: expect.any(String) } });
  expect('report' in body).toBe(false);
}

function mockReport(): Report {
  return buildReport(MOCK_GRADE_OUTPUTS);
}

function gradedOutputs(): GradedSession[] {
  return MOCK_GRADE_OUTPUTS.filter((o): o is GradedSession => o.status === 'graded');
}

function allResults(): EvaluationResult[] {
  return gradedOutputs().flatMap((o) => o.results);
}

describe('report route', () => {
  it('RPT-01: a full@example.com login gets the Mock Report', async () => {
    const response = getReport(await loginCookie('full@example.com'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ report: mockReport() });
  });

  it('RPT-02: an empty@example.com login gets the Report of no outputs', async () => {
    const response = getReport(await loginCookie('empty@example.com'));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { report: Report };
    expect(body).toEqual({ report: buildReport([]) });
    expect(body.report.skills).toEqual([]);
    expect(body.report.subagents).toEqual([]);
    expect(body.report.ruleFiles).toEqual([]);
    expect(body.report.conditions).toEqual({
      graderModels: [],
      promptVersions: [],
      gradedSessionIds: [],
      gradedSessionCostsUsd: [],
      skippedSessions: [],
    });
  });

  it('RPT-03: a user registered in this process gets the Mock Report', async () => {
    const registered = await register(
      post('register', { email: `rpt03-${randomUUID()}@example.com`, password: 'valid-password' }),
    );
    expect(registered.status).toBe(201);
    const response = getReport(loginCookieOf(registered));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ report: mockReport() });
  });

  it('RPT-04: no cookie answers 401', async () => {
    await expectError(getReport(), 401, 'unauthorized');
  });

  it('RPT-05: an empty cookie value answers 401', async () => {
    await expectError(getReport(''), 401, 'unauthorized');
  });

  it('RPT-06: a cookie value no login has answers 401', async () => {
    await expectError(getReport(randomUUID()), 401, 'unauthorized');
  });

  it('RPT-07: the cookie of a login that logged out answers 401', async () => {
    const value = await loginCookie('full@example.com');
    expect(logout(withCookie(`${AUTH}/logout`, 'POST', value)).status).toBe(204);
    await expectError(getReport(value), 401, 'unauthorized');
  });

  describe('production', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('RPT-08: with NODE_ENV=production a valid login answers 404', async () => {
      const value = await loginCookie('full@example.com');
      vi.stubEnv('NODE_ENV', 'production');
      await expectError(getReport(value), 404, 'not_found');
    });
  });
});

describe('mock Grader outputs', () => {
  it('DATA-01: hold a Skill that was never relevant', () => {
    const found = allResults().filter(
      (r) => r.target.kind === 'skill' && 'invocation' in r && r.invocation === 'not_relevant',
    );
    expect(found.length).toBeGreaterThanOrEqual(1);
  });

  it('DATA-02: hold a Rule File instruction that does not apply', () => {
    const found = allResults().flatMap((r) =>
      r.target.kind === 'rule_file' && 'instructions' in r
        ? r.instructions.filter((i) => i.adherence === 'not_applicable')
        : [],
    );
    expect(found.length).toBeGreaterThanOrEqual(1);
  });

  it('DATA-03: hold exactly one skipped Session, S3, too long', () => {
    const skipped = MOCK_GRADE_OUTPUTS.filter((o) => o.status === 'skipped');
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({ sessionId: S3, reason: 'session_too_long' });
  });

  it('DATA-04: hold a Grader failure, each with a failure text', () => {
    const failed = allResults().filter((r) => r.cannotJudgeCause === 'grader_failed');
    expect(failed.length).toBeGreaterThanOrEqual(1);
    for (const result of failed) {
      expect(typeof result.failure).toBe('string');
      expect(result.failure).not.toBe('');
    }
  });

  it('DATA-05: hold a cannot_judge for insufficient evidence', () => {
    const results = allResults().filter(
      (r) =>
        r.cannotJudgeCause === 'insufficient_evidence' &&
        'invocation' in r &&
        (r.invocation === 'cannot_judge' || r.execution === 'cannot_judge'),
    );
    const instructions = allResults().flatMap((r) =>
      'instructions' in r
        ? r.instructions.filter(
            (i) => i.adherence === 'cannot_judge' && i.cannotJudgeCause === 'insufficient_evidence',
          )
        : [],
    );
    expect(results.length + instructions.length).toBeGreaterThanOrEqual(1);
  });

  it('DATA-06: hold a field with HTML', () => {
    expect(JSON.stringify(MOCK_GRADE_OUTPUTS)).toContain('<script>');
  });

  it('DATA-07: the skipped Session is only in the conditions of the Mock Report', () => {
    const { conditions, skills, subagents, ruleFiles } = mockReport();
    expect(conditions.skippedSessions.map((s) => s.sessionId)).toContain(S3);
    expect(conditions.gradedSessionIds).not.toContain(S3);
    expect(JSON.stringify({ skills, subagents, ruleFiles })).not.toContain(S3);
  });

  it('DATA-08: Session ids and Rule File paths are made up', () => {
    expect(MOCK_GRADE_OUTPUTS).toHaveLength(3);
    const paths = allResults().flatMap((r) =>
      r.target.kind === 'rule_file' ? [r.target.path] : [],
    );
    expect(paths.length).toBeGreaterThanOrEqual(1);
    for (const output of MOCK_GRADE_OUTPUTS) {
      expect(output.sessionId).toMatch(/^00000000-0000-4000-8000-0000000000\d\d$/);
    }
    for (const path of paths) {
      expect(path.startsWith('/home/user/example/')).toBe(true);
    }
  });

  it('DATA-10: the Mock Report gives the estimated cost of each graded Session', () => {
    const { conditions } = mockReport();
    expect(conditions.gradedSessionIds).toEqual([S1, S2]);
    expect(conditions.gradedSessionCostsUsd).toEqual([0.31, 0.47]);
  });

  it('DATA-09: the Mock Report merges problems across Sessions', () => {
    const { skills, subagents, ruleFiles } = mockReport();
    const grilling = skills.find((s) => s.name === 'example-plugin:grilling');
    expect(grilling, 'Skill example-plugin:grilling').toBeDefined();
    expect(grilling?.problems).toHaveLength(1);
    expect(grilling?.problems[0]?.occurrences.map((o) => o.sessionId)).toEqual([S1, S2]);
    const claudeMd = ruleFiles.find((r) => r.path === '/home/user/example/CLAUDE.md');
    expect(claudeMd, 'Rule File /home/user/example/CLAUDE.md').toBeDefined();
    expect(claudeMd?.problems).toHaveLength(2);
    const reviewer = subagents.find((s) => s.name === 'code-reviewer');
    expect(reviewer, 'Subagent code-reviewer').toBeDefined();
    expect(reviewer?.problems).toHaveLength(1);
    expect(reviewer?.problems[0]).toBeDefined();
    expect(reviewer?.problems[0] && 'quote' in reviewer.problems[0]).toBe(false);
  });
});
