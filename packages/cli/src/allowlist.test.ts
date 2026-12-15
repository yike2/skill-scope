import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type {
  GradedSession,
  GradeOutput,
  InstructionResult,
  RuleFileResult,
  SkillResult,
  SkippedSession,
  SubagentResult,
} from '@skill-scope/grader';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { toUploadOutput } from './allowlist.ts';
import { checkUploadShape, PLANTED, plantedOutput, withExtraKeys } from './daemon-test-helpers.ts';

const HOME = '/home/u';
const HASH = 'c'.repeat(64);

const roots: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

/** ALLOW-01: plantedOutput() without consent. */
function expectedWithoutConsent(): GradedSession {
  return {
    status: 'graded',
    sessionId: 'planted',
    grader: { model: 'sonnet', promptVersion: 'v-test' },
    usage: [{ model: 'claude-sonnet-test', input: 100, output: 20, cacheRead: 5, cacheWrite: 1 }],
    results: [
      {
        target: { kind: 'skill', name: 'tdd' },
        reason: '',
        invocation: 'used_as_needed',
        execution: 'not_followed',
        evidence: [[3], [5, 1]],
      },
      {
        target: { kind: 'subagent', name: 'reviewer' },
        reason: '',
        invocation: 'used_as_needed',
        execution: 'done_poorly',
        evidence: [[7]],
      },
      {
        target: { kind: 'rule_file', path: '~/proj/CLAUDE.md', contentHash: HASH },
        reason: '',
        instructions: [
          { quote: '', reason: '', adherence: 'violated', evidence: [[4]] },
          { quote: '', reason: '', adherence: 'followed', evidence: [[2]] },
        ],
      },
    ],
  };
}

/** ALLOW-02: plantedOutput() with consent, only the home path rewritten. */
function expectedWithConsent(): GradedSession {
  const expected = plantedOutput();
  const rule = expected.results[2] as RuleFileResult;
  rule.target.path = '~/proj/CLAUDE.md';
  return expected;
}

function graded(results: GradedSession['results']): GradedSession {
  return {
    status: 'graded',
    sessionId: 's1',
    grader: { model: 'haiku', promptVersion: 'v-test' },
    usage: [],
    results,
  };
}

function ruleFile(path: string, instructions: InstructionResult[] = []): RuleFileResult {
  return { target: { kind: 'rule_file', path, contentHash: HASH }, reason: 'r', instructions };
}

/** The Rule File path of the first result after the allowlist. */
function uploadedPath(path: string, consent: boolean, home?: string): string {
  const input = graded([ruleFile(path)]);
  const output = (
    home === undefined ? toUploadOutput(input, consent) : toUploadOutput(input, consent, home)
  ) as GradedSession;
  return (output.results[0] as RuleFileResult).target.path;
}

function minimalOutput(): GradedSession {
  return graded([
    {
      target: { kind: 'skill', name: 'tdd' },
      reason: 'r',
      invocation: 'not_relevant',
      evidence: [],
    },
    ruleFile('/etc/x', [{ quote: 'q', reason: 'r', adherence: 'not_applicable', evidence: [] }]),
  ]);
}

function skippedOutput(): SkippedSession {
  return {
    status: 'skipped',
    sessionId: 's2',
    reason: 'session_too_long',
    chars: 500_001,
    limit: 400_000,
  };
}

function failedSkill(): SkillResult {
  return {
    target: { kind: 'skill', name: 'grilling' },
    reason: 'The Grader could not judge this Skill.',
    invocation: 'cannot_judge',
    execution: 'cannot_judge',
    evidence: [],
    cannotJudgeCause: 'grader_failed',
    failure: 'invalid output',
  };
}

function failedSubagent(): SubagentResult {
  return {
    target: { kind: 'subagent', name: 'reviewer' },
    reason: 'The Grader could not judge this Subagent.',
    invocation: 'cannot_judge',
    execution: 'cannot_judge',
    evidence: [],
    cannotJudgeCause: 'grader_failed',
    failure: 'model call failed',
  };
}

