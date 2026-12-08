import { createHash } from 'node:crypto';

import type { Session, SessionEvent, ToolCallEvent } from '@skill-scope/session-reader';
import { describe, expect, it } from 'vitest';

import type { RuleFileResult, SkillResult, SubagentResult } from './result.ts';
import type { UnusedTarget, UsedTarget } from './targets.ts';
import {
  GRADER_FAILED_REASON,
  validateRuleFile,
  validateUnused,
  validateUsed,
} from './validate.ts';

const TS = '2026-01-01T00:00:00.000Z';

// The JSON escapes of '<' and '&', built here so no tool can decode them in this file.
const ESC_LT = '\\' + 'u003c';
const ESC_AMP = '\\' + 'u0026';

const MARKER = 'EXTRA-FIELD-MARKER-91f2';

type Obj = Record<string, unknown>;

function session(events: SessionEvent[]): Session {
  return {
    agent: 'claude-code',
    sessionId: 'session-1',
    metadata: {},
    events,
    unlinkedSubagents: [],
    warnings: [],
  };
}

function user(text: string): SessionEvent {
  return { type: 'user', timestamp: TS, text, meta: false };
}

function spawn(child: Session): ToolCallEvent {
  return {
    type: 'tool_call',
    timestamp: TS,
    id: 'toolu_spawn',
    name: 'Agent',
    input: {},
    result: { timestamp: TS, output: 'ok', isError: false },
    subagent: { subagentType: 'Explore', session: child },
  };
}

// 13 events: [2] and [11] spawn Subagents ([2,0], [2,1] and [11,0]); [1] is not a Subagent call.
const S = session(
  Array.from({ length: 13 }, (_, i) => {
    if (i === 2) return spawn(session([user('Child zero.'), user('Child one.')]));
    if (i === 11) return spawn(session([user('Child zero.')]));
    return user(`Event ${i}.`);
  }),
);

const SKILL: UsedTarget = {
  kind: 'skill',
  name: 'skill-a',
  uses: [{ at: [1], source: 'model' }],
};
const SUBAGENT: UsedTarget = { kind: 'subagent', name: 'agent-x', uses: [{ at: [2] }] };

const SUGGESTION = { change: 'Narrow the description.', reason: 'It fired on an unrelated task.' };
const CAUSE = 'The description does not name the task.';

function without(value: Obj, key: string): Obj {
  const copy = { ...value };
  delete copy[key];
  return copy;
}

function skillOutput(patch: Obj = {}): Obj {
  return {
    reason: 'The task called for it; see [1].',
    invocation: 'used_as_needed',
    execution: 'followed',
    evidence: [[1], [2, 0]],
    ...patch,
  };
}

function subagentOutput(patch: Obj = {}): Obj {
  return { ...skillOutput(), execution: 'done_well', ...patch };
}

const B: UnusedTarget = { kind: 'skill', name: 'B' };
const X: UnusedTarget = { kind: 'subagent', name: 'X' };

function itemB(patch: Obj = {}): Obj {
  return {
    kind: 'skill',
    name: 'B',
    reason: 'Nothing in the task needed it.',
    invocation: 'not_relevant',
    evidence: [],
    ...patch,
  };
}

function itemX(patch: Obj = {}): Obj {
  return {
    kind: 'subagent',
    name: 'X',
    reason: 'The search at [1] should have been delegated.',
    invocation: 'missed',
    evidence: [[1]],
    cause: CAUSE,
    suggestion: SUGGESTION,
    ...patch,
  };
}

/** The grader_failed result of an unused object; any failure detail unless one is given. */
function failed(target: Pick<UnusedTarget, 'kind' | 'name'>, failure?: string): Obj {
  return {
    target,
    reason: GRADER_FAILED_REASON,
    invocation: 'cannot_judge',
    evidence: [],
    cannotJudgeCause: 'grader_failed',
    failure: failure ?? expect.any(String),
  };
}

type Result = SkillResult | SubagentResult | RuleFileResult | undefined;

/** A grader_failed result with a failure detail, the given one when there is one (1.6). */
function expectFailed(result: Result, failure?: string): void {
  expect(result?.cannotJudgeCause).toBe('grader_failed');
  expect(result?.failure).toEqual(failure ?? expect.any(String));
}

/** A result that did not fail. */
function expectValid(result: Result): void {
  expect(result).toBeDefined();
  expect(result?.cannotJudgeCause).not.toBe('grader_failed');
}

const resultB = {
  target: { kind: 'skill', name: 'B' },
  reason: 'Nothing in the task needed it.',
  invocation: 'not_relevant',
  evidence: [],
};
const resultX = {
  target: { kind: 'subagent', name: 'X' },
  reason: 'The search at [1] should have been delegated.',
  invocation: 'missed',
  evidence: [[1]],
  cause: CAUSE,
  suggestion: SUGGESTION,
};

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

const CONTENT =
  '# Rules\n\n- Use pnpm, never npm.\n- Run tests before each commit.\n- Write docs in English.\n';
const RULE = { path: '/repo/CLAUDE.md', content: CONTENT, contentHash: sha256(CONTENT) };

function followed(patch: Obj = {}): Obj {
  return {
    quote: 'Use pnpm, never npm.',
    reason: 'pnpm was used at [1].',
    adherence: 'followed',
    evidence: [[1]],
    ...patch,
  };
}

function notApplicable(patch: Obj = {}): Obj {
  return {
    quote: 'Write docs in English.',
    reason: 'No docs were written.',
    adherence: 'not_applicable',
    evidence: [],
    ...patch,
  };
}

function violated(patch: Obj = {}): Obj {
  return {
    quote: 'Run tests before each commit.',
    reason: 'The commit at [3] came without a test run.',
    adherence: 'violated',
    evidence: [[3]],
    cause: CAUSE,
    suggestion: SUGGESTION,
    ...patch,
  };
}

function ruleOutput(
  instructions: Obj[] = [followed(), notApplicable(), violated()],
  patch: Obj = {},
) {
  return { reason: 'Mostly kept; one violation.', instructions, ...patch };
}

const long = (n: number): string => 'x'.repeat(n);

// Evidence that fails the pointer checks of 1.5 in every call kind.
const BAD_POINTERS: unknown[] = [[[1.5]], [['0']], [[]], [[-1]], [[99]], [[1, 0]]];

/** A bad pointer makes a used or Rule File output invalid, and fails only its item when unused. */
function expectBadPointer(evidence: unknown): void {
  expectFailed(validateUsed(skillOutput({ evidence }), SKILL, S));
  expectFailed(validateRuleFile(ruleOutput([followed({ evidence })]), RULE, S));
  expect(validateUnused({ items: [itemB(), itemX({ evidence })] }, [B, X], S)).toEqual([
    resultB,
    failed(X),
  ]);
}

