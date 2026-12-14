import { randomUUID } from 'node:crypto';
import type {
  EvaluationResult,
  GradedSession,
  GradeOutput,
  InstructionResult,
  RuleFileResult,
} from '@skill-scope/grader';
import { buildReport } from '@skill-scope/report';
import type { Report } from '@skill-scope/report';
import { NextRequest } from 'next/server';
import type { NextResponse } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ErrorBody } from '../api.ts';
import { LOGIN_COOKIE } from '../login-check.ts';
import { login, logout, register } from './auth.ts';
import {
  MOCK_GRADE_OUTPUTS,
  MOCK_GRADE_OUTPUTS_WITHOUT_TEXT,
  mockOutputsOf,
} from './grade-outputs.ts';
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

/** The derived output at this index; fails when it is missing. */
function derivedAt(index: number): GradeOutput {
  const found = MOCK_GRADE_OUTPUTS_WITHOUT_TEXT[index];
  expect(found, `MOCK_GRADE_OUTPUTS_WITHOUT_TEXT[${index}]`).toBeDefined();
  if (found === undefined) throw new Error(`no derived output at ${index}`);
  return found;
}

/** Each graded source output with its index and the derived graded output at that index. */
function gradedPairs(): [number, GradedSession, GradedSession][] {
  const pairs: [number, GradedSession, GradedSession][] = [];
  for (const [index, source] of MOCK_GRADE_OUTPUTS.entries()) {
    if (source.status !== 'graded') continue;
    const derived = derivedAt(index);
    expect(derived.status, `status at ${index}`).toBe('graded');
    if (derived.status !== 'graded') throw new Error(`derived output ${index} not graded`);
    pairs.push([index, source, derived]);
  }
  return pairs;
}

/** Each source result with the derived result at the same index; fails when one is missing. */
function resultPairs(): [EvaluationResult, EvaluationResult][] {
  const pairs: [EvaluationResult, EvaluationResult][] = [];
  for (const [index, source, derived] of gradedPairs()) {
    for (const [i, result] of source.results.entries()) {
      const found = derived.results[i];
      expect(found, `result ${i} of output ${index}`).toBeDefined();
      if (found === undefined) throw new Error(`no derived result ${i} of output ${index}`);
      expect(found.target.kind, `kind of result ${i} of output ${index}`).toBe(result.target.kind);
      pairs.push([result, found]);
    }
  }
  return pairs;
}

function asRuleFile(result: EvaluationResult): RuleFileResult {
  if (result.target.kind !== 'rule_file' || !('instructions' in result)) {
    throw new Error('not a Rule File result');
  }
  return result;
}

/** Each source instruction with the derived instruction at the same index. */
function instructionPairs(): [InstructionResult, InstructionResult][] {
  const pairs: [InstructionResult, InstructionResult][] = [];
  for (const [source, derived] of resultPairs()) {
    if (source.target.kind !== 'rule_file') continue;
    const from = asRuleFile(source).instructions;
    const to = asRuleFile(derived).instructions;
    expect(to, `instructions of ${source.target.path}`).toHaveLength(from.length);
    for (const [i, instruction] of from.entries()) {
      const found = to[i];
      if (found === undefined) throw new Error(`no derived instruction ${i}`);
      pairs.push([instruction, found]);
    }
  }
  return pairs;
}