function failedRuleFile(): RuleFileResult {
  return {
    target: { kind: 'rule_file', path: '/etc/x', contentHash: HASH },
    reason: 'The Grader could not judge this Rule File.',
    instructions: [],
    cannotJudgeCause: 'grader_failed',
    failure: 'model call failed',
  };
}

function insufficientEvidence(): RuleFileResult {
  return ruleFile('/etc/y', [
    {
      quote: 'Use single quotes.',
      reason: 'No string was written.',
      adherence: 'cannot_judge',
      evidence: [],
      cannotJudgeCause: 'insufficient_evidence',
    },
  ]);
}

function failureOutput(): GradedSession {
  return graded([failedSkill(), failedSubagent(), failedRuleFile(), insufficientEvidence()]);
}

describe('toUploadOutput: model-written text', () => {
  it('ALLOW-01 without consent no planted text leaves; required text is empty', () => {
    const result = toUploadOutput(plantedOutput(), false, HOME);

    expect(result).toStrictEqual(expectedWithoutConsent());
    expect(JSON.stringify(result)).not.toContain(PLANTED);
  });

  it('ALLOW-02 with consent each model-written field is kept', () => {
    const result = toUploadOutput(plantedOutput(), true, HOME);

    expect(result).toStrictEqual(expectedWithConsent());
    const json = JSON.stringify(result);
    for (const level of ['skill', 'subagent', 'instruction']) {
      for (const field of ['quote', 'reason', 'cause', 'suggestion.change', 'suggestion.reason']) {
        expect(json).toContain(`${PLANTED}-${field}-${level}`);
      }
    }
    expect(json).toContain(`${PLANTED}-reason-rule-file`);
    expect(json).toContain(`${PLANTED}-quote-followed-instruction`);
    expect(json).toContain(`${PLANTED}-reason-followed-instruction`);
  });

  it.each([
    [false, expectedWithoutConsent],
    [true, expectedWithConsent],
  ])('ALLOW-03 an extra key on every object level is dropped (consent %s)', (consent, expected) => {
    const result = toUploadOutput(withExtraKeys(plantedOutput()), consent, HOME);

    expect(result).toStrictEqual(expected());
    expect(JSON.stringify(result)).not.toContain(`${PLANTED}-extra`);
    expect(JSON.stringify(result)).not.toContain('"extra"');
  });

  it.each([false, true])(
    'ALLOW-04 absent optional fields stay absent, with no undefined keys (consent %s)',
    (consent) => {
      const result = toUploadOutput(minimalOutput(), consent, HOME) as GradedSession;

      const skill = result.results[0] as SkillResult;
      const rule = result.results[1] as RuleFileResult;
      const instruction = rule.instructions[0] as InstructionResult;
      expect(Object.keys(skill).sort()).toEqual(['evidence', 'invocation', 'reason', 'target']);
      expect(Object.keys(rule).sort()).toEqual(['instructions', 'reason', 'target']);
      expect(Object.keys(instruction).sort()).toEqual(['adherence', 'evidence', 'quote', 'reason']);
      for (const value of [skill, rule, instruction]) {
        expect(Object.values(value)).not.toContain(undefined);
      }
      expect(skill.reason).toBe(consent ? 'r' : '');
      expect(instruction.quote).toBe(consent ? 'q' : '');
    },
  );

  it.each([false, true])('ALLOW-05 a skipped output passes as it is (consent %s)', (consent) => {
    expect(toUploadOutput(skippedOutput(), consent, HOME)).toStrictEqual(skippedOutput());
    expect(toUploadOutput(withExtraKeys(skippedOutput()), consent, HOME)).toStrictEqual(
      skippedOutput(),
    );
  });

  it.each([false, true])(
    'ALLOW-06 grader_failed and insufficient_evidence results pass (consent %s)',
    (consent) => {
      const result = toUploadOutput(failureOutput(), consent, HOME) as GradedSession;

      const text = (s: string): string => (consent ? s : '');
      const expected = failureOutput();
      for (const r of expected.results) {
        r.reason = text(r.reason);
        if ('instructions' in r) {
          for (const i of r.instructions) {
            i.reason = text(i.reason);
            i.quote = text(i.quote);
          }
        }
      }
      expect(result).toStrictEqual(expected);
      expect(result.results[0]).toMatchObject({
        cannotJudgeCause: 'grader_failed',
        failure: 'invalid output',
      });
      expect(result.results[2]).toMatchObject({
        instructions: [],
        cannotJudgeCause: 'grader_failed',
        failure: 'model call failed',
      });
      expect((result.results[3] as RuleFileResult).instructions[0]).toMatchObject({
        adherence: 'cannot_judge',
        cannotJudgeCause: 'insufficient_evidence',
      });
    },
  );

  it.each([false, true])(
    'ALLOW-07 the input is not mutated and nothing is shared (consent %s)',
    (consent) => {
      const input = plantedOutput();
      const before = structuredClone(input);

      const result = toUploadOutput(input, consent, HOME) as GradedSession;

      expect(input).toStrictEqual(before);
      const skill = result.results[0] as SkillResult;
      skill.evidence.push([99]);
      (skill.evidence[1] as number[])[0] = 42;
      skill.target.name = 'changed';
      const rule = result.results[2] as RuleFileResult;
      rule.target.contentHash = 'changed';
      (rule.instructions[0] as InstructionResult).evidence.push([98]);
      const usage = result.usage[0];
      if (usage !== undefined) usage.input = 0;
      result.grader.model = 'changed';
      expect(input).toStrictEqual(before);
    },
  );

  const shapes: [string, () => GradeOutput][] = [
    ['planted', () => plantedOutput()],
    ['planted with extra keys', () => withExtraKeys(plantedOutput())],
    ['minimal', minimalOutput],
    ['skipped', skippedOutput],
    ['skipped with an extra key', () => withExtraKeys(skippedOutput())],
    ['failures', failureOutput],
  ];
  it.each(
    shapes.flatMap(
      ([name, make]) =>
        [
          [name, make, false],
          [name, make, true],
        ] as const,
    ),
  )('ALLOW-08 %s passes the server shape check (consent %s)', (_name, make, consent) => {
    expect(checkUploadShape(toUploadOutput(make(), consent, HOME))).toEqual([]);
  });
});