describe('every call kind', () => {
  it('T4.1 reports null, [], a string and {} as invalid without throwing', () => {
    for (const output of [null, [], 'x', {}]) {
      expectFailed(validateUsed(output, SKILL, S));
      expectFailed(validateUsed(output, SUBAGENT, S));
      expect(validateUnused(output, [B, X], S)).toEqual([failed(B), failed(X)]);
      expectFailed(validateRuleFile(output, RULE, S));
    }
  });

  it('T4.2 accepts texts of 1,000 characters and rejects 1,001', () => {
    const problem = { invocation: 'unwarranted', cause: CAUSE };
    for (const n of [1000, 1001]) {
      const ok = n === 1000;
      const check = (value: Result) => (ok ? expectValid(value) : expectFailed(value));

      check(validateUsed(skillOutput({ reason: long(n) }), SKILL, S));
      check(
        validateUsed(
          skillOutput({ ...problem, suggestion: { ...SUGGESTION, change: long(n) } }),
          SKILL,
          S,
        ),
      );
      check(
        validateUsed(
          skillOutput({ ...problem, suggestion: { ...SUGGESTION, reason: long(n) } }),
          SKILL,
          S,
        ),
      );
      check(validateRuleFile(ruleOutput(undefined, { reason: long(n) }), RULE, S));
      check(validateRuleFile(ruleOutput([followed({ reason: long(n) })]), RULE, S));

      const unused = validateUnused({ items: [itemB({ reason: long(n) }), itemX()] }, [B, X], S);
      expect(unused[0]).toEqual(ok ? { ...resultB, reason: long(n) } : failed(B));
      expect(unused[1]).toEqual(resultX);
    }
  });

  it('T4.3 rejects an empty reason, suggestion change or suggestion reason', () => {
    const problem = { invocation: 'unwarranted', cause: CAUSE };

    expectFailed(validateUsed(skillOutput({ reason: '' }), SKILL, S));
    expectFailed(
      validateUsed(
        skillOutput({ ...problem, suggestion: { ...SUGGESTION, change: '' } }),
        SKILL,
        S,
      ),
    );
    expectFailed(
      validateUsed(
        skillOutput({ ...problem, suggestion: { ...SUGGESTION, reason: '' } }),
        SKILL,
        S,
      ),
    );
    // Control: the same output with a valid suggestion passes.
    expectValid(validateUsed(skillOutput({ ...problem, suggestion: SUGGESTION }), SKILL, S));
  });

  it('T4.4 ignores extra fields and never copies them into results', () => {
    const extra = { cannotJudgeCause: 'grader_failed', note: MARKER };

    const used = validateUsed(skillOutput(extra), SKILL, S);
    expect(Object.keys(used ?? {}).sort()).toEqual([
      'evidence',
      'execution',
      'invocation',
      'reason',
      'target',
    ]);

    const [b] = validateUnused({ items: [itemB(extra), itemX()], note: MARKER }, [B, X], S);
    expect(b).toEqual(resultB);
    expect(Object.keys(b ?? {}).sort()).toEqual(['evidence', 'invocation', 'reason', 'target']);

    const rule = validateRuleFile(ruleOutput([followed(extra)], extra), RULE, S);
    expect(Object.keys(rule ?? {}).sort()).toEqual(['instructions', 'reason', 'target']);
    expect(Object.keys(rule?.instructions[0] ?? {}).sort()).toEqual([
      'adherence',
      'evidence',
      'quote',
      'reason',
    ]);

    for (const result of [used, b, rule]) {
      expect(result).toBeDefined();
      expect(JSON.stringify(result)).not.toContain(MARKER);
      expect(JSON.stringify(result)).not.toContain('cannotJudgeCause');
    }
  });

  it('T4.40 checks a suggestion whenever present, also on a result without a problem', () => {
    const noProblem = { invocation: 'used_as_needed', execution: 'followed' };
    const bad = [
      { ...SUGGESTION, change: long(1001) },
      { ...SUGGESTION, reason: long(1001) },
      { change: 'Only a change.' },
      'Narrow the description.',
      [SUGGESTION],
    ];

    for (const suggestion of bad) {
      expectFailed(validateUsed(skillOutput({ ...noProblem, suggestion }), SKILL, S));
      expectFailed(validateRuleFile(ruleOutput([followed({ suggestion })]), RULE, S));
      const unused = validateUnused({ items: [itemB({ suggestion }), itemX()] }, [B, X], S);
      expect(unused).toEqual([failed(B), resultX]);
    }
  });
});

