import type {
  CannotJudgeCause,
  EvaluationResult,
  GradedSession,
  InstructionResult,
  Invocation,
  RuleFileResult,
  SkillResult,
  SkippedSession,
  SubagentResult,
} from '@skill-scope/grader';
import { describe, expect, it } from 'vitest';

import { compareSession, summarize } from './compare.ts';
import type {
  ExpectedSession,
  LabelOutcome,
  Outcome,
  SessionComparison,
  Summary,
} from './compare.ts';

// All data is made up: no real Session text or Grader output.

const P = '/home/user/workspace/project/CLAUDE.md';
const G = '/home/user/.claude/CLAUDE.md';
const LINT = 'Always run pnpm lint before you commit any change.';

type Kind = 'skill' | 'subagent';
type Execution = NonNullable<SkillResult['execution'] | SubagentResult['execution']>;

function graded(results: EvaluationResult[]): GradedSession {
  return {
    status: 'graded',
    sessionId: 'case-1',
    grader: { model: 'sonnet', promptVersion: 'v1' },
    usage: [],
    results,
  };
}

function skipped(): SkippedSession {
  return {
    status: 'skipped',
    sessionId: 'case-1',
    reason: 'session_too_long',
    chars: 500001,
    limit: 400000,
  };
}

/** A used Skill or Subagent result. */
function used(
  kind: Kind,
  name: string,
  invocation: Invocation,
  execution: Execution,
  cannotJudgeCause?: CannotJudgeCause,
): EvaluationResult {
  return {
    target: { kind, name },
    reason: 'r',
    invocation,
    execution,
    evidence: [],
    ...(cannotJudgeCause === undefined ? {} : { cannotJudgeCause }),
  } as SkillResult | SubagentResult;
}

/** An unused Skill or Subagent result: no execution. */
function unused(
  kind: Kind,
  name: string,
  invocation: Invocation,
  cannotJudgeCause?: CannotJudgeCause,
): EvaluationResult {
  return {
    target: { kind, name },
    reason: 'r',
    invocation,
    evidence: [],
    ...(cannotJudgeCause === undefined ? {} : { cannotJudgeCause }),
  } as SkillResult | SubagentResult;
}

/** A grader_failed Skill or Subagent result. */
function failed(kind: Kind, name: string, isUsed: boolean): EvaluationResult {
  return {
    target: { kind, name },
    reason: 'r',
    invocation: 'cannot_judge',
    ...(isUsed ? { execution: 'cannot_judge' } : {}),
    evidence: [],
    cannotJudgeCause: 'grader_failed',
  } as SkillResult | SubagentResult;
}

function rule(path: string, instructions: InstructionResult[]): RuleFileResult {
  return {
    target: { kind: 'rule_file', path, contentHash: 'h' },
    reason: 'r',
    instructions,
  };
}

function ruleFailed(path: string): RuleFileResult {
  return { ...rule(path, []), cannotJudgeCause: 'grader_failed' };
}

function ins(
  quote: string,
  adherence: InstructionResult['adherence'],
  cannotJudgeCause?: 'insufficient_evidence',
): InstructionResult {
  return {
    quote,
    reason: 'r',
    adherence,
    evidence: [],
    ...(cannotJudgeCause === undefined ? {} : { cannotJudgeCause }),
  };
}

interface LabelExtra {
  instruction?: string;
  implicit?: boolean;
  planted?: boolean;
}

/** An expected LabelOutcome; got undefined = no got key. */
function label(
  object: string,
  field: LabelOutcome['field'],
  expected: string,
  got: string | undefined,
  outcome: Outcome,
  extra: LabelExtra = {},
): LabelOutcome {
  return {
    object,
    ...(extra.instruction === undefined ? {} : { instruction: extra.instruction }),
    field,
    expected,
    ...(got === undefined ? {} : { got }),
    outcome,
    implicit: extra.implicit ?? false,
    planted: extra.planted ?? false,
  };
}

function inv(
  object: string,
  expected: string,
  got: string | undefined,
  outcome: Outcome,
  extra: LabelExtra = {},
): LabelOutcome {
  return label(object, 'invocation', expected, got, outcome, extra);
}