describe('toUploadOutput: estimated cost', () => {
  it.each([
    [0.31, false],
    [0.31, true],
    [0, false],
    [0, true],
  ])('ALLOW-15 a graded output keeps its estimatedCostUsd %s (consent %s)', (cost, consent) => {
    const input: GradedSession = { ...minimalOutput(), estimatedCostUsd: cost };

    const result = toUploadOutput(input, consent, HOME) as GradedSession;

    expect(Object.keys(result)).toContain('estimatedCostUsd');
    expect(result.estimatedCostUsd).toBe(cost);
    if (consent) {
      expect(result).toStrictEqual(input);
    } else {
      const expected: GradedSession = { ...minimalOutput(), estimatedCostUsd: cost };
      const skill = expected.results[0] as SkillResult;
      const rule = expected.results[1] as RuleFileResult;
      const instruction = rule.instructions[0] as InstructionResult;
      skill.reason = '';
      rule.reason = '';
      instruction.quote = '';
      instruction.reason = '';
      expect(result).toStrictEqual(expected);
    }
    expect(checkUploadShape(result)).toEqual([]);
  });

  it.each([false, true])('ALLOW-16 what must not carry a cost (consent %s)', (consent) => {
    const noCost = toUploadOutput(minimalOutput(), consent, HOME);
    expect(Object.keys(noCost)).not.toContain('estimatedCostUsd');
    expect(Object.values(noCost)).not.toContain(undefined);

    const undefinedCost = toUploadOutput(
      { ...minimalOutput(), estimatedCostUsd: undefined },
      consent,
      HOME,
    );
    expect(Object.keys(undefinedCost)).not.toContain('estimatedCostUsd');
    expect(Object.values(undefinedCost)).not.toContain(undefined);

    const skippedWithCost = {
      ...skippedOutput(),
      estimatedCostUsd: 0.31,
    } as unknown as GradeOutput;
    const skipped = toUploadOutput(skippedWithCost, consent, HOME);
    expect(skipped).toStrictEqual(skippedOutput());
    expect(Object.keys(skipped)).not.toContain('estimatedCostUsd');
  });
});