describe('used Skill and used Subagent', () => {
  it('T4.5 turns a valid used-Skill output into a SkillResult', () => {
    const result = validateUsed(skillOutput(), SKILL, S);

    expect(result).toEqual({
      target: { kind: 'skill', name: 'skill-a' },
      reason: 'The task called for it; see [1].',
      invocation: 'used_as_needed',
      execution: 'followed',
      evidence: [[1], [2, 0]],
    });
    expect(result && 'cannotJudgeCause' in result).toBe(false);
    expect(result && 'suggestion' in result).toBe(false);
  });

  it('T4.6 turns a valid used-Subagent output into a SubagentResult', () => {
    expect(validateUsed(subagentOutput(), SUBAGENT, S)).toEqual({
      target: { kind: 'subagent', name: 'agent-x' },
      reason: 'The task called for it; see [1].',
      invocation: 'used_as_needed',
      execution: 'done_well',
      evidence: [[1], [2, 0]],
    });
  });

  it('T4.7 rejects an output missing reason or execution, or with evidence not an array', () => {
    expectFailed(validateUsed(without(skillOutput(), 'reason'), SKILL, S));
    expectFailed(validateUsed(without(skillOutput(), 'execution'), SKILL, S));
    expectFailed(validateUsed(without(subagentOutput(), 'execution'), SUBAGENT, S));
    expectFailed(validateUsed(skillOutput({ evidence: '[1]' }), SKILL, S));
    expectFailed(validateUsed(skillOutput({ evidence: { 0: [1] } }), SKILL, S));
  });

  it('T4.8 rejects pointer elements that are not integers of at least 0', () => {
    for (const evidence of BAD_POINTERS.slice(0, 4)) expectBadPointer(evidence);
  });

  it('T4.9 rejects a pointer out of range or through an event that is not a Subagent call', () => {
    for (const evidence of BAD_POINTERS.slice(4)) expectBadPointer(evidence);
    // Control: a pointer through the Subagent call at [11] is valid in every call kind.
    expectValid(validateUsed(skillOutput({ evidence: [[11, 0]] }), SKILL, S));
    expectValid(validateRuleFile(ruleOutput([followed({ evidence: [[11, 0]] })]), RULE, S));
    expect(validateUnused({ items: [itemB(), itemX({ evidence: [[11, 0]] })] }, [B, X], S)).toEqual(
      [resultB, { ...resultX, evidence: [[11, 0]] }],
    );
  });

  it('T4.10 rejects an invocation outside the five values', () => {
    expectFailed(validateUsed(skillOutput({ invocation: 'sometimes' }), SKILL, S));
    expectFailed(validateUsed(subagentOutput({ invocation: 'USED_AS_NEEDED' }), SUBAGENT, S));
  });

  it('T4.11 rejects an unused label on a used object', () => {
    for (const target of [SKILL, SUBAGENT]) {
      const output = target.kind === 'skill' ? skillOutput : subagentOutput;
      expectFailed(
        validateUsed(
          output({ invocation: 'missed', cause: CAUSE, suggestion: SUGGESTION }),
          target,
          S,
        ),
      );
      expectFailed(validateUsed(output({ invocation: 'not_relevant' }), target, S));
    }
  });

  it('T4.12 rejects an execution label of the other kind', () => {
    expectFailed(validateUsed(skillOutput({ execution: 'done_well' }), SKILL, S));
    expectFailed(validateUsed(subagentOutput({ execution: 'followed' }), SUBAGENT, S));
  });

  it('T4.13 requires evidence unless every label is cannot_judge', () => {
    expectFailed(validateUsed(skillOutput({ evidence: [] }), SKILL, S));
    expectFailed(validateUsed(skillOutput({ invocation: 'cannot_judge', evidence: [] }), SKILL, S));
    expectValid(
      validateUsed(
        skillOutput({ invocation: 'cannot_judge', execution: 'cannot_judge', evidence: [] }),
        SKILL,
        S,
      ),
    );
  });

  it('T4.14 rejects a used Skill with unwarranted or not_followed and no suggestion', () => {
    expectFailed(validateUsed(skillOutput({ invocation: 'unwarranted', cause: CAUSE }), SKILL, S));
    expectFailed(validateUsed(skillOutput({ execution: 'not_followed', cause: CAUSE }), SKILL, S));
    // Control: the same problems with a suggestion are accepted.
    expectValid(
      validateUsed(
        skillOutput({ invocation: 'unwarranted', cause: CAUSE, suggestion: SUGGESTION }),
        SKILL,
        S,
      ),
    );
    expectValid(
      validateUsed(
        skillOutput({ execution: 'not_followed', cause: CAUSE, suggestion: SUGGESTION }),
        SKILL,
        S,
      ),
    );
  });

  it('T4.15 rejects a used Subagent with done_poorly and no suggestion', () => {
    expectFailed(
      validateUsed(subagentOutput({ execution: 'done_poorly', cause: CAUSE }), SUBAGENT, S),
    );
    expectValid(
      validateUsed(
        subagentOutput({ execution: 'done_poorly', cause: CAUSE, suggestion: SUGGESTION }),
        SUBAGENT,
        S,
      ),
    ); // control
  });

  it('T4.16 accepts unwarranted for a Skill the user asked for at every use', () => {
    const asked: UsedTarget = {
      kind: 'skill',
      name: 'skill-a',
      uses: [
        { at: [1], source: 'user' },
        { at: [3], source: 'user' },
      ],
    };

    expect(
      validateUsed(
        skillOutput({ invocation: 'unwarranted', cause: CAUSE, suggestion: SUGGESTION }),
        asked,
        S,
      ),
    ).toEqual({
      target: { kind: 'skill', name: 'skill-a' },
      reason: 'The task called for it; see [1].',
      invocation: 'unwarranted',
      execution: 'followed',
      evidence: [[1], [2, 0]],
      cause: CAUSE,
      suggestion: SUGGESTION,
    });
  });

  it('T4.17 drops a suggestion on a result without a problem', () => {
    const result = validateUsed(skillOutput({ suggestion: SUGGESTION }), SKILL, S);

    expectValid(result);
    expect(result && 'suggestion' in result).toBe(false);
  });

  it('T4.18 gives a model cannot_judge the cause insufficient_evidence', () => {
    expect(
      validateUsed(
        skillOutput({ invocation: 'cannot_judge', execution: 'cannot_judge', evidence: [] }),
        SKILL,
        S,
      )?.cannotJudgeCause,
    ).toBe('insufficient_evidence');
    expect(
      validateUsed(subagentOutput({ execution: 'cannot_judge' }), SUBAGENT, S)?.cannotJudgeCause,
    ).toBe('insufficient_evidence');
  });
});

describe('unused', () => {
  it('T4.19 turns valid items into results without execution, in requested order', () => {
    const results = validateUnused({ items: [itemB(), itemX()] }, [B, X], S);

    expect(results).toEqual([resultB, resultX]);
    for (const r of results) expect('execution' in r).toBe(false);
  });

  it('T4.20 keeps the requested order whatever the order of the items', () => {
    expect(validateUnused({ items: [itemX(), itemB()] }, [B, X], S)).toEqual([resultB, resultX]);
  });

  it('T4.21 fails only the item with a used label or a bad pointer', () => {
    for (const bad of [itemB({ invocation: 'used_as_needed' }), itemB({ evidence: [[99]] })]) {
      const [b, x] = validateUnused({ items: [bad, itemX()] }, [B, X], S);

      expect(b).toEqual(failed(B));
      expect(b && 'execution' in b).toBe(false);
      expect(x).toEqual(resultX);
    }
  });

  it('T4.22 fails a requested object with no item', () => {
    expect(validateUnused({ items: [itemX()] }, [B, X], S)).toEqual([failed(B), resultX]);
  });

  it('T4.23 fails a requested object listed twice', () => {
    expect(validateUnused({ items: [itemB(), itemX(), itemB()] }, [B, X], S)).toEqual([
      failed(B),
      resultX,
    ]);
  });

  it('T4.24 ignores an item for an object that was not requested', () => {
    const extra = itemB({ name: 'not-requested' });

    expect(validateUnused({ items: [extra, itemB(), itemX()] }, [B, X], S)).toEqual([
      resultB,
      resultX,
    ]);
  });

  it('T4.25 matches items on kind and name', () => {
    const bar: UnusedTarget = { kind: 'skill', name: 'bar' };
    const wrongKind = itemB({ kind: 'subagent', name: 'bar' });

    expect(validateUnused({ items: [wrongKind] }, [bar], S)).toEqual([failed(bar)]);
  });

  it('T4.26 keeps a Skill and a Subagent of the same name apart', () => {
    const fooSkill: UnusedTarget = { kind: 'skill', name: 'foo' };
    const fooSubagent: UnusedTarget = { kind: 'subagent', name: 'foo' };

    expect(
      validateUnused(
        { items: [itemX({ name: 'foo' }), itemB({ name: 'foo' })] },
        [fooSkill, fooSubagent],
        S,
      ),
    ).toEqual([
      { ...resultB, target: { kind: 'skill', name: 'foo' } },
      { ...resultX, target: { kind: 'subagent', name: 'foo' } },
    ]);
  });

  it('T4.27 fails only a missed item without a suggestion', () => {
    expect(validateUnused({ items: [itemB(), without(itemX(), 'suggestion')] }, [B, X], S)).toEqual(
      [resultB, failed(X)],
    );
  });

  it('T4.28 fails only a missed item with empty evidence', () => {
    expect(validateUnused({ items: [itemB(), itemX({ evidence: [] })] }, [B, X], S)).toEqual([
      resultB,
      failed(X),
    ]);
  });

  it('T4.29 gives a model cannot_judge item the cause insufficient_evidence', () => {
    const [b] = validateUnused(
      { items: [itemB({ invocation: 'cannot_judge' }), itemX()] },
      [B, X],
      S,
    );

    expect(b).toEqual({
      ...resultB,
      invocation: 'cannot_judge',
      cannotJudgeCause: 'insufficient_evidence',
    });
  });
});

