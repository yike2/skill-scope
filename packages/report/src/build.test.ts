import type {
  EvaluationResult,
  GradeOutput,
  GradedSession,
  InstructionResult,
  ModelUsage,
  RuleFileResult,
  SkillResult,
  SkippedSession,
  SubagentResult,
  Suggestion,
} from '@skill-scope/grader';
import { describe, expect, it } from 'vitest';

import { buildReport } from './build.ts';
import type { ObjectSummary, Occurrence, Report, RuleFileSummary } from './build.ts';

// All data is made up: no real Session text or Grader output.

const REASON = 'The agent went another way at [1].';
const CAUSE = 'The steps list the code first.';
const SUGGESTION: Suggestion = {
  change: 'Move the test step first.',
  reason: 'The agent followed the step order.',
};
const GRADER_FAILED_REASON = 'The Grader could not produce a valid result for this object.';
const CLAUDE_MD = '/repo/CLAUDE.md';
const MEMORY_MD = '/home/u/.claude/projects/-repo/memory/MEMORY.md';
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

type Grader = GradedSession['grader'];
const SONNET_V1: Grader = { model: 'sonnet', promptVersion: 'v1' };

function graded(
  sessionId: string,
  results: EvaluationResult[],
  grader: Grader = SONNET_V1,
  usage: ModelUsage[] = [],
  costUsd?: number,
): GradedSession {
  return {
    status: 'graded',
    sessionId,
    grader,
    usage,
    ...(costUsd === undefined ? {} : { estimatedCostUsd: costUsd }),
    results,
  };
}

function skipped(sessionId: string, chars = 500001, limit = 400000): SkippedSession {
  return { status: 'skipped', sessionId, reason: 'session_too_long', chars, limit };
}

function skill(
  name: string,
  invocation: SkillResult['invocation'],
  execution?: SkillResult['execution'],
  patch: Partial<SkillResult> = {},
): SkillResult {
  return {
    target: { kind: 'skill', name },
    reason: REASON,
    invocation,
    ...(execution === undefined ? {} : { execution }),
    evidence: [[1]],
    ...patch,
  };
}

function subagent(
  name: string,
  invocation: SubagentResult['invocation'],
  execution?: SubagentResult['execution'],
  patch: Partial<SubagentResult> = {},
): SubagentResult {
  return {
    target: { kind: 'subagent', name },
    reason: REASON,
    invocation,
    ...(execution === undefined ? {} : { execution }),
    evidence: [[1]],
    ...patch,
  };
}

function ruleFile(
  path: string,
  instructions: InstructionResult[],
  patch: Partial<RuleFileResult> = {},
): RuleFileResult {
  return {
    target: { kind: 'rule_file', path, contentHash: HASH_A },
    reason: 'Mostly kept.',
    instructions,
    ...patch,
  };
}

function instruction(
  adherence: InstructionResult['adherence'],
  quote = 'Run tests first.',
  patch: Partial<InstructionResult> = {},
): InstructionResult {
  return {
    quote,
    reason: REASON,
    adherence,
    evidence: [[1]],
    ...(adherence === 'violated' ? { cause: CAUSE, suggestion: SUGGESTION } : {}),
    ...patch,
  };
}

/** The fields a Skill and a Subagent result share for a problem. */
type ProblemFields = Partial<Pick<SkillResult, 'quote' | 'cause' | 'suggestion' | 'evidence'>>;

/** A problem result's own fields: cause, suggestion and, when given, a quote. */
function problem(quote?: string, patch: ProblemFields = {}): ProblemFields {
  return {
    ...(quote === undefined ? {} : { quote }),
    cause: CAUSE,
    suggestion: SUGGESTION,
    ...patch,
  };
}

function occurrence(sessionId: string, patch: Partial<Occurrence> = {}): Occurrence {
  return {
    sessionId,
    labels: ['used_as_needed', 'not_followed'],
    reason: REASON,
    evidence: [[1]],
    cause: CAUSE,
    suggestion: SUGGESTION,
    ...patch,
  };
}

function summary(name: string, patch: Partial<ObjectSummary> = {}): ObjectSummary {
  return {
    name,
    sessions: 1,
    invocation: {},
    execution: {},
    graderFailed: 0,
    problems: [],
    ...patch,
  };
}