describe('toUploadOutput: home paths', () => {
  const TABLE: [string, string][] = [
    ['/home/u/x', '~/x'],
    ['/home/u', '~'],
    ['/home/u/', '~/'],
    ['/home/u/.claude/CLAUDE.md', '~/.claude/CLAUDE.md'],
    ['/home/user2/x', '/home/user2/x'],
    ['/home/ux', '/home/ux'],
    ['/etc/x', '/etc/x'],
    ['home/u/x', 'home/u/x'],
    ['/srv/home/u/x', '/srv/home/u/x'],
  ];
  const withConsent = TABLE.flatMap(
    ([path, expected]) =>
      [
        [path, expected, false],
        [path, expected, true],
      ] as const,
  );

  it.each(withConsent)('ALLOW-09 home /home/u: %s → %s (consent %s)', (path, expected, consent) => {
    expect(uploadedPath(path, consent, '/home/u')).toBe(expected);
  });

  it.each(withConsent)(
    'ALLOW-10 home /home/u/: %s → %s (consent %s)',
    (path, expected, consent) => {
      expect(uploadedPath(path, consent, '/home/u/')).toBe(expected);
    },
  );

  it.each([
    ['', '/etc/x'],
    ['', '/home/u/x'],
    ['/', '/etc/x'],
    ['/', '/home/u/x'],
  ])('ALLOW-11 home %j replaces nothing in %s', (home, path) => {
    expect(uploadedPath(path, false, home)).toBe(path);
    expect(uploadedPath(path, true, home)).toBe(path);
  });

  it.each(['/HOME/U/x', '/Home/u/x'])('ALLOW-12 no case folding: %s is unchanged', (path) => {
    expect(uploadedPath(path, false, '/home/u')).toBe(path);
    expect(uploadedPath(path, true, '/home/u')).toBe(path);
  });

  it.each([false, true])(
    'ALLOW-13 Skill and Subagent names that look like paths stay as they are (consent %s)',
    (consent) => {
      const names = ['/home/u/skills/x', '/home/u', '~/x'];
      const input = graded(
        names.flatMap((name): GradedSession['results'] => [
          {
            target: { kind: 'skill', name },
            reason: 'r',
            invocation: 'used_as_needed',
            execution: 'followed',
            evidence: [[1, 2]],
          },
          {
            target: { kind: 'subagent', name },
            reason: 'r',
            invocation: 'used_as_needed',
            execution: 'done_well',
            evidence: [[3]],
          },
        ]),
      );

      const result = toUploadOutput(input, consent, '/home/u') as GradedSession;

      expect(result.results.map((r) => (r as SkillResult | SubagentResult).target.name)).toEqual(
        names.flatMap((name) => [name, name]),
      );
      expect(result.results.map((r) => (r as SkillResult).evidence)).toEqual(
        input.results.map((r) => (r as SkillResult).evidence),
      );
    },
  );

  it('ALLOW-14 the default home is os.homedir()', async () => {
    const home = await mkdtemp(join(tmpdir(), 'cli-allowlist-'));
    roots.push(home);
    vi.stubEnv('HOME', home);

    expect(uploadedPath(join(home, 'proj', 'CLAUDE.md'), false)).toBe('~/proj/CLAUDE.md');
    expect(uploadedPath(join(home, 'proj', 'CLAUDE.md'), true)).toBe('~/proj/CLAUDE.md');
  });
});