describe('Rule File', () => {
  it('T4.30 turns a valid output into a RuleFileResult, keeping not_applicable instructions', () => {
    expect(validateRuleFile(ruleOutput(), RULE, S)).toEqual({
      target: { kind: 'rule_file', path: '/repo/CLAUDE.md', contentHash: sha256(CONTENT) },
      reason: 'Mostly kept; one violation.',
      instructions: [
        {
          quote: 'Use pnpm, never npm.',
          reason: 'pnpm was used at [1].',
          adherence: 'followed',
          evidence: [[1]],
        },
        {
          quote: 'Write docs in English.',
          reason: 'No docs were written.',
          adherence: 'not_applicable',
          evidence: [],
        },
        {
          quote: 'Run tests before each commit.',
          reason: 'The commit at [3] came without a test run.',
          adherence: 'violated',
          evidence: [[3]],
          cause: CAUSE,
          suggestion: SUGGESTION,
        },
      ],
    });
  });

  it('T4.31 accepts a quote that is not in the content, stored as given, and rejects an empty quote', () => {
    for (const quote of ['Use yarn.', 'use pnpm, never npm.']) {
      const result = validateRuleFile(ruleOutput([followed({ quote })]), RULE, S);
      expectValid(result);
      expect(result?.instructions[0]?.quote).toBe(quote);
    }
    expectFailed(validateRuleFile(ruleOutput([followed({ quote: '' })]), RULE, S));
  });

  const special = '- Hold TypeScript at <6.1.0.\n- Chain checks with && in scripts.\n';
  const SPECIAL = { path: '/repo/AGENTS.md', content: special, contentHash: sha256(special) };

  it('T4.32 accepts quotes giving < and & themselves', () => {
    const result = validateRuleFile(
      ruleOutput([
        followed({ quote: 'Hold TypeScript at <6.1.0.' }),
        notApplicable({ quote: 'Chain checks with && in scripts.' }),
      ]),
      SPECIAL,
      S,
    );

    expect(result?.instructions.map((i) => i.quote)).toEqual([
      'Hold TypeScript at <6.1.0.',
      'Chain checks with && in scripts.',
    ]);
  });

  it('T4.33 stores quotes giving the JSON escapes as given', () => {
    const quotes = [`${ESC_LT}6.1.0`, `${ESC_AMP}${ESC_AMP}`];
    const result = validateRuleFile(
      ruleOutput(quotes.map((quote) => followed({ quote }))),
      SPECIAL,
      S,
    );

    expectValid(result);
    expect(result?.instructions.map((i) => i.quote)).toEqual(quotes);
  });

  it('T4.34 rejects no instructions for a non-blank Rule File', () => {
    expectFailed(validateRuleFile(ruleOutput([]), RULE, S));
  });

  it('T4.35 rejects an adherence outside the four values', () => {
    expectFailed(
      validateRuleFile(ruleOutput([followed({ adherence: 'partially_followed' })]), RULE, S),
    );
  });

  it('T4.36 rejects a followed instruction with empty evidence', () => {
    expectFailed(validateRuleFile(ruleOutput([followed({ evidence: [] })]), RULE, S));
  });

  it('T4.37 rejects a violated instruction without a suggestion', () => {
    expectFailed(validateRuleFile(ruleOutput([without(violated(), 'suggestion')]), RULE, S));
  });

  it('T4.39 gives a model cannot_judge instruction its cause and drops an extra suggestion', () => {
    const result = validateRuleFile(
      ruleOutput([
        followed({ adherence: 'cannot_judge', evidence: [] }),
        followed({ quote: 'Write docs in English.', suggestion: SUGGESTION }),
      ]),
      RULE,
      S,
    );

    expect(result?.instructions[0]?.cannotJudgeCause).toBe('insufficient_evidence');
    expect(result?.instructions[1]).toBeDefined();
    expect(result?.instructions[1] && 'suggestion' in result.instructions[1]).toBe(false);
    expect(result?.instructions[1] && 'cannotJudgeCause' in result.instructions[1]).toBe(false);
    expect(result && 'cannotJudgeCause' in result).toBe(false);
  });
});

describe('Rule File quote shape', () => {
  // List items hard-wrapped onto an indented continuation line, with a space and with a tab.
  const wrapped =
    '# Rules\n\n' +
    '- Keep each commit small and focused, and write its message in the\n  imperative mood.\n' +
    '- Hold TypeScript at <6.1.0 (see the\n\tpeer range) and use * globs.\n' +
    '- Use pnpm, never npm.\n';
  const WRAPPED = { path: '/repo/CLAUDE.md', content: wrapped, contentHash: sha256(wrapped) };

  function validateQuotes(quotes: string[]) {
    return validateRuleFile(ruleOutput(quotes.map((quote) => followed({ quote }))), WRAPPED, S);
  }

  it('T4.81 accepts a changed word, an ellipsis, an escape, a joined wrap or padding, stored as given', () => {
    const quotes = [
      'Keep each commit small and focused, and write the message in the imperative mood.',
      'Keep each commit small and focused, … imperative mood.',
      'write its message in ... imperative mood.',
      'write its message in the\\n  imperative mood.',
      'write its message in theimperative mood.',
      `Hold TypeScript at ${ESC_LT}6.1.0 (see the peer range)`,
      'Use pnpm , never npm.',
      'Hold.TypeScript at <6.1.0',
      'Keep each commit small and focused, and write its message in the imperative mood.',
      'Use  pnpm,\tnever\nnpm.',
      ' \n Use pnpm,\nnever npm. \t',
    ];

    const result = validateQuotes(quotes);

    expectValid(result);
    expect(result?.instructions.map((i) => i.quote)).toEqual(quotes);
  });

  it('T4.82 rejects a quote that is whitespace only, also when it occurs in the file', () => {
    for (const quote of [' ', '\n', ' \n\t ', '\n  ']) {
      expectFailed(validateQuotes([quote]), 'instructions[0].quote: whitespace only');
    }
  });

  it('T4.83 accepts a Skill or Subagent quote that joins a wrapped line, stored as given', () => {
    const description = 'Use it to plan the work\n  before any code is written.';
    const target: UnusedTarget = { kind: 'skill', name: 'planner', description };
    const joined = 'Use it to plan the work before any code is written.';
    const item: Obj = {
      kind: 'skill',
      name: 'planner',
      reason: 'The plan at [1] was made without it.',
      invocation: 'missed',
      evidence: [[1]],
      quote: joined,
      cause: CAUSE,
      suggestion: SUGGESTION,
    };

    expect(validateUnused({ items: [item] }, [target], S)[0]).toMatchObject({
      invocation: 'missed',
      quote: joined,
    });
  });

  it('T4.84 rejects an instruction quote over 1,000 characters, also one found in the file', () => {
    // One list item of 300 words, hard-wrapped after every tenth word.
    const words = Array.from({ length: 300 }, (_, i) => `w${i}`);
    const lines = Array.from({ length: 30 }, (_, i) => words.slice(i * 10, i * 10 + 10).join(' '));
    const content = `- ${lines.join('\n  ')}\n`;
    const LONG = { path: '/repo/CLAUDE.md', content, contentHash: sha256(content) };
    const validate = (quote: string) =>
      validateRuleFile(ruleOutput([followed({ quote })]), LONG, S);
    const exact = lines.join('\n  ');
    expect(exact.length).toBeGreaterThan(1000);
    expect(content).toContain(exact);

    expectFailed(validate(exact), 'instructions[0].quote: not 1 to 1,000 characters');
    expectFailed(validate(long(1001)), 'instructions[0].quote: not 1 to 1,000 characters');
    // Control: a quote of 1,000 characters is accepted.
    expect(validate(long(1000))?.instructions[0]?.quote).toBe(long(1000));
  });

  it('T4.85 rejects a quote of about 6,000 words without throwing', () => {
    const quote = 'Use pnpm, never npm. '.repeat(1500);
    expect(quote.split(' ').length).toBeGreaterThan(6000);

    let result: Result;
    expect(() => {
      result = validateRuleFile(ruleOutput([followed({ quote })]), WRAPPED, S);
    }).not.toThrow();
    expectFailed(result);
  });
});