function skillOf(report: Report, name: string): ObjectSummary | undefined {
  return report.skills.find((s) => s.name === name);
}

function subagentOf(report: Report, name: string): ObjectSummary | undefined {
  return report.subagents.find((s) => s.name === name);
}

function ruleFileOf(report: Report, path: string): RuleFileSummary | undefined {
  return report.ruleFiles.find((r) => r.path === path);
}

describe('merging and problems', () => {
  it('T7.1 merges a Skill by name across Sessions and counts every result', () => {
    const report = buildReport([
      graded('s-1', [skill('alpha', 'used_as_needed', 'followed')]),
      graded('s-2', [skill('alpha', 'not_relevant'), skill('beta', 'not_relevant')]),
    ]);

    expect(report.skills).toEqual([
      summary('alpha', {
        sessions: 2,
        invocation: { used_as_needed: 1, not_relevant: 1 },
        execution: { followed: 1 },
      }),
      summary('beta', { invocation: { not_relevant: 1 }, execution: {} }),
    ]);
  });

  it('T7.2 keeps a Skill and a Subagent of the same name apart', () => {
    const report = buildReport([
      graded('s-1', [skill('foo', 'used_as_needed', 'followed'), subagent('foo', 'not_relevant')]),
    ]);

    expect(report.skills).toEqual([
      summary('foo', { invocation: { used_as_needed: 1 }, execution: { followed: 1 } }),
    ]);
    expect(report.subagents).toEqual([summary('foo', { invocation: { not_relevant: 1 } })]);
  });

  it('T7.3 merges a Rule File by path across different contentHash values', () => {
    const report = buildReport([
      graded('s-1', [
        ruleFile(CLAUDE_MD, [instruction('followed', 'Use pnpm.'), instruction('violated')], {
          target: { kind: 'rule_file', path: CLAUDE_MD, contentHash: HASH_A },
        }),
      ]),
      graded('s-2', [
        ruleFile(CLAUDE_MD, [instruction('followed', 'Use pnpm.'), instruction('violated')], {
          target: { kind: 'rule_file', path: CLAUDE_MD, contentHash: HASH_B },
        }),
      ]),
    ]);

    expect(report.ruleFiles).toEqual([
      {
        path: CLAUDE_MD,
        sessions: 2,
        adherence: { followed: 2, violated: 2 },
        graderFailed: 0,
        problems: [
          {
            quote: 'Run tests first.',
            occurrences: [
              occurrence('s-1', { labels: ['violated'] }),
              occurrence('s-2', { labels: ['violated'] }),
            ],
          },
        ],
      },
    ]);
    expect(JSON.stringify(report)).not.toContain('contentHash');
  });

  it('T7.4 merges the same quote in two Sessions into one problem with two occurrences', () => {
    const quote = 'Write the test first.';
    const report = buildReport([
      graded('s-1', [
        skill('alpha', 'used_as_needed', 'not_followed', problem(quote, { evidence: [[3]] })),
      ]),
      graded('s-2', [
        skill('alpha', 'used_as_needed', 'not_followed', problem(quote, { evidence: [[14, 3]] })),
      ]),
    ]);

    expect(skillOf(report, 'alpha')?.problems).toEqual([
      {
        quote,
        occurrences: [
          occurrence('s-1', { evidence: [[3]] }),
          occurrence('s-2', { evidence: [[14, 3]] }),
        ],
      },
    ]);
  });

  it('T7.5 keeps different quotes as different problems', () => {
    const report = buildReport([
      graded('s-1', [skill('alpha', 'used_as_needed', 'not_followed', problem('Q-one'))]),
      graded('s-2', [skill('alpha', 'used_as_needed', 'not_followed', problem('Q-two'))]),
    ]);

    expect(skillOf(report, 'alpha')?.problems).toEqual([
      { quote: 'Q-one', occurrences: [occurrence('s-1')] },
      { quote: 'Q-two', occurrences: [occurrence('s-2')] },
    ]);
  });

  it('T7.6 merges problems without a quote into one problem without a quote', () => {
    const report = buildReport([
      graded('s-1', [subagent('helper', 'missed', undefined, problem())]),
      graded('s-2', [subagent('helper', 'used_as_needed', 'done_poorly', problem())]),
      graded('s-3', [subagent('helper', 'unwarranted', 'done_well', problem('Q-h'))]),
    ]);

    const problems = subagentOf(report, 'helper')?.problems ?? [];
    expect(problems).toEqual([
      {
        occurrences: [
          occurrence('s-1', { labels: ['missed'] }),
          occurrence('s-2', { labels: ['used_as_needed', 'done_poorly'] }),
        ],
      },
      { quote: 'Q-h', occurrences: [occurrence('s-3', { labels: ['unwarranted', 'done_well'] })] },
    ]);
    expect(problems[0] && 'quote' in problems[0]).toBe(false);
  });

  it('T7.7 keeps each occurrence with its own cause and suggestion', () => {
    const one = { cause: 'Cause one.', suggestion: { change: 'Change one.', reason: 'Why one.' } };
    const two = { cause: 'Cause two.', suggestion: { change: 'Change two.', reason: 'Why two.' } };
    const report = buildReport([
      graded('s-1', [skill('alpha', 'used_as_needed', 'not_followed', problem('Q', one))]),
      graded('s-2', [skill('alpha', 'used_as_needed', 'not_followed', problem('Q', two))]),
      graded('s-3', [skill('alpha', 'used_as_needed', 'not_followed', problem('Q', one))]),
    ]);

    expect(skillOf(report, 'alpha')?.problems).toEqual([
      {
        quote: 'Q',
        occurrences: [occurrence('s-1', one), occurrence('s-2', two), occurrence('s-3', one)],
      },
    ]);
  });

  it('T7.8 counts problem labels and makes one occurrence of a result with two', () => {
    const report = buildReport([
      graded('s-1', [skill('alpha', 'unwarranted', 'not_followed', problem('Q'))]),
      graded('s-2', [skill('alpha', 'used_as_needed', 'followed')]),
    ]);

    expect(skillOf(report, 'alpha')).toEqual(
      summary('alpha', {
        sessions: 2,
        invocation: { used_as_needed: 1, unwarranted: 1 },
        execution: { followed: 1, not_followed: 1 },
        problems: [
          {
            quote: 'Q',
            occurrences: [occurrence('s-1', { labels: ['unwarranted', 'not_followed'] })],
          },
        ],
      }),
    );
  });

  it('T7.9 makes a problem of every problem label', () => {
    const report = buildReport([
      graded('s-1', [
        skill('s-missed', 'missed', undefined, problem('Q')),
        skill('s-unwarranted', 'unwarranted', 'followed', problem('Q')),
        skill('s-not-followed', 'used_as_needed', 'not_followed', problem('Q')),
        subagent('a-missed', 'missed', undefined, problem('Q')),
        subagent('a-unwarranted', 'unwarranted', 'done_well', problem('Q')),
        subagent('a-done-poorly', 'used_as_needed', 'done_poorly', problem('Q')),
        ruleFile(CLAUDE_MD, [instruction('violated')]),
      ]),
    ]);

    const expected: [ObjectSummary | RuleFileSummary | undefined, string[]][] = [
      [skillOf(report, 's-missed'), ['missed']],
      [skillOf(report, 's-unwarranted'), ['unwarranted', 'followed']],
      [skillOf(report, 's-not-followed'), ['used_as_needed', 'not_followed']],
      [subagentOf(report, 'a-missed'), ['missed']],
      [subagentOf(report, 'a-unwarranted'), ['unwarranted', 'done_well']],
      [subagentOf(report, 'a-done-poorly'), ['used_as_needed', 'done_poorly']],
      [ruleFileOf(report, CLAUDE_MD), ['violated']],
    ];
    for (const [object, labels] of expected) {
      expect(object?.problems).toHaveLength(1);
      expect(object?.problems[0]?.occurrences.map((o) => o.labels)).toEqual([labels]);
    }
  });

  it('T7.10 only counts results without a problem', () => {
    const report = buildReport([
      graded('s-1', [
        skill('alpha', 'used_as_needed', 'followed'),
        subagent('explorer', 'used_as_needed', 'done_well'),
        ruleFile(CLAUDE_MD, [
          instruction('followed', 'Use pnpm.'),
          instruction('not_applicable', 'Write docs in English.', { evidence: [] }),
          instruction('cannot_judge', 'Keep commits small.', {
            evidence: [],
            cannotJudgeCause: 'insufficient_evidence',
          }),
        ]),
      ]),
      graded('s-2', [skill('alpha', 'not_relevant', undefined, { evidence: [] })]),
      graded('s-3', [
        skill('alpha', 'cannot_judge', undefined, {
          evidence: [],
          cannotJudgeCause: 'insufficient_evidence',
        }),
      ]),
      graded('s-4', [
        skill('alpha', 'cannot_judge', 'cannot_judge', {
          reason: GRADER_FAILED_REASON,
          evidence: [],
          cannotJudgeCause: 'grader_failed',
        }),
      ]),
    ]);

    expect(skillOf(report, 'alpha')).toEqual(
      summary('alpha', {
        sessions: 4,
        invocation: { used_as_needed: 1, not_relevant: 1, cannot_judge: 2 },
        execution: { followed: 1, cannot_judge: 1 },
        graderFailed: 1,
      }),
    );
    expect(subagentOf(report, 'explorer')).toEqual(
      summary('explorer', { invocation: { used_as_needed: 1 }, execution: { done_well: 1 } }),
    );
    expect(ruleFileOf(report, CLAUDE_MD)).toEqual({
      path: CLAUDE_MD,
      sessions: 1,
      adherence: { followed: 1, not_applicable: 1, cannot_judge: 1 },
      graderFailed: 0,
      problems: [],
    });
  });

  it('T7.11 ignores a stray quote, cause or suggestion on a result without a problem', () => {
    const report = buildReport([
      graded('s-1', [
        skill('alpha', 'used_as_needed', 'followed', problem('Q')),
        ruleFile(CLAUDE_MD, [
          instruction('followed', 'Use pnpm.', { cause: CAUSE, suggestion: SUGGESTION }),
        ]),
      ]),
    ]);

    expect(skillOf(report, 'alpha')?.problems).toEqual([]);
    expect(ruleFileOf(report, CLAUDE_MD)?.problems).toEqual([]);
  });

  it('T7.12 counts a grader_failed Skill in graderFailed and its labels', () => {
    const report = buildReport([
      graded('s-1', [
        skill('alpha', 'cannot_judge', 'cannot_judge', {
          reason: GRADER_FAILED_REASON,
          evidence: [],
          cannotJudgeCause: 'grader_failed',
        }),
      ]),
      graded('s-2', [
        skill('alpha', 'cannot_judge', 'cannot_judge', {
          evidence: [],
          cannotJudgeCause: 'insufficient_evidence',
        }),
      ]),
    ]);

    expect(skillOf(report, 'alpha')).toEqual(
      summary('alpha', {
        sessions: 2,
        invocation: { cannot_judge: 2 },
        execution: { cannot_judge: 2 },
        graderFailed: 1,
      }),
    );
  });

  it('T7.13 counts a grader_failed Rule File in sessions and graderFailed only', () => {
    const report = buildReport([
      graded('s-1', [
        ruleFile(CLAUDE_MD, [], {
          reason: GRADER_FAILED_REASON,
          cannotJudgeCause: 'grader_failed',
        }),
      ]),
      graded('s-2', [
        ruleFile(CLAUDE_MD, [
          instruction('followed', 'Use pnpm.'),
          instruction('not_applicable', 'Write docs in English.', { evidence: [] }),
        ]),
      ]),
    ]);

    expect(ruleFileOf(report, CLAUDE_MD)).toEqual({
      path: CLAUDE_MD,
      sessions: 2,
      adherence: { followed: 1, not_applicable: 1 },
      graderFailed: 1,
      problems: [],
    });
  });

  it('T7.14 lists skipped Sessions in the conditions only', () => {
    const report = buildReport([
      graded('s-1', [skill('alpha', 'used_as_needed', 'followed')]),
      skipped('k-1', 500001, 400000),
    ]);

    expect(report.conditions.skippedSessions).toStrictEqual([
      { sessionId: 'k-1', reason: 'session_too_long', chars: 500001, limit: 400000 },
    ]);
    expect(report.conditions.gradedSessionIds).toEqual(['s-1']);
    expect(report.skills).toEqual([
      summary('alpha', { invocation: { used_as_needed: 1 }, execution: { followed: 1 } }),
    ]);
    expect(report.subagents).toEqual([]);
    expect(report.ruleFiles).toEqual([]);
  });

  it('T7.15 keeps a MEMORY.md Rule File like any other', () => {
    const report = buildReport([graded('s-1', [ruleFile(MEMORY_MD, [instruction('violated')])])]);

    expect(report.ruleFiles).toEqual([
      {
        path: MEMORY_MD,
        sessions: 1,
        adherence: { violated: 1 },
        graderFailed: 0,
        problems: [
          { quote: 'Run tests first.', occurrences: [occurrence('s-1', { labels: ['violated'] })] },
        ],
      },
    ]);
  });

  it('T7.16 counts a repeated Session ID twice', () => {
    const output = graded('s-1', [skill('alpha', 'used_as_needed', 'not_followed', problem('Q'))]);

    const report = buildReport([output, output]);

    expect(report.conditions.gradedSessionIds).toEqual(['s-1', 's-1']);
    expect(skillOf(report, 'alpha')).toEqual(
      summary('alpha', {
        sessions: 2,
        invocation: { used_as_needed: 2 },
        execution: { not_followed: 2 },
        problems: [{ quote: 'Q', occurrences: [occurrence('s-1'), occurrence('s-1')] }],
      }),
    );
  });

  it('T7.17 shows output from before quote and cause without them', () => {
    const old: Grader = { model: 'sonnet', promptVersion: 'cc1b5928d514' };
    const report = buildReport([
      graded(
        's-1',
        [
          skill('alpha', 'used_as_needed', 'not_followed', { suggestion: SUGGESTION }),
          ruleFile(CLAUDE_MD, [
            {
              quote: 'Run tests first.',
              reason: REASON,
              adherence: 'violated',
              evidence: [[1]],
              suggestion: SUGGESTION,
            },
          ]),
        ],
        old,
      ),
    ]);

    const withoutCause: Occurrence = {
      sessionId: 's-1',
      labels: ['used_as_needed', 'not_followed'],
      reason: REASON,
      evidence: [[1]],
      suggestion: SUGGESTION,
    };
    expect(skillOf(report, 'alpha')?.problems).toStrictEqual([{ occurrences: [withoutCause] }]);
    expect(ruleFileOf(report, CLAUDE_MD)?.problems).toStrictEqual([
      { quote: 'Run tests first.', occurrences: [{ ...withoutCause, labels: ['violated'] }] },
    ]);
  });

  it('T7.18 shows a single graded Session as is', () => {
    const report = buildReport([
      graded('s-1', [
        skill('alpha', 'used_as_needed', 'followed'),
        subagent('explorer', 'not_relevant'),
        ruleFile(CLAUDE_MD, [instruction('followed', 'Use pnpm.')]),
      ]),
    ]);

    expect(report.conditions).toEqual({
      graderModels: ['sonnet'],
      promptVersions: ['v1'],
      gradedSessionIds: ['s-1'],
      gradedSessionCostsUsd: [0],
      skippedSessions: [],
    });
    for (const object of [...report.skills, ...report.subagents, ...report.ruleFiles]) {
      expect(object.sessions).toBe(1);
    }
    expect(report.skills.length + report.subagents.length + report.ruleFiles.length).toBe(3);
  });

  it('T7.19 builds an empty Report from no outputs', () => {
    expect(buildReport([])).toStrictEqual({
      conditions: {
        graderModels: [],
        promptVersions: [],
        gradedSessionIds: [],
        gradedSessionCostsUsd: [],
        skippedSessions: [],
      },
      skills: [],
      subagents: [],
      ruleFiles: [],
    });
  });

  it('T7.31 gives the estimated cost of each graded Session in the order of gradedSessionIds', () => {
    const report = buildReport([
      graded('s-1', [], SONNET_V1, [], 0.3),
      skipped('k-1'),
      graded('s-2', []),
      graded('s-3', [], SONNET_V1, [], 0.12),
    ]);

    expect(report.conditions.gradedSessionIds).toEqual(['s-1', 's-2', 's-3']);
    expect(report.conditions.gradedSessionCostsUsd).toEqual([0.3, 0, 0.12]);
  });

  it('T7.32 keeps the cost of a repeated Session id twice', () => {
    const output = graded('s-1', [], SONNET_V1, [], 0.3);

    const report = buildReport([output, output]);

    expect(report.conditions.gradedSessionCostsUsd).toEqual([0.3, 0.3]);
  });

  it('T7.20 lists distinct Grader models and prompt versions, first seen first', () => {
    const report = buildReport([
      graded('s-1', [], { model: 'sonnet', promptVersion: 'v1' }),
      graded('s-2', [], { model: 'haiku', promptVersion: 'v1' }),
      graded('s-3', [], { model: 'sonnet', promptVersion: 'v2' }),
    ]);

    expect(report.conditions.graderModels).toEqual(['sonnet', 'haiku']);
    expect(report.conditions.promptVersions).toEqual(['v1', 'v2']);
  });
});