/** Keys of the derived object that the source object does not have. */
function extraKeys(source: object, derived: object): string[] {
  return Object.keys(derived).filter((key) => !(key in source));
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

  it('RPT-09: a no-consent@example.com login gets the Report of the outputs without text', async () => {
    const response = getReport(await loginCookie('no-consent@example.com'));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { report: Report };
    expect(body).toEqual({ report: buildReport(MOCK_GRADE_OUTPUTS_WITHOUT_TEXT) });
    const { skills, subagents, ruleFiles } = body.report;
    const problems = [...skills, ...subagents, ...ruleFiles].flatMap((o) => o.problems);
    expect(problems.length).toBeGreaterThan(0);
    for (const problem of problems) {
      expect(problem.quote === undefined || problem.quote === '', 'no quote but empty').toBe(true);
      for (const occurrence of problem.occurrences) expect(occurrence.reason).toBe('');
    }
    expect(ruleFiles.length).toBeGreaterThan(0);
    for (const ruleFile of ruleFiles)
      expect(ruleFile.path.startsWith('~/'), ruleFile.path).toBe(true);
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

describe('mock Grader outputs without text', () => {
  it('DATA-11: the same outputs in the same order, with the same status and Session id', () => {
    expect(MOCK_GRADE_OUTPUTS_WITHOUT_TEXT).toHaveLength(MOCK_GRADE_OUTPUTS.length);
    for (const [index, source] of MOCK_GRADE_OUTPUTS.entries()) {
      const derived = derivedAt(index);
      expect(derived.status, `status at ${index}`).toBe(source.status);
      expect(derived.sessionId, `Session id at ${index}`).toBe(source.sessionId);
    }
    expect(MOCK_GRADE_OUTPUTS_WITHOUT_TEXT.map((o) => o.sessionId)).toEqual([S1, S2, S3]);
  });

  it('DATA-12: every result and instruction has reason empty, every instruction quote empty', () => {
    const pairs = gradedPairs();
    expect(pairs).toHaveLength(2);
    for (const [index, source, derived] of pairs) {
      expect(derived.results, `results of output ${index}`).toHaveLength(source.results.length);
    }
    const results = resultPairs();
    expect(results.length).toBeGreaterThan(0);
    for (const [, derived] of results) expect(derived.reason).toBe('');
    const instructions = instructionPairs();
    expect(instructions.length).toBeGreaterThan(0);
    for (const [, derived] of instructions) {
      expect(derived.reason).toBe('');
      expect(derived.quote).toBe('');
    }
  });

  it('DATA-13: no quote, cause or suggestion key on Skills and Subagents, none of cause or suggestion on instructions', () => {
    const agents = resultPairs().filter(([source]) => source.target.kind !== 'rule_file');
    const sourceAgents = allResults().filter((r) => r.target.kind !== 'rule_file');
    expect(agents).toHaveLength(sourceAgents.length);
    for (const [source, derived] of agents) {
      const name = source.target.kind === 'rule_file' ? source.target.path : source.target.name;
      for (const key of ['quote', 'cause', 'suggestion']) {
        expect(key in derived, `${name}: ${key}`).toBe(false);
      }
    }
    const instructions = instructionPairs();
    const sourceInstructions = allResults().flatMap((r) =>
      'instructions' in r ? r.instructions : [],
    );
    expect(instructions).toHaveLength(sourceInstructions.length);
    for (const [, derived] of instructions) {
      expect('cause' in derived).toBe(false);
      expect('suggestion' in derived).toBe(false);
    }
  });

  it('DATA-14: Rule File paths under /home/user/ start with ~/ instead', () => {
    const ruleFiles = resultPairs().filter(([source]) => source.target.kind === 'rule_file');
    expect(ruleFiles).toHaveLength(3);
    const paths = ruleFiles.map(([source, derived]) => {
      if (source.target.kind !== 'rule_file' || derived.target.kind !== 'rule_file') {
        throw new Error('not a Rule File');
      }
      expect(source.target.path.startsWith('/home/user/')).toBe(true);
      expect(derived.target.path).toBe(`~/${source.target.path.slice('/home/user/'.length)}`);
      return derived.target.path;
    });
    expect(paths).toEqual(['~/example/CLAUDE.md', '~/example/CLAUDE.md', '~/example/AGENTS.md']);
    expect(JSON.stringify(MOCK_GRADE_OUTPUTS_WITHOUT_TEXT)).not.toContain('/home/user');
  });

  it('DATA-15: everything else is unchanged and no key is added', () => {
    const pairs = gradedPairs();
    expect(pairs.map(([, , derived]) => derived.estimatedCostUsd)).toEqual([0.31, 0.47]);
    for (const [index, source, derived] of pairs) {
      expect(derived.grader, `grader of ${index}`).toEqual(source.grader);
      expect(derived.usage, `usage of ${index}`).toEqual(source.usage);
      expect(derived.estimatedCostUsd, `cost of ${index}`).toBe(source.estimatedCostUsd);
      expect(derived.results, `results of ${index}`).toHaveLength(source.results.length);
      expect(extraKeys(source, derived), `keys of output ${index}`).toEqual([]);
    }
    for (const [source, derived] of resultPairs()) {
      expect(extraKeys(source, derived)).toEqual([]);
      expect(extraKeys(source.target, derived.target)).toEqual([]);
      expect(derived.cannotJudgeCause).toBe(source.cannotJudgeCause);
      expect(derived.failure).toBe(source.failure);
      if (source.target.kind === 'rule_file' && derived.target.kind === 'rule_file') {
        expect(derived.target.contentHash).toBe(source.target.contentHash);
        expect(asRuleFile(derived).instructions).toHaveLength(
          asRuleFile(source).instructions.length,
        );
        continue;
      }
      if (!('invocation' in source) || !('invocation' in derived)) throw new Error('not an agent');
      expect(derived.target).toEqual(source.target);
      expect(derived.invocation).toBe(source.invocation);
      expect(derived.execution).toBe(source.execution);
      expect(derived.evidence).toEqual(source.evidence);
    }
    for (const [source, derived] of instructionPairs()) {
      expect(extraKeys(source, derived)).toEqual([]);
      expect(derived.adherence).toBe(source.adherence);
      expect(derived.evidence).toEqual(source.evidence);
      expect(derived.cannotJudgeCause).toBe(source.cannotJudgeCause);
    }
  });

  it('DATA-16: the skipped output S3 is unchanged', () => {
    const source = MOCK_GRADE_OUTPUTS[2];
    expect(source?.status).toBe('skipped');
    const derived = derivedAt(2);
    expect(derived).toEqual(source);
    expect(derived).toMatchObject({ reason: 'session_too_long', chars: 612480, limit: 400000 });
  });

  it('DATA-17: MOCK_GRADE_OUTPUTS is not changed and shares no object with the derived outputs', () => {
    expect(MOCK_GRADE_OUTPUTS_WITHOUT_TEXT).toHaveLength(MOCK_GRADE_OUTPUTS.length);
    for (const result of allResults()) {
      expect(result.reason).not.toBe('');
      if ('instructions' in result) {
        expect(result.target.path.startsWith('/home/user/')).toBe(true);
        for (const instruction of result.instructions) {
          expect(instruction.reason).not.toBe('');
          expect(instruction.quote).not.toBe('');
        }
      }
    }
    const grilling = allResults().filter(
      (r) => r.target.kind === 'skill' && r.target.name === 'example-plugin:grilling',
    );
    expect(grilling).toHaveLength(2);
    for (const result of grilling) {
      expect('quote' in result && result.quote).toBe(
        'Use when the user wants a plan stress-tested before any code is written.',
      );
      expect('cause' in result && typeof result.cause).toBe('string');
      expect('suggestion' in result && result.suggestion !== undefined).toBe(true);
    }
    const sourceObjects = new Set<object>();
    for (const output of gradedOutputs()) {
      sourceObjects.add(output);
      sourceObjects.add(output.results);
      for (const result of output.results) {
        sourceObjects.add(result);
        if ('instructions' in result) {
          sourceObjects.add(result.instructions);
          for (const instruction of result.instructions) sourceObjects.add(instruction);
        }
      }
    }
    for (const [index, , derived] of gradedPairs()) {
      expect(sourceObjects.has(derived), `output ${index}`).toBe(false);
      expect(sourceObjects.has(derived.results), `results of ${index}`).toBe(false);
      for (const result of derived.results) {
        expect(sourceObjects.has(result)).toBe(false);
        if ('instructions' in result) {
          expect(sourceObjects.has(result.instructions)).toBe(false);
          for (const instruction of result.instructions) {
            expect(sourceObjects.has(instruction)).toBe(false);
          }
        }
      }
    }
  });

  it('DATA-18: the Report of the outputs without text is what the account sees', () => {
    const derived = buildReport(MOCK_GRADE_OUTPUTS_WITHOUT_TEXT);
    const source = mockReport();
    const skill = (name: string) => derived.skills.find((s) => s.name === name);
    const subagent = (name: string) => derived.subagents.find((s) => s.name === name);
    const ruleFile = (path: string) => derived.ruleFiles.find((r) => r.path === path);

    const grilling = skill('example-plugin:grilling');
    expect(grilling, 'Skill example-plugin:grilling').toBeDefined();
    expect(grilling?.problems).toHaveLength(1);
    expect(grilling?.problems[0] !== undefined && 'quote' in grilling.problems[0]).toBe(false);
    expect(grilling?.problems[0]?.occurrences.map((o) => o.sessionId)).toEqual([S1, S2]);
    const reviewer = subagent('code-reviewer');
    expect(reviewer, 'Subagent code-reviewer').toBeDefined();
    expect(reviewer?.problems).toHaveLength(1);
    expect(reviewer?.problems[0]?.occurrences).toHaveLength(1);
    const claudeMd = ruleFile('~/example/CLAUDE.md');
    expect(claudeMd, 'Rule File ~/example/CLAUDE.md').toBeDefined();
    expect(claudeMd?.problems).toHaveLength(1);
    expect(claudeMd?.problems[0]?.quote).toBe('');
    expect(claudeMd?.problems[0]?.occurrences).toHaveLength(2);
    const occurrences = [grilling, reviewer, claudeMd].flatMap((o) =>
      (o?.problems ?? []).flatMap((p) => p.occurrences),
    );
    expect(occurrences).toHaveLength(5);
    for (const occurrence of occurrences) expect(occurrence.reason).toBe('');

    expect(skill('archify')?.problems).toEqual([]);
    expect(skill('tdd')?.problems).toEqual([]);
    expect(subagent('Explore')?.problems).toEqual([]);
    expect(ruleFile('~/example/AGENTS.md')?.problems).toEqual([]);

    for (const object of source.skills) {
      const found = skill(object.name);
      expect(found, object.name).toBeDefined();
      expect(found?.sessions).toBe(object.sessions);
      expect(found?.invocation).toEqual(object.invocation);
      expect(found?.execution).toEqual(object.execution);
    }
    for (const object of source.subagents) {
      const found = subagent(object.name);
      expect(found, object.name).toBeDefined();
      expect(found?.sessions).toBe(object.sessions);
      expect(found?.invocation).toEqual(object.invocation);
      expect(found?.execution).toEqual(object.execution);
    }
    for (const object of source.ruleFiles) {
      const path = `~/${object.path.slice('/home/user/'.length)}`;
      const found = ruleFile(path);
      expect(found, path).toBeDefined();
      expect(found?.sessions).toBe(object.sessions);
      expect(found?.adherence).toEqual(object.adherence);
    }
  });

  it.each([
    ['empty@example.com', () => []],
    ['no-consent@example.com', () => MOCK_GRADE_OUTPUTS_WITHOUT_TEXT],
    ['full@example.com', () => MOCK_GRADE_OUTPUTS],
    ['registered-user@example.com', () => MOCK_GRADE_OUTPUTS],
  ] as const)('DATA-19: mockOutputsOf(%s)', (email, expected) => {
    const outputs = mockOutputsOf(email);
    expect(outputs).toEqual(expected());
    if (email === 'no-consent@example.com') {
      expect(outputs).toHaveLength(MOCK_GRADE_OUTPUTS.length);
      expect(outputs).not.toEqual(MOCK_GRADE_OUTPUTS);
    }
  });
});