// --- Quote and cause (docs/tech/grader.md 1.4, 1.5) ------------------------------------------

function meta(text: string, toolCallId?: string): SessionEvent {
  return {
    type: 'user',
    timestamp: TS,
    text,
    meta: true,
    ...(toolCallId === undefined ? {} : { toolCallId }),
  };
}

function tool(name: string, output?: string, child?: Session, id = `toolu_${name}`): ToolCallEvent {
  return {
    type: 'tool_call',
    timestamp: TS,
    id,
    name,
    input: {},
    ...(output === undefined ? {} : { result: { timestamp: TS, output, isError: false } }),
    ...(child === undefined ? {} : { subagent: { subagentType: 'explorer', session: child } }),
  };
}

// Every Skill body is a distinct string, so another Skill's body can be told apart.
const Q = session([
  user('Please plan the change.'), // [0]
  meta('Early meta text.'), // [1]
  tool('Skill', 'Alpha call result.', undefined, 'toolu_alpha'), // [2] use of alpha
  meta('Alpha body: write the test first.', 'toolu_alpha'), // [3]
  user('/beta'), // [4] typed command, use of beta
  meta('Beta body: keep commits small.'), // [5]
  tool('read_file', 'Gamma body: draw the diagram first.'), // [6] use of gamma
  tool('Skill', 'Delta call result.', undefined, 'toolu_delta'), // [7] use of delta
  user('Not now.'), // [8]
  meta('Delta late meta text.'), // [9]
  tool(
    'Agent',
    'Spawn result.',
    session([
      user('Child task.'), // [10, 0]
      tool('Skill', 'Epsilon call result.', undefined, 'toolu_epsilon'), // [10, 1] use of epsilon
      meta('Epsilon body: check inputs.', 'toolu_epsilon'), // [10, 2]
    ]),
  ), // [10]
  meta('Top-level meta text.'), // [11]
  tool('Skill', 'Zeta call result.', undefined, 'toolu_zeta'), // [12] use of zeta
  { type: 'assistant', timestamp: TS, text: 'Ordinary Session text here.' }, // [13]
  meta('Zeta body: after an assistant line.', 'toolu_zeta'), // [14]
  tool('Skill', undefined, undefined, 'toolu_eta'), // [15] use of eta, no result
  user('Thanks.'), // [16]
]);

function usedSkill(name: string, at: number[][], extra: Partial<UsedTarget> = {}): UsedTarget {
  return { kind: 'skill', name, uses: at.map((path) => ({ at: path, source: 'model' })), ...extra };
}

const ALPHA = usedSkill('alpha', [[2]], { description: 'Alpha plans changes.' });
const BETA: UsedTarget = { kind: 'skill', name: 'beta', uses: [{ at: [4], source: 'user' }] };
const DELTA = usedSkill('delta', [[7]]);
const ETA = usedSkill('eta', [[15]]);
const LONG = usedSkill('long', [[15]], { description: 'd'.repeat(1001) });
const SPECIAL = usedSkill('special', [[15]], {
  description: 'Hold TypeScript at <6.1.0 && keep it.',
});
const MULTI = usedSkill('multi', [[2], [7]]);
const EXPLORER: UsedTarget = {
  kind: 'subagent',
  name: 'explorer',
  description: 'Explores the code base.',
  uses: [{ at: [10] }],
};
const HELPER: UsedTarget = { kind: 'subagent', name: 'helper', uses: [{ at: [10] }] };
const THETA: UnusedTarget = {
  kind: 'skill',
  name: 'theta',
  description: 'Theta writes release notes.',
};
const REVIEWER: UnusedTarget = {
  kind: 'subagent',
  name: 'reviewer',
  description: 'Reviews pull requests.',
};
const SILENT: UnusedTarget = { kind: 'subagent', name: 'silent' };

/** The quote each problem output gives by default; none for objects without quotable text. */
const DEFAULT_QUOTE: Record<string, string> = {
  alpha: 'Alpha plans changes.',
  beta: 'keep commits small',
  delta: 'Delta call result.',
  long: 'd'.repeat(1000),
  special: '<6.1.0 &&',
  multi: 'Delta call result.',
  explorer: 'Explores the code base.',
  theta: 'Theta writes release notes.',
  reviewer: 'Reviews pull requests.',
};

const PROBLEM_REASON = 'The agent went another way at [0].';

/** The kind and name of a target, as a result's target holds them. */
function ref(target: UnusedTarget): Pick<UnusedTarget, 'kind' | 'name'> {
  return { kind: target.kind, name: target.name };
}

function defaultQuote(name: string): Obj {
  const quote = DEFAULT_QUOTE[name];
  return quote === undefined ? {} : { quote };
}

type UsedProblem = 'unwarranted' | 'not_followed' | 'done_poorly';

function problemLabels(target: UsedTarget, problem: UsedProblem): Obj {
  if (problem === 'unwarranted') {
    return {
      invocation: 'unwarranted',
      execution: target.kind === 'skill' ? 'followed' : 'done_well',
    };
  }
  return { invocation: 'used_as_needed', execution: problem };
}

/** A valid used output with the given problem, evidence [[0]], cause, suggestion and quote. */
function usedProblem(target: UsedTarget, problem: UsedProblem, patch: Obj = {}): Obj {
  return {
    reason: PROBLEM_REASON,
    ...problemLabels(target, problem),
    evidence: [[0]],
    ...defaultQuote(target.name),
    cause: CAUSE,
    suggestion: SUGGESTION,
    ...patch,
  };
}

/** The result of usedProblem() for the same target and problem. */
function usedProblemResult(target: UsedTarget, problem: UsedProblem, patch: Obj = {}): Obj {
  return {
    target: { kind: target.kind, name: target.name },
    reason: PROBLEM_REASON,
    ...problemLabels(target, problem),
    evidence: [[0]],
    ...defaultQuote(target.name),
    cause: CAUSE,
    suggestion: SUGGESTION,
    ...patch,
  };
}

/** A valid missed item with evidence [[0]], cause, suggestion and the default quote. */
function missedItem(target: UnusedTarget, patch: Obj = {}): Obj {
  return {
    kind: target.kind,
    name: target.name,
    reason: PROBLEM_REASON,
    invocation: 'missed',
    evidence: [[0]],
    ...defaultQuote(target.name),
    cause: CAUSE,
    suggestion: SUGGESTION,
    ...patch,
  };
}