describe('counts and ordering', () => {
  it('T7.21 writes count keys in label order, only for labels seen', () => {
    const report = buildReport([
      graded('s-1', [
        skill('alpha', 'cannot_judge', undefined, {
          evidence: [],
          cannotJudgeCause: 'insufficient_evidence',
        }),
        subagent('helper', 'used_as_needed', 'done_poorly', problem('Q')),
        ruleFile(CLAUDE_MD, [
          instruction('cannot_judge', 'Keep commits small.', {
            evidence: [],
            cannotJudgeCause: 'insufficient_evidence',
          }),
          instruction('not_applicable', 'Write docs in English.', { evidence: [] }),
          instruction('violated'),
          instruction('followed', 'Use pnpm.'),
        ]),
      ]),
      graded('s-2', [
        skill('alpha', 'not_relevant', undefined, { evidence: [] }),
        subagent('helper', 'used_as_needed', 'done_well'),
      ]),
      graded('s-3', [skill('alpha', 'missed', undefined, problem('Q'))]),
      graded('s-4', [
        skill('alpha', 'unwarranted', 'cannot_judge', {
          ...problem('Q'),
          cannotJudgeCause: 'insufficient_evidence',
        }),
      ]),
      graded('s-5', [skill('alpha', 'used_as_needed', 'not_followed', problem('Q'))]),
      graded('s-6', [skill('alpha', 'used_as_needed', 'followed')]),
    ]);

    const alpha = skillOf(report, 'alpha');
    expect(Object.keys(alpha?.invocation ?? {})).toEqual([
      'used_as_needed',
      'unwarranted',
      'missed',
      'not_relevant',
      'cannot_judge',
    ]);
    expect(Object.keys(alpha?.execution ?? {})).toEqual([
      'followed',
      'not_followed',
      'cannot_judge',
    ]);
    expect(Object.keys(ruleFileOf(report, CLAUDE_MD)?.adherence ?? {})).toEqual([
      'followed',
      'violated',
      'not_applicable',
      'cannot_judge',
    ]);
    const helper = subagentOf(report, 'helper');
    expect(Object.keys(helper?.execution ?? {})).toEqual(['done_well', 'done_poorly']);
    expect(helper?.invocation).toStrictEqual({ used_as_needed: 2 });
    expect(helper && 'cannot_judge' in helper.execution).toBe(false);
  });

  it('T7.22 lists graded and skipped Sessions in input order, repeats kept', () => {
    const report = buildReport([
      graded('s-2', []),
      skipped('k-1'),
      graded('s-1', []),
      skipped('k-0'),
      graded('s-2', []),
    ]);

    expect(report.conditions.gradedSessionIds).toEqual(['s-2', 's-1', 's-2']);
    expect(report.conditions.skippedSessions.map((s) => s.sessionId)).toEqual(['k-1', 'k-0']);
  });

  /** One graded Session per object; the ones named in T7.23 with a problem get one. */
  function orderingOutputs(): GradeOutput[] {
    const alone = (result: EvaluationResult, id: string) => graded(id, [result]);
    return [
      alone(skill('b-tool', 'used_as_needed', 'not_followed', problem('Q')), 's-1'),
      alone(skill('C-tool', 'missed', undefined, problem('Q')), 's-2'),
      alone(skill('a-tool', 'used_as_needed', 'followed'), 's-3'),
      alone(skill('Z-tool', 'not_relevant', undefined, { evidence: [] }), 's-4'),
      alone(subagent('reviewer', 'missed', undefined, problem('Q')), 's-5'),
      alone(subagent('explorer', 'used_as_needed', 'done_poorly', problem('Q')), 's-6'),
      alone(subagent('Explore', 'used_as_needed', 'done_well'), 's-7'),
      alone(ruleFile('/repo/B.md', [instruction('violated')]), 's-8'),
      alone(ruleFile('/repo/a.md', [instruction('violated')]), 's-9'),
      alone(ruleFile('/repo/b.md', [instruction('followed')]), 's-10'),
    ];
  }

  function objectOrder(report: Report) {
    return {
      skills: report.skills.map((s) => s.name),
      subagents: report.subagents.map((s) => s.name),
      ruleFiles: report.ruleFiles.map((r) => r.path),
    };
  }

  const EXPECTED_ORDER = {
    skills: ['C-tool', 'b-tool', 'Z-tool', 'a-tool'],
    subagents: ['explorer', 'reviewer', 'Explore'],
    ruleFiles: ['/repo/B.md', '/repo/a.md', '/repo/b.md'],
  };

  it('T7.23 puts objects with a problem first, each group in code-unit order', () => {
    expect(objectOrder(buildReport(orderingOutputs()))).toEqual(EXPECTED_ORDER);
  });

  it('T7.24 orders objects the same whatever the input order', () => {
    const outputs = orderingOutputs();
    const shuffled = [3, 8, 0, 6, 9, 1, 5, 2, 7, 4].map((i) => outputs[i] as GradeOutput);

    expect(objectOrder(buildReport([...outputs].reverse()))).toEqual(EXPECTED_ORDER);
    expect(objectOrder(buildReport(shuffled))).toEqual(EXPECTED_ORDER);
  });

  it('T7.25 lists problems first seen first', () => {
    const report = buildReport([
      graded('s-1', [
        skill('alpha', 'used_as_needed', 'not_followed', problem()),
        ruleFile(CLAUDE_MD, [
          instruction('violated', 'Rule B.'),
          instruction('violated', 'Rule A.'),
        ]),
      ]),
      graded('s-2', [skill('alpha', 'used_as_needed', 'not_followed', problem('Q-two'))]),
      graded('s-3', [skill('alpha', 'used_as_needed', 'not_followed', problem('Q-one'))]),
      graded('s-4', [skill('alpha', 'used_as_needed', 'not_followed', problem('Q-two'))]),
    ]);

    const problems = skillOf(report, 'alpha')?.problems ?? [];
    expect(problems.map((p) => p.quote)).toEqual([undefined, 'Q-two', 'Q-one']);
    expect(problems.map((p) => p.occurrences.map((o) => o.sessionId))).toEqual([
      ['s-1'],
      ['s-2', 's-4'],
      ['s-3'],
    ]);
    expect(ruleFileOf(report, CLAUDE_MD)?.problems.map((p) => p.quote)).toEqual([
      'Rule B.',
      'Rule A.',
    ]);
  });

  it('T7.26 lists occurrences in input order', () => {
    const output = (id: string) =>
      graded(id, [skill('alpha', 'used_as_needed', 'not_followed', problem('Q'))]);

    const report = buildReport([output('s-3'), output('s-1'), output('s-2')]);

    expect(skillOf(report, 'alpha')?.problems[0]?.occurrences.map((o) => o.sessionId)).toEqual([
      's-3',
      's-1',
      's-2',
    ]);
  });
});