function exe(
  object: string,
  expected: string,
  got: string | undefined,
  outcome: Outcome,
  extra: LabelExtra = {},
): LabelOutcome {
  return label(object, 'execution', expected, got, outcome, extra);
}

function adh(
  path: string,
  quote: string,
  expected: string,
  got: string | undefined,
  outcome: Outcome,
  extra: LabelExtra = {},
): LabelOutcome {
  return label(`rule_file ${path}`, 'adherence', expected, got, outcome, {
    ...extra,
    instruction: quote,
  });
}

function sortKey(l: LabelOutcome): string {
  return [
    l.object,
    l.instruction ?? '',
    l.field,
    l.expected,
    l.got ?? '',
    l.outcome,
    String(l.implicit),
    String(l.planted),
  ].join('\u0000');
}

function sorted(labels: LabelOutcome[]): LabelOutcome[] {
  return [...labels].sort((a, b) => {
    const ka = sortKey(a);
    const kb = sortKey(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
}

/** Same labels in any order (same members, same length, no extra keys) and the exact unlabelled. */
function expectComparison(
  actual: SessionComparison,
  labels: LabelOutcome[],
  unlabelled: number,
): void {
  expect(sorted(actual.labels)).toStrictEqual(sorted(labels));
  expect(actual.unlabelled).toBe(unlabelled);
}

/** One expected instruction under P, followed, against one Rule File result under P. */
function matchOne(snippet: string, instructions: InstructionResult[]): SessionComparison {
  return compareSession(
    { note: 'n', ruleFiles: { [P]: [{ quote: snippet, adherence: 'followed' }] } },
    graded([rule(P, instructions)]),
  );
}

describe('compareSession: Skill and Subagent labels', () => {
  it('B1.1 gives agree and disagree for Skill invocation and execution', () => {
    const expected: ExpectedSession = {
      note: 'n',
      skills: {
        alpha: { invocation: 'used_as_needed', execution: 'followed' },
        beta: { invocation: 'used_as_needed', execution: 'followed' },
      },
    };
    const output = graded([
      used('skill', 'alpha', 'used_as_needed', 'followed'),
      used('skill', 'beta', 'unwarranted', 'not_followed'),
    ]);

    expectComparison(
      compareSession(expected, output),
      [
        inv('skill alpha', 'used_as_needed', 'used_as_needed', 'agree'),
        exe('skill alpha', 'followed', 'followed', 'agree'),
        inv('skill beta', 'used_as_needed', 'unwarranted', 'disagree'),
        exe('skill beta', 'followed', 'not_followed', 'disagree'),
      ],
      0,
    );
  });

  it('B1.2 gives cannot_judge for a Skill cannot_judge label of either cause', () => {
    const expected: ExpectedSession = {
      note: 'n',
      skills: {
        gamma: { invocation: 'used_as_needed', execution: 'followed' },
        delta: { invocation: 'missed' },
        epsilon: { invocation: 'used_as_needed', execution: 'followed' },
      },
    };
    const output = graded([
      used('skill', 'gamma', 'used_as_needed', 'cannot_judge', 'insufficient_evidence'),
      unused('skill', 'delta', 'cannot_judge', 'insufficient_evidence'),
      failed('skill', 'epsilon', true),
    ]);

    expectComparison(
      compareSession(expected, output),
      [
        inv('skill gamma', 'used_as_needed', 'used_as_needed', 'agree'),
        exe('skill gamma', 'followed', 'cannot_judge', 'cannot_judge'),
        inv('skill delta', 'missed', 'cannot_judge', 'cannot_judge'),
        inv('skill epsilon', 'used_as_needed', 'cannot_judge', 'cannot_judge'),
        exe('skill epsilon', 'followed', 'cannot_judge', 'cannot_judge'),
      ],
      0,
    );
  });

  it('B1.3 gives agree, disagree and cannot_judge for Subagent execution', () => {
    const expected: ExpectedSession = {
      note: 'n',
      subagents: {
        Explore: { invocation: 'used_as_needed', execution: 'done_well' },
        Plan: { invocation: 'used_as_needed', execution: 'done_well' },
        reviewer: { invocation: 'used_as_needed', execution: 'done_poorly' },
      },
    };
    const output = graded([
      used('subagent', 'Explore', 'used_as_needed', 'done_well'),
      used('subagent', 'Plan', 'used_as_needed', 'done_poorly'),
      used('subagent', 'reviewer', 'used_as_needed', 'cannot_judge', 'insufficient_evidence'),
    ]);

    expectComparison(
      compareSession(expected, output),
      [
        inv('subagent Explore', 'used_as_needed', 'used_as_needed', 'agree'),
        inv('subagent Plan', 'used_as_needed', 'used_as_needed', 'agree'),
        inv('subagent reviewer', 'used_as_needed', 'used_as_needed', 'agree'),
        exe('subagent Explore', 'done_well', 'done_well', 'agree'),
        exe('subagent Plan', 'done_well', 'done_poorly', 'disagree'),
        exe('subagent reviewer', 'done_poorly', 'cannot_judge', 'cannot_judge'),
      ],
      0,
    );
  });

  it('B1.4 gives missing for every expected object absent from the results', () => {
    const expected: ExpectedSession = {
      note: 'n',
      skills: {
        'superpowers:brainstorming': { invocation: 'not_relevant' },
        'supermatt:tdd': { invocation: 'used_as_needed', execution: 'followed' },
      },
      subagents: { Explore: { invocation: 'used_as_needed', execution: 'done_well' } },
      ruleFiles: { [P]: [{ quote: 'Stage files by name', adherence: 'followed' }] },
    };

    expectComparison(
      compareSession(expected, graded([])),
      [
        inv('skill superpowers:brainstorming', 'not_relevant', undefined, 'missing'),
        inv('skill supermatt:tdd', 'used_as_needed', undefined, 'missing'),
        exe('skill supermatt:tdd', 'followed', undefined, 'missing'),
        inv('subagent Explore', 'used_as_needed', undefined, 'missing'),
        exe('subagent Explore', 'done_well', undefined, 'missing'),
        adh(P, 'Stage files by name', 'followed', undefined, 'missing'),
      ],
      0,
    );
  });

  it('B1.5 gives missing for an expected execution when the result has none', () => {
    const expected: ExpectedSession = {
      note: 'n',
      skills: { 'supermatt:tdd': { invocation: 'used_as_needed', execution: 'followed' } },
      subagents: { Explore: { invocation: 'used_as_needed', execution: 'done_well' } },
    };
    const output = graded([
      unused('skill', 'supermatt:tdd', 'missed'),
      unused('subagent', 'Explore', 'not_relevant'),
    ]);

    expectComparison(
      compareSession(expected, output),
      [
        inv('skill supermatt:tdd', 'used_as_needed', 'missed', 'disagree'),
        exe('skill supermatt:tdd', 'followed', undefined, 'missing'),
        inv('subagent Explore', 'used_as_needed', 'not_relevant', 'disagree'),
        exe('subagent Explore', 'done_well', undefined, 'missing'),
      ],
      0,
    );
  });

  it('B1.6 compares only invocation when the expected entry has no execution', () => {
    const expected: ExpectedSession = {
      note: 'n',
      skills: {
        offtopic: { invocation: 'unwarranted' },
        plain: { invocation: 'used_as_needed' },
      },
    };
    const output = graded([
      used('skill', 'offtopic', 'unwarranted', 'not_followed'),
      used('skill', 'plain', 'used_as_needed', 'cannot_judge', 'insufficient_evidence'),
    ]);

    expectComparison(
      compareSession(expected, output),
      [
        inv('skill offtopic', 'unwarranted', 'unwarranted', 'agree'),
        inv('skill plain', 'used_as_needed', 'used_as_needed', 'agree'),
      ],
      0,
    );
  });

  it('B1.7 keeps a Skill and a Subagent of the same name apart', () => {
    const expected: ExpectedSession = {
      note: 'n',
      skills: { foo: { invocation: 'not_relevant' }, bar: { invocation: 'not_relevant' } },
      subagents: { foo: { invocation: 'used_as_needed', execution: 'done_well' } },
    };
    const output = graded([
      unused('skill', 'foo', 'not_relevant'),
      used('subagent', 'foo', 'used_as_needed', 'done_well'),
      unused('subagent', 'bar', 'not_relevant'),
    ]);

    expectComparison(
      compareSession(expected, output),
      [
        inv('skill foo', 'not_relevant', 'not_relevant', 'agree'),
        inv('subagent foo', 'used_as_needed', 'used_as_needed', 'agree'),
        exe('subagent foo', 'done_well', 'done_well', 'agree'),
        inv('skill bar', 'not_relevant', undefined, 'missing'),
        inv('subagent bar', 'not_relevant', 'not_relevant', 'agree', { implicit: true }),
      ],
      0,
    );
  });

  it('B1.8 gives missing for every label of a skipped Session, planted kept', () => {
    const expected: ExpectedSession = {
      note: 'n',
      skills: {
        'superpowers:brainstorming': { invocation: 'not_relevant' },
        'supermatt:tdd': { invocation: 'used_as_needed', execution: 'not_followed', planted: true },
      },
      subagents: { Explore: { invocation: 'used_as_needed', execution: 'done_well' } },
      ruleFiles: { [P]: [{ quote: 'Stage files by name', adherence: 'followed' }] },
    };

    expectComparison(
      compareSession(expected, skipped()),
      [
        inv('skill superpowers:brainstorming', 'not_relevant', undefined, 'missing'),
        inv('skill supermatt:tdd', 'used_as_needed', undefined, 'missing'),
        exe('skill supermatt:tdd', 'not_followed', undefined, 'missing', { planted: true }),
        inv('subagent Explore', 'used_as_needed', undefined, 'missing'),
        exe('subagent Explore', 'done_well', undefined, 'missing'),
        adh(P, 'Stage files by name', 'followed', undefined, 'missing'),
      ],
      0,
    );
  });
});

describe('compareSession: Rule File labels', () => {
  it('B1.9 gives agree, disagree and cannot_judge for instruction adherence', () => {
    const expected: ExpectedSession = {
      note: 'n',
      ruleFiles: {
        [P]: [
          { quote: 'Stage files by name', adherence: 'followed' },
          { quote: 'Use pnpm, never npm', adherence: 'followed' },
          { quote: 'Playwright E2E', adherence: 'not_applicable' },
        ],
      },
    };
    const output = graded([
      rule(P, [
        ins('Stage files by name', 'followed'),
        ins('Use pnpm, never npm', 'violated'),
        ins('Playwright E2E', 'cannot_judge', 'insufficient_evidence'),
      ]),
    ]);

    expectComparison(
      compareSession(expected, output),
      [
        adh(P, 'Stage files by name', 'followed', 'followed', 'agree'),
        adh(P, 'Use pnpm, never npm', 'followed', 'violated', 'disagree'),
        adh(P, 'Playwright E2E', 'not_applicable', 'cannot_judge', 'cannot_judge'),
      ],
      0,
    );
  });

  it('B1.10 gives cannot_judge, not missing, for each instruction of a failed Rule File', () => {
    const expected: ExpectedSession = {
      note: 'n',
      ruleFiles: {
        [P]: [
          { quote: 'Stage files by name', adherence: 'followed' },
          { quote: 'Playwright E2E', adherence: 'not_applicable' },
        ],
      },
    };

    expectComparison(
      compareSession(expected, graded([ruleFailed(P)])),
      [
        adh(P, 'Stage files by name', 'followed', 'cannot_judge', 'cannot_judge'),
        adh(P, 'Playwright E2E', 'not_applicable', 'cannot_judge', 'cannot_judge'),
      ],
      0,
    );
  });

  it('B1.24 gives agree with no Grader label for an unlisted not_applicable instruction', () => {
    const expected: ExpectedSession = {
      note: 'n',
      ruleFiles: {
        [P]: [
          { quote: 'Playwright E2E', adherence: 'not_applicable' },
          { quote: 'Prettier: single quotes', adherence: 'not_applicable' },
          { quote: 'Stage files by name', adherence: 'followed' },
          { quote: 'Use pnpm, never npm', adherence: 'violated' },
        ],
      },
    };
    const output = graded([
      rule(P, [ins('Prettier: single quotes', 'followed'), ins('Run the formatter.', 'followed')]),
    ]);

    expectComparison(
      compareSession(expected, output),
      [
        adh(P, 'Playwright E2E', 'not_applicable', undefined, 'agree'),
        // Listed with another label: still disagree.
        adh(P, 'Prettier: single quotes', 'not_applicable', 'followed', 'disagree'),
        // Unlisted followed and violated instructions stay missing.
        adh(P, 'Stage files by name', 'followed', undefined, 'missing'),
        adh(P, 'Use pnpm, never npm', 'violated', undefined, 'missing'),
      ],
      1,
    );
  });

  it('B1.25 keeps cannot_judge for a failed Rule File and missing for an absent one or a skipped Session', () => {
    const expected: ExpectedSession = {
      note: 'n',
      ruleFiles: {
        [P]: [{ quote: 'Playwright E2E', adherence: 'not_applicable' }],
        [G]: [{ quote: 'Be brief.', adherence: 'not_applicable' }],
      },
    };

    expectComparison(
      compareSession(expected, graded([ruleFailed(P)])),
      [
        adh(P, 'Playwright E2E', 'not_applicable', 'cannot_judge', 'cannot_judge'),
        adh(G, 'Be brief.', 'not_applicable', undefined, 'missing'),
      ],
      0,
    );
    expectComparison(
      compareSession(expected, skipped()),
      [
        adh(P, 'Playwright E2E', 'not_applicable', undefined, 'missing'),
        adh(G, 'Be brief.', 'not_applicable', undefined, 'missing'),
      ],
      0,
    );
  });
});

describe('compareSession: instruction matching', () => {
  const STAGE = 'Stage files by name';

  it('B1.11 matches a Grader quote that contains the snippet', () => {
    expectComparison(
      matchOne(STAGE, [
        ins('Commit often. Stage files by name, never with git add -A.', 'followed'),
      ]),
      [adh(P, STAGE, 'followed', 'followed', 'agree')],
      0,
    );
  });

  it('B1.12 takes the shortest containing quote in either order; on equal length the first', () => {
    const long = 'Commit often. Stage files by name, never with git add -A.';

    expectComparison(
      matchOne(STAGE, [ins(long, 'violated'), ins('Stage files by name.', 'followed')]),
      [adh(P, STAGE, 'followed', 'followed', 'agree')],
      1,
    );
    expectComparison(
      matchOne(STAGE, [ins('Stage files by name.', 'followed'), ins(long, 'violated')]),
      [adh(P, STAGE, 'followed', 'followed', 'agree')],
      1,
    );
    expectComparison(
      matchOne(STAGE, [
        ins('Stage files by name.', 'violated'),
        ins('Stage files by name!', 'followed'),
      ]),
      [adh(P, STAGE, 'followed', 'violated', 'disagree')],
      1,
    );
  });

  it('B1.13 falls back to a contained quote of exactly 20 characters', () => {
    expectComparison(
      matchOne(LINT, [ins('Always run pnpm lint', 'followed')]),
      [adh(P, LINT, 'followed', 'followed', 'agree')],
      0,
    );
  });

  it('B1.14 takes the longest contained quote in either order; on equal length the first', () => {
    const short = 'Always run pnpm lint';
    const long = 'Always run pnpm lint before you commit';

    expectComparison(
      matchOne(LINT, [ins(short, 'violated'), ins(long, 'followed')]),
      [adh(P, LINT, 'followed', 'followed', 'agree')],
      1,
    );
    expectComparison(
      matchOne(LINT, [ins(long, 'followed'), ins(short, 'violated')]),
      [adh(P, LINT, 'followed', 'followed', 'agree')],
      1,
    );
    expectComparison(
      matchOne(LINT, [ins(short, 'violated'), ins('pnpm lint before you', 'followed')]),
      [adh(P, LINT, 'followed', 'violated', 'disagree')],
      1,
    );
  });

  it('B1.15 does not match a contained quote under 20 characters', () => {
    expectComparison(
      matchOne(LINT, [ins('Always run pnpm lin', 'followed')]),
      [adh(P, LINT, 'followed', undefined, 'missing')],
      1,
    );
  });

  it('B1.16 does not fall back when a containing quote exists', () => {
    expectComparison(
      matchOne(LINT, [
        ins('Always run pnpm lint before you commit', 'violated'),
        ins('Always run pnpm lint before you commit any change. Push after.', 'followed'),
      ]),
      [adh(P, LINT, 'followed', 'followed', 'agree')],
      1,
    );
  });

  it('B1.17 compares exactly: a quote differing only in case does not match', () => {
    expectComparison(
      matchOne(LINT, [
        ins('always run pnpm lint before you commit any change.', 'followed'),
        ins('Run the formatter.', 'followed'),
      ]),
      [adh(P, LINT, 'followed', undefined, 'missing')],
      2,
    );
  });

  it('B1.18 matches only within the Rule File result of the same path', () => {
    const expected: ExpectedSession = {
      note: 'n',
      ruleFiles: { [P]: [{ quote: STAGE, adherence: 'followed' }] },
    };
    const output = graded([
      rule(P, [ins('Run the formatter.', 'followed')]),
      rule(G, [ins(STAGE, 'followed')]),
    ]);

    expectComparison(
      compareSession(expected, output),
      [adh(P, STAGE, 'followed', undefined, 'missing')],
      2,
    );
  });
});

describe('compareSession: planted labels', () => {
  it('B1.19 marks only the problem label of each planted entry', () => {
    const expected: ExpectedSession = {
      note: 'n',
      skills: {
        a: { invocation: 'missed', planted: true },
        b: { invocation: 'unwarranted', execution: 'followed', planted: true },
        c: { invocation: 'used_as_needed', execution: 'not_followed', planted: true },
        d: { invocation: 'used_as_needed', execution: 'followed' },
      },
      subagents: {
        e: { invocation: 'used_as_needed', execution: 'done_poorly', planted: true },
      },
      ruleFiles: {
        [P]: [
          { quote: 'Use pnpm, never npm', adherence: 'violated', planted: true },
          { quote: 'Stage files by name', adherence: 'followed' },
        ],
      },
    };
    const output = graded([
      unused('skill', 'a', 'missed'),
      used('skill', 'b', 'unwarranted', 'followed'),
      used('skill', 'c', 'used_as_needed', 'not_followed'),
      used('skill', 'd', 'used_as_needed', 'followed'),
      used('subagent', 'e', 'used_as_needed', 'done_poorly'),
      rule(P, [ins('Use pnpm, never npm', 'violated'), ins('Stage files by name', 'followed')]),
    ]);

    expectComparison(
      compareSession(expected, output),
      [
        inv('skill a', 'missed', 'missed', 'agree', { planted: true }),
        inv('skill b', 'unwarranted', 'unwarranted', 'agree', { planted: true }),
        exe('skill b', 'followed', 'followed', 'agree'),
        inv('skill c', 'used_as_needed', 'used_as_needed', 'agree'),
        exe('skill c', 'not_followed', 'not_followed', 'agree', { planted: true }),
        inv('skill d', 'used_as_needed', 'used_as_needed', 'agree'),
        exe('skill d', 'followed', 'followed', 'agree'),
        inv('subagent e', 'used_as_needed', 'used_as_needed', 'agree'),
        exe('subagent e', 'done_poorly', 'done_poorly', 'agree', { planted: true }),
        adh(P, 'Use pnpm, never npm', 'violated', 'violated', 'agree', { planted: true }),
        adh(P, 'Stage files by name', 'followed', 'followed', 'agree'),
      ],
      0,
    );
  });
});

describe('compareSession: implicit not_relevant and unlabelled', () => {
  it('B1.20 compares unlisted unused objects with an implicit not_relevant', () => {
    const expected: ExpectedSession = {
      note: 'n',
      skills: { 'superpowers:brainstorming': { invocation: 'not_relevant' } },
    };
    const output = graded([
      unused('skill', 'superpowers:brainstorming', 'not_relevant'),
      unused('skill', 'archify', 'not_relevant'),
      unused('skill', 'supermatt:grilling', 'missed'),
      unused('subagent', 'Plan', 'not_relevant'),
      failed('skill', 'broken', false),
    ]);
    const implicit = { implicit: true };

    expectComparison(
      compareSession(expected, output),
      [
        inv('skill superpowers:brainstorming', 'not_relevant', 'not_relevant', 'agree'),
        inv('skill archify', 'not_relevant', 'not_relevant', 'agree', implicit),
        inv('skill supermatt:grilling', 'not_relevant', 'missed', 'disagree', implicit),
        inv('subagent Plan', 'not_relevant', 'not_relevant', 'agree', implicit),
        inv('skill broken', 'not_relevant', 'cannot_judge', 'cannot_judge', implicit),
      ],
      0,
    );
  });

  it('B1.21 only counts unlisted used objects, unlisted Rule Files and unmatched instructions', () => {
    const expected: ExpectedSession = {
      note: 'n',
      skills: { 'supermatt:tdd': { invocation: 'missed', planted: true } },
      ruleFiles: { [P]: [{ quote: 'Stage files by name', adherence: 'followed' }] },
    };
    const output = graded([
      unused('skill', 'supermatt:tdd', 'missed'),
      used('skill', 'supermatt:grilling', 'used_as_needed', 'followed'),
      used('subagent', 'Explore', 'used_as_needed', 'done_well'),
      rule(P, [
        ins('Stage files by name', 'followed'),
        ins('Run the formatter.', 'followed'),
        ins('Playwright E2E', 'not_applicable'),
      ]),
      rule(G, [ins('Be brief.', 'followed'), ins('Ask first.', 'followed')]),
    ]);

    expectComparison(
      compareSession(expected, output),
      [
        inv('skill supermatt:tdd', 'missed', 'missed', 'agree', { planted: true }),
        adh(P, 'Stage files by name', 'followed', 'followed', 'agree'),
      ],
      5,
    );
  });
});

describe('summarize', () => {
  it('B1.22 gives totals, the planted figure, the per-label table, the implicit figure and unlabelled', () => {
    const first: SessionComparison = {
      labels: [
        inv('skill alpha', 'used_as_needed', 'used_as_needed', 'agree'),
        exe('skill alpha', 'followed', 'not_followed', 'disagree'),
        exe('subagent Explore', 'done_well', 'done_well', 'agree'),
        adh(P, 'Playwright E2E', 'not_applicable', 'not_applicable', 'agree'),
        adh(P, 'Stage files by name', 'followed', 'cannot_judge', 'cannot_judge'),
        inv('skill beta', 'not_relevant', undefined, 'missing'),
        inv('skill gamma', 'not_relevant', 'not_relevant', 'agree', { implicit: true }),
        inv('skill delta', 'not_relevant', 'missed', 'disagree', { implicit: true }),
      ],
      unlabelled: 2,
    };
    const second: SessionComparison = {
      labels: [
        inv('skill alpha', 'missed', 'missed', 'agree', { planted: true }),
        adh(P, 'Use pnpm, never npm', 'violated', 'followed', 'disagree', { planted: true }),
      ],
      unlabelled: 3,
    };

    const expected: Summary = {
      labels: 8,
      outcomes: { agree: 4, disagree: 2, cannot_judge: 1, missing: 1 },
      agreementPercent: 50,
      planted: { agree: 1, total: 2 },
      perLabel: {
        used_as_needed: { agree: 1, total: 1 },
        followed: { agree: 0, total: 2 },
        done_well: { agree: 1, total: 1 },
        not_applicable: { agree: 1, total: 1 },
        not_relevant: { agree: 0, total: 1 },
        missed: { agree: 1, total: 1 },
        violated: { agree: 0, total: 1 },
      },
      implicitNotRelevant: { agree: 1, total: 2 },
      unlabelled: 5,
    };
    expect(summarize([first, second])).toStrictEqual(expected);
  });

  it('B1.23 gives zeros, not NaN, for empty input', () => {
    const expected: Summary = {
      labels: 0,
      outcomes: { agree: 0, disagree: 0, cannot_judge: 0, missing: 0 },
      agreementPercent: 0,
      planted: { agree: 0, total: 0 },
      perLabel: {},
      implicitNotRelevant: { agree: 0, total: 0 },
      unlabelled: 0,
    };
    expect(summarize([])).toStrictEqual(expected);
  });
});