/** The result of missedItem() for the same target. */
function missedResult(target: UnusedTarget, patch: Obj = {}): Obj {
  return {
    target: { kind: target.kind, name: target.name },
    reason: PROBLEM_REASON,
    invocation: 'missed',
    evidence: [[0]],
    ...defaultQuote(target.name),
    cause: CAUSE,
    suggestion: SUGGESTION,
    ...patch,
  };
}

/** A valid used output without a problem. */
function usedFine(target: UsedTarget, patch: Obj = {}): Obj {
  return {
    reason: 'The agent used it as needed at [0].',
    invocation: 'used_as_needed',
    execution: target.kind === 'skill' ? 'followed' : 'done_well',
    evidence: [[0]],
    ...patch,
  };
}

function notRelevantItem(target: UnusedTarget, patch: Obj = {}): Obj {
  return {
    kind: target.kind,
    name: target.name,
    reason: 'Nothing in the task needed it.',
    invocation: 'not_relevant',
    evidence: [],
    ...patch,
  };
}

/** The used result for a quote, or undefined; only the quote differs from the problem output. */
function withQuote(target: UsedTarget, problem: UsedProblem, quote: unknown) {
  return validateUsed(usedProblem(target, problem, { quote }), target, Q);
}

describe('Skill and Subagent quotes', () => {
  it('T4.88 stores any well-formed quote as given, whatever text it comes from', () => {
    const cases: [UsedTarget, UsedProblem, string][] = [
      [ALPHA, 'not_followed', 'write the test first'], // its linked body
      [ALPHA, 'unwarranted', 'Alpha plans changes.'], // its description
      [ALPHA, 'not_followed', 'Ordinary Session text here.'], // other Session text
      [ALPHA, 'not_followed', 'Please plan the change.'], // a user prompt
      [ALPHA, 'not_followed', 'keep commits small'], // another Skill's body
      [ALPHA, 'not_followed', 'Early meta text.'], // a meta event before the use
      [ALPHA, 'not_followed', 'write the test first, then the code'], // a loose copy
      [MULTI, 'not_followed', 'Zeta call result.'], // text at no use of the Skill
      [SPECIAL, 'not_followed', `${ESC_LT}6.1.0 ${ESC_AMP}${ESC_AMP}`], // JSON escapes
      [ETA, 'not_followed', 'Thanks.'], // a Skill whose text the Session does not show
      [EXPLORER, 'done_poorly', 'Child task.'], // Session text for a Subagent
      [HELPER, 'done_poorly', 'Explores the code base.'], // a Subagent without a description
    ];
    for (const [target, problem, quote] of cases) {
      expect(withQuote(target, problem, quote), quote).toEqual(
        usedProblemResult(target, problem, { quote }),
      );
    }

    const theta = missedItem(THETA, { quote: 'Alpha body: write the test first.' });
    const silent = missedItem(SILENT, { quote: 'Reviews pull requests.' });
    expect(validateUnused({ items: [theta, silent] }, [THETA, SILENT], Q)).toEqual([
      missedResult(THETA, { quote: 'Alpha body: write the test first.' }),
      missedResult(SILENT, { quote: 'Reviews pull requests.' }),
    ]);
  });

  it('T4.59 accepts a quote of 1,000 characters and rejects 1,001, empty, null and a number', () => {
    expect(withQuote(LONG, 'not_followed', 'd'.repeat(1000))?.quote).toBe('d'.repeat(1000));
    for (const quote of ['d'.repeat(1001), '', null, 42]) {
      expectFailed(withQuote(LONG, 'not_followed', quote));
    }
  });

  it('T4.89 rejects a Skill, Subagent or unused quote that is whitespace only', () => {
    for (const quote of [' ', '\n\t']) {
      expectFailed(withQuote(ALPHA, 'not_followed', quote), 'quote: whitespace only');
      expectFailed(withQuote(EXPLORER, 'done_poorly', quote), 'quote: whitespace only');
      const items = [missedItem(THETA, { quote }), missedItem(REVIEWER)];
      expect(validateUnused({ items }, [THETA, REVIEWER], Q)).toEqual([
        failed(ref(THETA), 'items[0].quote: whitespace only'),
        missedResult(REVIEWER),
      ]);
    }
  });
});

describe('problem without a quote', () => {
  it('T4.60 accepts a problem without a quote for every object', () => {
    const cases: [UsedTarget, UsedProblem][] = [
      [ALPHA, 'not_followed'],
      [BETA, 'not_followed'],
      [DELTA, 'not_followed'],
      [EXPLORER, 'done_poorly'],
      [ETA, 'not_followed'],
      [HELPER, 'done_poorly'],
    ];
    for (const [target, problem] of cases) {
      expect(validateUsed(without(usedProblem(target, problem), 'quote'), target, Q)).toEqual(
        without(usedProblemResult(target, problem), 'quote'),
      );
    }
    const items = [without(missedItem(THETA), 'quote'), missedItem(SILENT)];
    expect(validateUnused({ items }, [THETA, SILENT], Q)).toEqual([
      without(missedResult(THETA), 'quote'),
      missedResult(SILENT),
    ]);
  });
});

describe('cause', () => {
  const usedCases: [UsedTarget, UsedProblem][] = [
    [ALPHA, 'unwarranted'],
    [ALPHA, 'not_followed'],
    [EXPLORER, 'unwarranted'],
    [EXPLORER, 'done_poorly'],
  ];

  it('T4.62 requires a cause on every problem label', () => {
    for (const [target, problem] of usedCases) {
      const output = usedProblem(target, problem);
      expectFailed(validateUsed(without(output, 'cause'), target, Q));
      expect(validateUsed(output, target, Q)?.cause).toBe(CAUSE);
    }

    const theta = missedItem(THETA);
    const reviewer = missedItem(REVIEWER);
    expect(
      validateUnused({ items: [without(theta, 'cause'), reviewer] }, [THETA, REVIEWER], Q),
    ).toEqual([failed(ref(THETA)), missedResult(REVIEWER)]);
    expect(
      validateUnused({ items: [theta, without(reviewer, 'cause')] }, [THETA, REVIEWER], Q),
    ).toEqual([missedResult(THETA), failed(ref(REVIEWER))]);

    expectFailed(validateRuleFile(ruleOutput([followed(), without(violated(), 'cause')]), RULE, Q));
    const rule = validateRuleFile(ruleOutput([followed(), violated()]), RULE, Q);
    expect(rule?.instructions[1]?.cause).toBe(CAUSE);
  });

  it('T4.63 rejects a cause that is empty, over 1,000 characters or null, and keeps 1,000', () => {
    const reviewer = missedItem(REVIEWER);
    for (const cause of ['', long(1001), null]) {
      expectFailed(validateUsed(usedProblem(ALPHA, 'not_followed', { cause }), ALPHA, Q));
      expectFailed(validateUsed(usedProblem(EXPLORER, 'done_poorly', { cause }), EXPLORER, Q));
      expect(
        validateUnused({ items: [missedItem(THETA, { cause }), reviewer] }, [THETA, REVIEWER], Q),
      ).toEqual([failed(ref(THETA)), missedResult(REVIEWER)]);
      expectFailed(validateRuleFile(ruleOutput([violated({ cause })]), RULE, Q));
    }

    const cause = long(1000);
    expect(validateUsed(usedProblem(ALPHA, 'not_followed', { cause }), ALPHA, Q)?.cause).toBe(
      cause,
    );
    expect(validateUsed(usedProblem(EXPLORER, 'done_poorly', { cause }), EXPLORER, Q)?.cause).toBe(
      cause,
    );
    expect(
      validateUnused({ items: [missedItem(THETA, { cause }), reviewer] }, [THETA, REVIEWER], Q),
    ).toEqual([missedResult(THETA, { cause }), missedResult(REVIEWER)]);
    expect(
      validateRuleFile(ruleOutput([violated({ cause })]), RULE, Q)?.instructions[0]?.cause,
    ).toBe(cause);
  });

  it('T4.64 checks a cause whenever present, also on a result without a problem', () => {
    const reviewer = missedItem(REVIEWER);
    for (const cause of [long(1001), null, 42]) {
      expectFailed(validateUsed(usedFine(ALPHA, { cause }), ALPHA, Q));
      expect(
        validateUnused(
          { items: [notRelevantItem(THETA, { cause }), reviewer] },
          [THETA, REVIEWER],
          Q,
        ),
      ).toEqual([failed(ref(THETA)), missedResult(REVIEWER)]);
      expectFailed(validateRuleFile(ruleOutput([followed({ cause })]), RULE, Q));
    }
  });
});