describe('failure details', () => {
  /** A grader_failed Skill result; with a failure detail when one is given. */
  function failedSkill(name: string, failure?: string): SkillResult {
    return skill(name, 'cannot_judge', 'cannot_judge', {
      reason: GRADER_FAILED_REASON,
      evidence: [],
      cannotJudgeCause: 'grader_failed',
      ...(failure === undefined ? {} : { failure }),
    });
  }

  it('T7.29 lists the failure of each grader_failed result with its Session ID, in input order', () => {
    const report = buildReport([
      graded('s-1', [
        failedSkill('alpha', 'model call failed'),
        subagent('helper', 'cannot_judge', 'cannot_judge', {
          reason: GRADER_FAILED_REASON,
          evidence: [],
          cannotJudgeCause: 'grader_failed',
          failure: 'execution: not an allowed label',
        }),
        ruleFile(CLAUDE_MD, [], {
          reason: GRADER_FAILED_REASON,
          cannotJudgeCause: 'grader_failed',
          failure: 'instructions[0].quote: whitespace only',
        }),
      ]),
      graded('s-2', [failedSkill('alpha', 'evidence: empty')]),
    ]);

    expect(skillOf(report, 'alpha')).toEqual(
      summary('alpha', {
        sessions: 2,
        invocation: { cannot_judge: 2 },
        execution: { cannot_judge: 2 },
        graderFailed: 2,
        failures: [
          { sessionId: 's-1', failure: 'model call failed' },
          { sessionId: 's-2', failure: 'evidence: empty' },
        ],
      }),
    );
    expect(subagentOf(report, 'helper')?.failures).toEqual([
      { sessionId: 's-1', failure: 'execution: not an allowed label' },
    ]);
    expect(ruleFileOf(report, CLAUDE_MD)).toEqual({
      path: CLAUDE_MD,
      sessions: 1,
      adherence: {},
      graderFailed: 1,
      failures: [{ sessionId: 's-1', failure: 'instructions[0].quote: whitespace only' }],
      problems: [],
    });
    expect(JSON.parse(JSON.stringify(report))).toStrictEqual(report);
  });

  it('T7.30 counts a grader_failed result without a failure but lists only those with one', () => {
    const report = buildReport([
      graded('s-1', [
        failedSkill('alpha'),
        failedSkill('beta'),
        skill('gamma', 'cannot_judge', 'cannot_judge', {
          evidence: [],
          cannotJudgeCause: 'insufficient_evidence',
        }),
        skill('delta', 'used_as_needed', 'followed'),
      ]),
      graded('s-2', [failedSkill('beta', 'model call failed')]),
    ]);

    expect(skillOf(report, 'alpha')?.graderFailed).toBe(1);
    expect(skillOf(report, 'beta')?.graderFailed).toBe(2);
    expect(skillOf(report, 'beta')?.failures).toEqual([
      { sessionId: 's-2', failure: 'model call failed' },
    ]);
    for (const name of ['alpha', 'gamma', 'delta']) {
      const found = skillOf(report, name);
      expect(found && 'failures' in found, name).toBe(false);
    }
  });
});