describe('quote and cause without a problem', () => {
  it('T4.65 drops a valid quote and cause on a result or instruction without a problem', () => {
    const alpha = validateUsed(
      usedFine(ALPHA, { quote: 'Alpha plans changes.', cause: CAUSE }),
      ALPHA,
      Q,
    );
    const explorer = validateUsed(
      usedFine(EXPLORER, { quote: 'Explores the code base.', cause: CAUSE }),
      EXPLORER,
      Q,
    );
    const [theta] = validateUnused(
      { items: [notRelevantItem(THETA, { quote: 'Theta writes release notes.', cause: CAUSE })] },
      [THETA],
      Q,
    );
    const rule = validateRuleFile(
      ruleOutput([followed({ cause: CAUSE }), notApplicable({ cause: CAUSE })]),
      RULE,
      Q,
    );

    for (const result of [alpha, explorer, theta]) {
      expectValid(result);
      expect(result && 'quote' in result).toBe(false);
      expect(result && 'cause' in result).toBe(false);
    }
    expect(rule?.instructions.map((i) => i.quote)).toEqual([
      'Use pnpm, never npm.',
      'Write docs in English.',
    ]);
    for (const instruction of rule?.instructions ?? []) {
      expect('cause' in instruction).toBe(false);
    }
  });

  it("T4.66 checks a quote's shape whenever present, also on a result without a problem", () => {
    expectFailed(validateUsed(usedFine(ALPHA, { quote: ' ' }), ALPHA, Q), 'quote: whitespace only');
    expectFailed(
      validateUsed(usedFine(ETA, { quote: '' }), ETA, Q),
      'quote: not 1 to 1,000 characters',
    );
    const [theta] = validateUnused(
      { items: [notRelevantItem(THETA, { quote: long(1001) })] },
      [THETA],
      Q,
    );
    expect(theta).toEqual(failed(ref(THETA), 'items[0].quote: not 1 to 1,000 characters'));
    // Control: a well-formed quote of any text is accepted and dropped.
    const alpha = validateUsed(usedFine(ALPHA, { quote: 'Ordinary Session text here.' }), ALPHA, Q);
    expectValid(alpha);
    expect(alpha && 'quote' in alpha).toBe(false);
  });

  it('T4.67 needs neither quote nor cause for cannot_judge, and drops both when given', () => {
    const given = [
      { alpha: {}, theta: {}, rule: {} },
      {
        alpha: { quote: 'Alpha plans changes.', cause: CAUSE },
        theta: { quote: 'Theta writes release notes.', cause: CAUSE },
        rule: { cause: CAUSE },
      },
    ];

    for (const extra of given) {
      const alpha = validateUsed(
        usedFine(ALPHA, {
          invocation: 'cannot_judge',
          execution: 'cannot_judge',
          evidence: [],
          ...extra.alpha,
        }),
        ALPHA,
        Q,
      );
      const [theta] = validateUnused(
        { items: [notRelevantItem(THETA, { invocation: 'cannot_judge', ...extra.theta })] },
        [THETA],
        Q,
      );
      const rule = validateRuleFile(
        ruleOutput([followed({ adherence: 'cannot_judge', evidence: [], ...extra.rule })]),
        RULE,
        Q,
      );
      const instruction = rule?.instructions[0];

      for (const result of [alpha, theta]) {
        expect(result?.cannotJudgeCause).toBe('insufficient_evidence');
        for (const key of ['quote', 'cause', 'suggestion']) {
          expect(result && key in result).toBe(false);
        }
      }
      expect(instruction?.cannotJudgeCause).toBe('insufficient_evidence');
      expect(instruction?.quote).toBe('Use pnpm, never npm.');
      for (const key of ['cause', 'suggestion']) {
        expect(instruction && key in instruction).toBe(false);
      }
    }
  });
});

// --- Failure detail (docs/tech/grader.md 1.6) ------------------------------------------------

/** Every failure detail the checks of 1.5 can give, and nothing else. */
const FAILURE_FORMAT =
  /^(items: (no item for this object|listed more than once)|[a-z]+(\[\d+\])?(\.[a-z]+(\[\d+\])?)*: (not an object|not an array|not an allowed label|not a pointer to an event|empty|missing on a problem|not 1 to 1,000 characters|whitespace only))$/;