describe('shape', () => {
  it('T7.27 survives a JSON round trip unchanged', () => {
    const report = buildReport([
      graded('s-1', [
        skill('alpha', 'used_as_needed', 'not_followed', problem('Q')),
        skill('beta', 'missed', undefined, { suggestion: SUGGESTION }),
        skill('gamma', 'unwarranted', 'followed'),
        subagent('helper', 'used_as_needed', 'done_poorly', problem()),
        ruleFile(CLAUDE_MD, [
          instruction('violated'),
          { quote: 'Rule B.', reason: REASON, adherence: 'violated', evidence: [[2]] },
        ]),
      ]),
      skipped('k-1'),
    ]);

    expect(JSON.parse(JSON.stringify(report))).toStrictEqual(report);
  });

  it('T7.28 shows no token usage and no contentHash', () => {
    const usage: ModelUsage[] = [
      { model: 'usage-marker-model', input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
    ];
    const report = buildReport([
      graded(
        's-1',
        [
          ruleFile(CLAUDE_MD, [instruction('violated')], {
            target: { kind: 'rule_file', path: CLAUDE_MD, contentHash: 'hash-marker-0f3c' },
          }),
        ],
        SONNET_V1,
        usage,
      ),
    ]);

    const json = JSON.stringify(report);
    for (const marker of ['usage', 'contentHash', 'usage-marker-model', 'hash-marker-0f3c']) {
      expect(json).not.toContain(marker);
    }
  });
});