describe('failure detail', () => {
  const problem = { invocation: 'unwarranted', cause: CAUSE, suggestion: SUGGESTION };

  it('T4.90 builds the grader_failed result of a used object and a Rule File with its failure', () => {
    expect(validateUsed(null, SKILL, S)).toEqual({
      target: { kind: 'skill', name: 'skill-a' },
      reason: GRADER_FAILED_REASON,
      invocation: 'cannot_judge',
      execution: 'cannot_judge',
      evidence: [],
      cannotJudgeCause: 'grader_failed',
      failure: 'output: not an object',
    });
    expect(validateUsed(subagentOutput({ execution: 'followed' }), SUBAGENT, S)).toEqual({
      target: { kind: 'subagent', name: 'agent-x' },
      reason: GRADER_FAILED_REASON,
      invocation: 'cannot_judge',
      execution: 'cannot_judge',
      evidence: [],
      cannotJudgeCause: 'grader_failed',
      failure: 'execution: not an allowed label',
    });
    expect(validateRuleFile(ruleOutput([]), RULE, S)).toEqual({
      target: { kind: 'rule_file', path: '/repo/CLAUDE.md', contentHash: sha256(CONTENT) },
      reason: GRADER_FAILED_REASON,
      instructions: [],
      cannotJudgeCause: 'grader_failed',
      failure: 'instructions: empty',
    });
  });

  it('T4.91 names the field and the phrase of a used output that fails a check', () => {
    const cases: [Obj | null, string][] = [
      [null, 'output: not an object'],
      [
        skillOutput({ invocation: 'missed', cause: CAUSE, suggestion: SUGGESTION }),
        'invocation: not an allowed label',
      ],
      [without(skillOutput(), 'execution'), 'execution: not an allowed label'],
      [skillOutput({ execution: 'done_well' }), 'execution: not an allowed label'],
      [skillOutput({ reason: '' }), 'reason: not 1 to 1,000 characters'],
      [skillOutput({ reason: long(1001) }), 'reason: not 1 to 1,000 characters'],
      [skillOutput({ evidence: '[1]' }), 'evidence: not an array'],
      [skillOutput({ evidence: [[1], [99]] }), 'evidence[1]: not a pointer to an event'],
      [skillOutput({ evidence: [[1.5]] }), 'evidence[0]: not a pointer to an event'],
      [skillOutput({ evidence: [[1, 0]] }), 'evidence[0]: not a pointer to an event'],
      [skillOutput({ evidence: [] }), 'evidence: empty'],
      [without(skillOutput(problem), 'cause'), 'cause: missing on a problem'],
      [without(skillOutput(problem), 'suggestion'), 'suggestion: missing on a problem'],
      [skillOutput({ cause: long(1001) }), 'cause: not 1 to 1,000 characters'],
      [skillOutput({ ...problem, suggestion: 'Narrow it.' }), 'suggestion: not an object'],
      [
        skillOutput({ ...problem, suggestion: { ...SUGGESTION, change: '' } }),
        'suggestion.change: not 1 to 1,000 characters',
      ],
      [
        skillOutput({ ...problem, suggestion: { ...SUGGESTION, reason: long(1001) } }),
        'suggestion.reason: not 1 to 1,000 characters',
      ],
      [skillOutput({ ...problem, quote: null }), 'quote: not 1 to 1,000 characters'],
      [skillOutput({ ...problem, quote: ' \n' }), 'quote: whitespace only'],
    ];

    for (const [output, failure] of cases) {
      expect(FAILURE_FORMAT.test(failure), failure).toBe(true);
      expectFailed(validateUsed(output, SKILL, S), failure);
    }
  });

  it('T4.92 names the field and the phrase of a Rule File output that fails a check', () => {
    const notObject = 'x' as unknown as Obj;
    const cases: [unknown, string][] = [
      ['x', 'output: not an object'],
      [ruleOutput(undefined, { reason: long(1001) }), 'reason: not 1 to 1,000 characters'],
      [{ reason: 'Kept.', instructions: 'x' }, 'instructions: not an array'],
      [ruleOutput([]), 'instructions: empty'],
      [ruleOutput([followed(), notObject]), 'instructions[1]: not an object'],
      [ruleOutput([followed({ quote: '' })]), 'instructions[0].quote: not 1 to 1,000 characters'],
      [
        ruleOutput([followed(), notApplicable({ quote: '\n' })]),
        'instructions[1].quote: whitespace only',
      ],
      [
        ruleOutput([followed({ adherence: 'partly' })]),
        'instructions[0].adherence: not an allowed label',
      ],
      [ruleOutput([followed({ reason: '' })]), 'instructions[0].reason: not 1 to 1,000 characters'],
      [ruleOutput([followed({ evidence: {} })]), 'instructions[0].evidence: not an array'],
      [
        ruleOutput([followed(), notApplicable(), violated({ evidence: [[3], [-1]] })]),
        'instructions[2].evidence[1]: not a pointer to an event',
      ],
      [ruleOutput([followed({ evidence: [] })]), 'instructions[0].evidence: empty'],
      [
        ruleOutput([followed(), notApplicable(), without(violated(), 'cause')]),
        'instructions[2].cause: missing on a problem',
      ],
      [
        ruleOutput([
          followed(),
          notApplicable(),
          violated({ suggestion: { ...SUGGESTION, change: long(1001) } }),
        ]),
        'instructions[2].suggestion.change: not 1 to 1,000 characters',
      ],
    ];

    for (const [output, failure] of cases) {
      expect(FAILURE_FORMAT.test(failure), failure).toBe(true);
      expectFailed(validateRuleFile(output, RULE, S), failure);
    }
  });

  it('T4.93 names the field and the phrase for each failed unused object', () => {
    const cases: [unknown, Obj[]][] = [
      [null, [failed(B, 'output: not an object'), failed(X, 'output: not an object')]],
      [{}, [failed(B, 'items: not an array'), failed(X, 'items: not an array')]],
      [{ items: [itemX()] }, [failed(B, 'items: no item for this object'), resultX]],
      [{ items: ['x', itemX()] }, [failed(B, 'items: no item for this object'), resultX]],
      [
        { items: [itemB(), itemX(), itemB()] },
        [failed(B, 'items: listed more than once'), resultX],
      ],
      [
        { items: [itemX(), itemB({ invocation: 'used_as_needed' })] },
        [failed(B, 'items[1].invocation: not an allowed label'), resultX],
      ],
      [
        { items: [itemB(), itemX({ evidence: [[1], [1.5]] })] },
        [resultB, failed(X, 'items[1].evidence[1]: not a pointer to an event')],
      ],
      [
        { items: [itemB(), itemX({ evidence: [] })] },
        [resultB, failed(X, 'items[1].evidence: empty')],
      ],
      [
        { items: [itemB(), without(itemX(), 'suggestion')] },
        [resultB, failed(X, 'items[1].suggestion: missing on a problem')],
      ],
      [
        { items: [itemB({ reason: long(1001) }), itemX()] },
        [failed(B, 'items[0].reason: not 1 to 1,000 characters'), resultX],
      ],
    ];

    for (const [output, results] of cases) {
      expect(validateUnused(output, [B, X], S)).toEqual(results);
    }
  });

  it('T4.94 puts no text of the output in a failure, also when its values and keys hold a marker', () => {
    const marked = { [MARKER]: MARKER, quote: MARKER, cause: MARKER, suggestion: SUGGESTION };
    const used = [
      validateUsed(skillOutput({ ...marked, invocation: MARKER }), SKILL, S),
      validateUsed(skillOutput({ ...marked, reason: `${MARKER}${long(1000)}` }), SKILL, S),
      validateUsed(skillOutput({ ...marked, evidence: [[MARKER]] }), SKILL, S),
    ];
    const rule = [
      validateRuleFile(ruleOutput([followed({ ...marked, adherence: MARKER })], marked), RULE, S),
      validateRuleFile(ruleOutput([followed({ quote: `${MARKER} `.repeat(200) })]), RULE, S),
      validateRuleFile({ [MARKER]: [], reason: MARKER, instructions: MARKER }, RULE, S),
    ];
    const unused = validateUnused(
      { items: [itemB({ ...marked, invocation: MARKER }), itemX({ ...marked, evidence: MARKER })] },
      [B, X],
      S,
    );

    for (const result of [...used, ...rule, ...unused]) {
      expectFailed(result);
      expect(FAILURE_FORMAT.test(result?.failure ?? ''), result?.failure).toBe(true);
      expect(JSON.stringify(result)).not.toContain(MARKER);
    }
  });
});
