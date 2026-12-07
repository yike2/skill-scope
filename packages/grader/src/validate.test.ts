import { createHash } from 'node:crypto';

import type { Session, SessionEvent, ToolCallEvent } from '@skill-scope/session-reader';
import { describe, expect, it } from 'vitest';

import type { UnusedTarget, UsedTarget } from './targets.js';
import {
  GRADER_FAILED_REASON,
  validateRuleFile,
  validateUnused,
  validateUsed,
} from './validate.js';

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

function failed(target: Pick<UnusedTarget, 'kind' | 'name'>): Obj {
  return {
    target,
    reason: GRADER_FAILED_REASON,
    invocation: 'cannot_judge',
    evidence: [],
    cannotJudgeCause: 'grader_failed',
  };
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
  expect(validateUsed(skillOutput({ evidence }), SKILL, S)).toBeUndefined();
  expect(validateRuleFile(ruleOutput([followed({ evidence })]), RULE, S)).toBeUndefined();
  expect(validateUnused({ items: [itemB(), itemX({ evidence })] }, [B, X], S)).toEqual([
    resultB,
    failed(X),
  ]);
}

describe('every call kind', () => {
  it('T4.1 reports null, [], a string and {} as invalid without throwing', () => {
    for (const output of [null, [], 'x', {}]) {
      expect(validateUsed(output, SKILL, S)).toBeUndefined();
      expect(validateUsed(output, SUBAGENT, S)).toBeUndefined();
      expect(validateUnused(output, [B, X], S)).toEqual([failed(B), failed(X)]);
      expect(validateRuleFile(output, RULE, S)).toBeUndefined();
    }
  });

  it('T4.2 accepts texts of 1,000 characters and rejects 1,001', () => {
    const problem = { invocation: 'unwarranted', cause: CAUSE };
    for (const n of [1000, 1001]) {
      const ok = n === 1000;
      const check = (value: unknown) =>
        ok ? expect(value).toBeDefined() : expect(value).toBeUndefined();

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

    expect(validateUsed(skillOutput({ reason: '' }), SKILL, S)).toBeUndefined();
    expect(
      validateUsed(
        skillOutput({ ...problem, suggestion: { ...SUGGESTION, change: '' } }),
        SKILL,
        S,
      ),
    ).toBeUndefined();
    expect(
      validateUsed(
        skillOutput({ ...problem, suggestion: { ...SUGGESTION, reason: '' } }),
        SKILL,
        S,
      ),
    ).toBeUndefined();
    // Control: the same output with a valid suggestion passes.
    expect(
      validateUsed(skillOutput({ ...problem, suggestion: SUGGESTION }), SKILL, S),
    ).toBeDefined();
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
      expect(validateUsed(skillOutput({ ...noProblem, suggestion }), SKILL, S)).toBeUndefined();
      expect(validateRuleFile(ruleOutput([followed({ suggestion })]), RULE, S)).toBeUndefined();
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
    expect(validateUsed(without(skillOutput(), 'reason'), SKILL, S)).toBeUndefined();
    expect(validateUsed(without(skillOutput(), 'execution'), SKILL, S)).toBeUndefined();
    expect(validateUsed(without(subagentOutput(), 'execution'), SUBAGENT, S)).toBeUndefined();
    expect(validateUsed(skillOutput({ evidence: '[1]' }), SKILL, S)).toBeUndefined();
    expect(validateUsed(skillOutput({ evidence: { 0: [1] } }), SKILL, S)).toBeUndefined();
  });

  it('T4.8 rejects pointer elements that are not integers of at least 0', () => {
    for (const evidence of BAD_POINTERS.slice(0, 4)) expectBadPointer(evidence);
  });

  it('T4.9 rejects a pointer out of range or through an event that is not a Subagent call', () => {
    for (const evidence of BAD_POINTERS.slice(4)) expectBadPointer(evidence);
    // Control: a pointer through the Subagent call at [11] is valid in every call kind.
    expect(validateUsed(skillOutput({ evidence: [[11, 0]] }), SKILL, S)).toBeDefined();
    expect(
      validateRuleFile(ruleOutput([followed({ evidence: [[11, 0]] })]), RULE, S),
    ).toBeDefined();
    expect(validateUnused({ items: [itemB(), itemX({ evidence: [[11, 0]] })] }, [B, X], S)).toEqual(
      [resultB, { ...resultX, evidence: [[11, 0]] }],
    );
  });

  it('T4.10 rejects an invocation outside the five values', () => {
    expect(validateUsed(skillOutput({ invocation: 'sometimes' }), SKILL, S)).toBeUndefined();
    expect(
      validateUsed(subagentOutput({ invocation: 'USED_AS_NEEDED' }), SUBAGENT, S),
    ).toBeUndefined();
  });

  it('T4.11 rejects an unused label on a used object', () => {
    for (const target of [SKILL, SUBAGENT]) {
      const output = target.kind === 'skill' ? skillOutput : subagentOutput;
      expect(
        validateUsed(
          output({ invocation: 'missed', cause: CAUSE, suggestion: SUGGESTION }),
          target,
          S,
        ),
      ).toBeUndefined();
      expect(validateUsed(output({ invocation: 'not_relevant' }), target, S)).toBeUndefined();
    }
  });

  it('T4.12 rejects an execution label of the other kind', () => {
    expect(validateUsed(skillOutput({ execution: 'done_well' }), SKILL, S)).toBeUndefined();
    expect(validateUsed(subagentOutput({ execution: 'followed' }), SUBAGENT, S)).toBeUndefined();
  });

  it('T4.13 requires evidence unless every label is cannot_judge', () => {
    expect(validateUsed(skillOutput({ evidence: [] }), SKILL, S)).toBeUndefined();
    expect(
      validateUsed(skillOutput({ invocation: 'cannot_judge', evidence: [] }), SKILL, S),
    ).toBeUndefined();
    expect(
      validateUsed(
        skillOutput({ invocation: 'cannot_judge', execution: 'cannot_judge', evidence: [] }),
        SKILL,
        S,
      ),
    ).toBeDefined();
  });

  it('T4.14 rejects a used Skill with unwarranted or not_followed and no suggestion', () => {
    expect(
      validateUsed(skillOutput({ invocation: 'unwarranted', cause: CAUSE }), SKILL, S),
    ).toBeUndefined();
    expect(
      validateUsed(skillOutput({ execution: 'not_followed', cause: CAUSE }), SKILL, S),
    ).toBeUndefined();
    // Control: the same problems with a suggestion are accepted.
    expect(
      validateUsed(
        skillOutput({ invocation: 'unwarranted', cause: CAUSE, suggestion: SUGGESTION }),
        SKILL,
        S,
      ),
    ).toBeDefined();
    expect(
      validateUsed(
        skillOutput({ execution: 'not_followed', cause: CAUSE, suggestion: SUGGESTION }),
        SKILL,
        S,
      ),
    ).toBeDefined();
  });

  it('T4.15 rejects a used Subagent with done_poorly and no suggestion', () => {
    expect(
      validateUsed(subagentOutput({ execution: 'done_poorly', cause: CAUSE }), SUBAGENT, S),
    ).toBeUndefined();
    expect(
      validateUsed(
        subagentOutput({ execution: 'done_poorly', cause: CAUSE, suggestion: SUGGESTION }),
        SUBAGENT,
        S,
      ),
    ).toBeDefined(); // control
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

    expect(result).toBeDefined();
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

  it('T4.31 rejects a quote that is not verbatim, and an empty quote', () => {
    expect(
      validateRuleFile(ruleOutput([followed({ quote: 'Use yarn.' })]), RULE, S),
    ).toBeUndefined();
    expect(
      validateRuleFile(ruleOutput([followed({ quote: 'use pnpm, never npm.' })]), RULE, S),
    ).toBeUndefined();
    expect(validateRuleFile(ruleOutput([followed({ quote: '' })]), RULE, S)).toBeUndefined();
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

  it('T4.33 rejects quotes giving the JSON escapes instead of the characters', () => {
    expect(
      validateRuleFile(ruleOutput([followed({ quote: `${ESC_LT}6.1.0` })]), SPECIAL, S),
    ).toBeUndefined();
    expect(
      validateRuleFile(ruleOutput([followed({ quote: `${ESC_AMP}${ESC_AMP}` })]), SPECIAL, S),
    ).toBeUndefined();
  });

  it('T4.34 rejects no instructions for a non-blank Rule File', () => {
    expect(validateRuleFile(ruleOutput([]), RULE, S)).toBeUndefined();
  });

  it('T4.35 rejects an adherence outside the four values', () => {
    expect(
      validateRuleFile(ruleOutput([followed({ adherence: 'partially_followed' })]), RULE, S),
    ).toBeUndefined();
  });

  it('T4.36 rejects a followed instruction with empty evidence', () => {
    expect(validateRuleFile(ruleOutput([followed({ evidence: [] })]), RULE, S)).toBeUndefined();
  });

  it('T4.37 rejects a violated instruction without a suggestion', () => {
    expect(
      validateRuleFile(ruleOutput([without(violated(), 'suggestion')]), RULE, S),
    ).toBeUndefined();
  });

  it('T4.38 rejects pointers at or after the boundary', () => {
    const bounded = { ...RULE, boundary: 10 };

    expect(
      validateRuleFile(ruleOutput([followed({ evidence: [[10]] })]), bounded, S),
    ).toBeUndefined();
    expect(
      validateRuleFile(ruleOutput([followed({ evidence: [[11, 0]] })]), bounded, S),
    ).toBeUndefined();
    expect(validateRuleFile(ruleOutput([followed({ evidence: [[9]] })]), bounded, S)).toBeDefined();
    // Pointers that fail the other checks stay invalid with a boundary.
    for (const evidence of BAD_POINTERS) {
      expect(validateRuleFile(ruleOutput([followed({ evidence })]), bounded, S)).toBeUndefined();
    }
    // Control: without a boundary the same pointers are valid.
    expect(
      validateRuleFile(ruleOutput([followed({ evidence: [[11, 0]] })]), RULE, S),
    ).toBeDefined();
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

describe('Rule File quote whitespace', () => {
  // List items hard-wrapped onto an indented continuation line, with a space and with a tab.
  const wrapped =
    '# Rules\n\n' +
    '- Keep each commit small and focused, and write its message in the\n  imperative mood.\n' +
    '- Hold TypeScript at <6.1.0 (see the\n\tpeer range) and use * globs.\n' +
    '- Use pnpm, never npm.\n';
  const WRAPPED = { path: '/repo/CLAUDE.md', content: wrapped, contentHash: sha256(wrapped) };

  function quotesOf(quotes: string[]): string[] | undefined {
    const output = ruleOutput(quotes.map((quote) => followed({ quote })));
    return validateRuleFile(output, WRAPPED, S)?.instructions.map((i) => i.quote);
  }

  it("T4.79 accepts a quote joining a wrapped, indented line with one space, storing the file's text", () => {
    const quotes = quotesOf([
      'Keep each commit small and focused, and write its message in the imperative mood.',
    ]);

    expect(quotes).toEqual([
      'Keep each commit small and focused, and write its message in the\n  imperative mood.',
    ]);
    for (const quote of quotes ?? []) expect(wrapped).toContain(quote);
  });

  it('T4.80 matches any run of spaces, tabs and line breaks with any run, keeping exact quotes', () => {
    expect(
      quotesOf([
        'Hold TypeScript at <6.1.0 (see the peer range) and use * globs.',
        'Use  pnpm,\tnever\nnpm.',
        'Use pnpm, never npm.',
      ]),
    ).toEqual([
      'Hold TypeScript at <6.1.0 (see the\n\tpeer range) and use * globs.',
      'Use pnpm, never npm.',
      'Use pnpm, never npm.',
    ]);
    // An exact substring wins over an earlier whitespace match.
    const twice = 'Use\npnpm.\nUse pnpm.';
    const TWICE = { path: '/repo/CLAUDE.md', content: twice, contentHash: sha256(twice) };
    expect(
      validateRuleFile(ruleOutput([followed({ quote: 'Use pnpm.' })]), TWICE, S)?.instructions.map(
        (i) => i.quote,
      ),
    ).toEqual(['Use pnpm.']);
  });

  it('T4.81 still rejects a changed word, an ellipsis, an escape or a missing space', () => {
    for (const quote of [
      'Keep each commit small and focused, and write the message in the imperative mood.',
      'Keep each commit small and focused, … imperative mood.',
      'write its message in ... imperative mood.',
      'write its message in the\\n  imperative mood.',
      'write its message in the\\n imperative mood.',
      'write its message in theimperative mood.',
      `Hold TypeScript at ${ESC_LT}6.1.0 (see the peer range)`,
      'Use pnpm , never npm.',
      // '.' and '*' are not wildcards.
      'Hold.TypeScript at <6.1.0',
      'Use pnpm, never npmm*',
    ]) {
      expect(quotesOf([quote]), quote).toBeUndefined();
    }
    // Control: the same file accepts the joined quote.
    expect(quotesOf(['write its message in the imperative mood.'])).toBeDefined();
  });

  it('T4.82 rejects a quote that is whitespace only, also when it occurs in the file', () => {
    for (const quote of [' ', '\n', ' \n\t ', '\n  ']) {
      expect(quotesOf([quote]), JSON.stringify(quote)).toBeUndefined();
    }
  });

  it('T4.83 keeps Skill and Subagent quotes exact: a joined wrap is rejected', () => {
    const description = 'Use it to plan the work\n  before any code is written.';
    const target: UnusedTarget = { kind: 'skill', name: 'planner', description };
    const item = (quote: string): Obj => ({
      kind: 'skill',
      name: 'planner',
      reason: 'The plan at [1] was made without it.',
      invocation: 'missed',
      evidence: [[1]],
      quote,
      cause: CAUSE,
      suggestion: SUGGESTION,
    });

    expect(
      validateUnused(
        { items: [item('Use it to plan the work before any code is written.')] },
        [target],
        S,
      ),
    ).toEqual([failed({ kind: 'skill', name: 'planner' })]);
    // Control: the exact text is accepted.
    expect(validateUnused({ items: [item(description)] }, [target], S)[0]).toMatchObject({
      invocation: 'missed',
      quote: description,
    });
  });

  it('T4.84 matches a quote over 1,000 characters only exactly', () => {
    // One list item of 300 words, hard-wrapped after every tenth word.
    const words = Array.from({ length: 300 }, (_, i) => `w${i}`);
    const lines = Array.from({ length: 30 }, (_, i) => words.slice(i * 10, i * 10 + 10).join(' '));
    const content = `- ${lines.join('\n  ')}\n`;
    const LONG = { path: '/repo/CLAUDE.md', content, contentHash: sha256(content) };
    const quoteOf = (quote: string) =>
      validateRuleFile(ruleOutput([followed({ quote })]), LONG, S)?.instructions[0]?.quote;
    const joined = words.join(' ');
    expect(joined.length).toBeGreaterThan(1000);

    expect(quoteOf(joined)).toBeUndefined();
    // Controls: the exact text of any length, and a joined quote of at most 1,000 characters.
    const exact = lines.join('\n  ');
    expect(exact.length).toBeGreaterThan(1000);
    expect(quoteOf(exact)).toBe(exact);
    const short = words.slice(0, 100).join(' ');
    expect(short.length).toBeLessThanOrEqual(1000);
    expect(quoteOf(short)).toBe(lines.slice(0, 10).join('\n  '));
  });

  it('T4.85 rejects a quote of about 6,000 words without throwing', () => {
    const quote = 'Use pnpm, never npm. '.repeat(1500);
    expect(quote.split(' ').length).toBeGreaterThan(6000);

    let result: unknown = 'not run';
    expect(() => {
      result = validateRuleFile(ruleOutput([followed({ quote })]), WRAPPED, S);
    }).not.toThrow();
    expect(result).toBeUndefined();
  });

  it('T4.86 treats only spaces, tabs, line breaks, form feeds and vertical tabs as whitespace', () => {
    for (const quote of ['Use pnpm, never npm.', 'Use pnpm,﻿never npm.']) {
      expect(quotesOf([quote]), JSON.stringify(quote)).toBeUndefined();
    }
    // Control: \r, \f and \v are whitespace.
    expect(quotesOf(['Use\r\npnpm,\f\vnever npm.'])).toEqual(['Use pnpm, never npm.']);
  });

  it('T4.87 stores no leading or trailing whitespace of a quote that is matched again', () => {
    expect(quotesOf([' \n Use pnpm,\nnever npm. \t', '\timperative mood.\n'])).toEqual([
      'Use pnpm, never npm.',
      'imperative mood.',
    ]);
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
const GAMMA: UsedTarget = { kind: 'skill', name: 'gamma', uses: [{ at: [6], source: 'unknown' }] };
const DELTA = usedSkill('delta', [[7]]);
const EPSILON = usedSkill('epsilon', [[10, 1]]);
const ZETA = usedSkill('zeta', [[12]]);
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
  gamma: 'draw the diagram first',
  delta: 'Delta call result.',
  epsilon: 'check inputs',
  zeta: 'after an assistant line',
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

describe('quotable text, accepted', () => {
  it('T4.41 accepts a body quote from the meta user event linked to a Skill call', () => {
    expect(withQuote(ALPHA, 'not_followed', 'write the test first')).toEqual(
      usedProblemResult(ALPHA, 'not_followed', { quote: 'write the test first' }),
    );
  });

  it('T4.42 accepts a body quote from the meta event after a typed command', () => {
    expect(withQuote(BETA, 'not_followed', 'keep commits small')?.quote).toBe('keep commits small');
  });

  it('T4.43 accepts a quote from the result of the call at the use', () => {
    expect(withQuote(GAMMA, 'not_followed', 'draw the diagram first')?.quote).toBe(
      'draw the diagram first',
    );
    expect(withQuote(ALPHA, 'not_followed', 'Alpha call result.')?.quote).toBe(
      'Alpha call result.',
    );
  });

  it('T4.44 accepts body quotes of a use inside a Subagent Session', () => {
    expect(withQuote(EPSILON, 'not_followed', 'check inputs')?.quote).toBe('check inputs');
    expect(withQuote(EPSILON, 'not_followed', 'Epsilon call result.')?.quote).toBe(
      'Epsilon call result.',
    );
  });

  it('T4.45 accepts a quote from the description of a used Skill', () => {
    expect(withQuote(ALPHA, 'unwarranted', 'Alpha plans changes.')).toEqual(
      usedProblemResult(ALPHA, 'unwarranted'),
    );
  });

  it('T4.46 accepts the linked body when an assistant event lies between', () => {
    expect(withQuote(ZETA, 'not_followed', 'after an assistant line')?.quote).toBe(
      'after an assistant line',
    );
  });

  it('T4.47 accepts text at each use and rejects text at no use of the Skill', () => {
    expect(withQuote(MULTI, 'not_followed', 'Delta call result.')?.quote).toBe(
      'Delta call result.',
    );
    expect(withQuote(MULTI, 'not_followed', 'Zeta call result.')).toBeUndefined();
    expect(withQuote(MULTI, 'not_followed', 'check inputs')).toBeUndefined();
  });

  it('T4.48 accepts description quotes of a used Subagent and of unused objects', () => {
    expect(withQuote(EXPLORER, 'done_poorly', 'Explores the code base')).toEqual(
      usedProblemResult(EXPLORER, 'done_poorly', { quote: 'Explores the code base' }),
    );
    expect(
      validateUnused({ items: [missedItem(THETA), missedItem(REVIEWER)] }, [THETA, REVIEWER], Q),
    ).toEqual([missedResult(THETA), missedResult(REVIEWER)]);
  });

  it('T4.49 accepts a quote giving < and & themselves, not their escapes', () => {
    expect(withQuote(SPECIAL, 'not_followed', '<6.1.0 &&')?.quote).toBe('<6.1.0 &&');
    expect(withQuote(SPECIAL, 'not_followed', `${ESC_LT}6.1.0`)).toBeUndefined();
    expect(withQuote(SPECIAL, 'not_followed', `${ESC_AMP}${ESC_AMP}`)).toBeUndefined();
  });
});

describe('quotable text, rejected', () => {
  it('T4.50 rejects a meta event before the use', () => {
    expect(withQuote(ALPHA, 'not_followed', 'Early meta text.')).toBeUndefined();
  });

  it('T4.51 rejects a typed user event right after the use', () => {
    // Control: the default problem output for delta is accepted.
    expect(validateUsed(usedProblem(DELTA, 'not_followed'), DELTA, Q)).toBeDefined();
    expect(withQuote(DELTA, 'not_followed', 'Not now.')).toBeUndefined();
  });

  it('T4.52 rejects an unlinked meta event that comes after a typed one', () => {
    expect(withQuote(DELTA, 'not_followed', 'Delta late meta text.')).toBeUndefined();
  });

  it('T4.53 rejects other Session text', () => {
    expect(withQuote(ALPHA, 'not_followed', 'Ordinary Session text here.')).toBeUndefined();
    expect(withQuote(ALPHA, 'not_followed', 'Please plan the change.')).toBeUndefined();
  });

  it("T4.54 rejects another Skill's body", () => {
    expect(withQuote(ALPHA, 'not_followed', 'keep commits small')).toBeUndefined();
  });

  it('T4.55 rejects the top-level event after the spawning call for a use inside a Subagent', () => {
    expect(withQuote(EPSILON, 'not_followed', 'Top-level meta text.')).toBeUndefined();
  });

  it('T4.56 rejects any Session text for a used Subagent', () => {
    for (const quote of ['Child task.', 'Spawn result.', 'Epsilon body: check inputs.']) {
      expect(withQuote(EXPLORER, 'done_poorly', quote)).toBeUndefined();
    }
  });

  it('T4.57 fails only an unused item quoting Session text', () => {
    const theta = missedItem(THETA, { quote: 'Alpha body: write the test first.' });

    expect(validateUnused({ items: [theta, missedItem(REVIEWER)] }, [THETA, REVIEWER], Q)).toEqual([
      failed(ref(THETA)),
      missedResult(REVIEWER),
    ]);
  });

  it('T4.58 rejects any quote for an object with no quotable text', () => {
    expect(withQuote(ETA, 'not_followed', 'Thanks.')).toBeUndefined();
    expect(withQuote(HELPER, 'done_poorly', 'Child task.')).toBeUndefined();
    const silent = missedItem(SILENT, { quote: 'Reviews pull requests.' });
    expect(
      validateUnused({ items: [missedItem(REVIEWER), silent] }, [REVIEWER, SILENT], Q),
    ).toEqual([missedResult(REVIEWER), failed(ref(SILENT))]);
  });

  it('T4.59 accepts a quote of 1,000 characters and rejects 1,001, empty, null and a number', () => {
    expect(withQuote(LONG, 'not_followed', 'd'.repeat(1000))?.quote).toBe('d'.repeat(1000));
    for (const quote of ['d'.repeat(1001), '', null, 42]) {
      expect(withQuote(LONG, 'not_followed', quote)).toBeUndefined();
    }
  });
});

describe('problem without a quote', () => {
  it('T4.60 rejects a problem without a quote when the object has quotable text', () => {
    const cases: [UsedTarget, UsedProblem][] = [
      [ALPHA, 'not_followed'],
      [BETA, 'not_followed'],
      [DELTA, 'not_followed'],
      [EXPLORER, 'done_poorly'],
    ];
    for (const [target, problem] of cases) {
      expect(
        validateUsed(without(usedProblem(target, problem), 'quote'), target, Q),
      ).toBeUndefined();
    }
    const theta = without(missedItem(THETA), 'quote');
    expect(validateUnused({ items: [theta, missedItem(REVIEWER)] }, [THETA, REVIEWER], Q)).toEqual([
      failed(ref(THETA)),
      missedResult(REVIEWER),
    ]);
  });

  it('T4.61 accepts a problem without a quote when the object has no quotable text', () => {
    const eta = validateUsed(usedProblem(ETA, 'not_followed'), ETA, Q);
    const helper = validateUsed(usedProblem(HELPER, 'done_poorly'), HELPER, Q);
    const [silent] = validateUnused({ items: [missedItem(SILENT)] }, [SILENT], Q);

    expect(eta).toEqual(usedProblemResult(ETA, 'not_followed'));
    expect(helper).toEqual(usedProblemResult(HELPER, 'done_poorly'));
    expect(silent).toEqual(missedResult(SILENT));
    for (const result of [eta, helper, silent]) {
      expect(result?.cause).toBe(CAUSE);
      expect(result?.suggestion).toEqual(SUGGESTION);
      expect(result && 'quote' in result).toBe(false);
    }
  });

  it('T4.68 does not count an empty Subagent description as quotable text', () => {
    const blank: UsedTarget = {
      kind: 'subagent',
      name: 'blank',
      description: '',
      uses: [{ at: [10] }],
    };

    const result = validateUsed(usedProblem(blank, 'done_poorly'), blank, Q);

    expect(result).toEqual(usedProblemResult(blank, 'done_poorly'));
    expect(result && 'quote' in result).toBe(false);
  });

  it('T4.69 does not count an empty call result at the use as quotable text', () => {
    // [1] is a Skill call whose result is empty; no meta user event follows it.
    const s = session([user('Go.'), tool('Skill', ''), user('Thanks.')]);
    const empty = usedSkill('empty', [[1]]);

    const result = validateUsed(usedProblem(empty, 'not_followed'), empty, s);

    expect(result).toEqual(usedProblemResult(empty, 'not_followed'));
    expect(result && 'quote' in result).toBe(false);
  });
});

// Two Skills called in parallel: both calls come before both bodies, each body linked to its call.
const P = session([
  user('Use both Skills.'), // [0]
  tool('Skill', 'Launching skill: pa.', undefined, 'toolu_pa'), // [1] use of pa
  tool('Skill', 'Launching skill: pb.', undefined, 'toolu_pb'), // [2] use of pb
  meta('PA body: name the risk.', 'toolu_pa'), // [3]
  meta('PB body: list the files.', 'toolu_pb'), // [4]
  user('Thanks.'), // [5]
]);

const PA = usedSkill('pa', [[1]]);
const PB = usedSkill('pb', [[2]]);

describe('Skill bodies linked to their call', () => {
  /** The not_followed result for a quote against the given Session, or undefined. */
  function quoteIn(target: UsedTarget, s: Session, quote: string) {
    return validateUsed(usedProblem(target, 'not_followed', { quote }), target, s);
  }

  function accepted(target: UsedTarget, quote: string): Obj {
    return usedProblemResult(target, 'not_followed', { quote });
  }

  it("T4.70 accepts each parallel Skill's own body", () => {
    expect(quoteIn(PA, P, 'name the risk')).toEqual(accepted(PA, 'name the risk'));
    expect(quoteIn(PB, P, 'list the files')).toEqual(accepted(PB, 'list the files'));
  });

  it('T4.71 rejects the body of the other Skill of two parallel calls', () => {
    expect(quoteIn(PA, P, 'list the files')).toBeUndefined();
    expect(quoteIn(PB, P, 'name the risk')).toBeUndefined();
  });

  it('T4.72 rejects a meta event linked to another call', () => {
    const s = session([
      user('Go.'), // [0]
      tool('Skill', 'Kappa call result.', undefined, 'toolu_kappa'), // [1] use of kappa
      tool('Read', 'File text.', undefined, 'toolu_read'), // [2]
      meta('Read notice: the file changed.', 'toolu_read'), // [3]
    ]);
    const kappa = usedSkill('kappa', [[1]]);

    expect(quoteIn(kappa, s, 'the file changed')).toBeUndefined();
    // Control: the call result at the use is accepted.
    expect(quoteIn(kappa, s, 'Kappa call result.')).toEqual(accepted(kappa, 'Kappa call result.'));
  });

  it('T4.73 rejects an unlinked meta event after a Skill call, with no fallback', () => {
    const s = session([
      user('Go.'), // [0]
      tool('Skill', undefined, undefined, 'toolu_mu'), // [1] use of mu, no result
      meta('Mu notice: unlinked text.'), // [2]
    ]);
    const mu = usedSkill('mu', [[1]]);

    expect(quoteIn(mu, s, 'unlinked text')).toBeUndefined();
    // No description, no call result, nothing linked: no quotable text, so no quote is needed.
    const result = validateUsed(usedProblem(mu, 'not_followed'), mu, s);
    expect(result).toEqual(usedProblemResult(mu, 'not_followed'));
    expect(result && 'quote' in result).toBe(false);
  });

  it("T4.74 rejects a non-meta user event that carries the call's id", () => {
    const s = session([
      user('Go.'), // [0]
      tool('Skill', 'Nu call result.', undefined, 'toolu_nu'), // [1] use of nu
      { type: 'user', timestamp: TS, text: 'Nu typed text.', meta: false, toolCallId: 'toolu_nu' }, // [2]
    ]);
    const nu = usedSkill('nu', [[1]]);

    expect(quoteIn(nu, s, 'Nu typed text.')).toBeUndefined();
    // Control: the call result at the use is accepted.
    expect(quoteIn(nu, s, 'Nu call result.')).toEqual(accepted(nu, 'Nu call result.'));
  });

  it('T4.75 accepts every meta event linked to the call, not an unlinked one between', () => {
    const s = session([
      user('Go.'), // [0]
      tool('Skill', 'Xi call result.', undefined, 'toolu_xi'), // [1] use of xi
      meta('Xi body: write the plan.', 'toolu_xi'), // [2]
      meta('Unlinked reminder text.'), // [3]
      meta('Xi notice: the plan was updated.', 'toolu_xi'), // [4]
    ]);
    const xi = usedSkill('xi', [[1]]);

    expect(quoteIn(xi, s, 'write the plan')).toEqual(accepted(xi, 'write the plan'));
    expect(quoteIn(xi, s, 'the plan was updated')).toEqual(accepted(xi, 'the plan was updated'));
    expect(quoteIn(xi, s, 'Unlinked reminder text.')).toBeUndefined();
  });

  it('T4.76 rejects a linked meta event in another Session', () => {
    const s = session([
      user('Go.'), // [0]
      tool(
        'Agent',
        'Spawn result.',
        session([
          user('Child task.'), // [1, 0]
          tool('Skill', 'Omicron call result.', undefined, 'toolu_omicron'), // [1, 1] use of omicron
          user('Child done.'), // [1, 2]
        ]),
      ), // [1]
      meta('Omicron stray body.', 'toolu_omicron'), // [2]
    ]);
    const omicron = usedSkill('omicron', [[1, 1]]);

    expect(quoteIn(omicron, s, 'Omicron stray body.')).toBeUndefined();
    // Control: the call result at the use is accepted.
    expect(quoteIn(omicron, s, 'Omicron call result.')).toEqual(
      accepted(omicron, 'Omicron call result.'),
    );
  });

  it("T4.77 rejects a meta event before the use that is linked to the use's call", () => {
    const s = session([
      user('Go.'), // [0]
      meta('Pi early body.', 'toolu_pi'), // [1]
      tool('Skill', 'Pi call result.', undefined, 'toolu_pi'), // [2] use of pi
      user('Thanks.'), // [3]
    ]);
    const pi = usedSkill('pi', [[2]]);

    expect(quoteIn(pi, s, 'Pi early body.')).toBeUndefined();
    // Control: the call result at the use is accepted.
    expect(quoteIn(pi, s, 'Pi call result.')).toEqual(accepted(pi, 'Pi call result.'));
  });

  it('T4.78 rejects a meta event after a typed one for a typed command', () => {
    const s = session([
      user('/rho'), // [0] typed command, use of rho
      user('Not now.'), // [1]
      meta('Rho late body.'), // [2]
    ]);
    const rho: UsedTarget = { kind: 'skill', name: 'rho', uses: [{ at: [0], source: 'user' }] };

    expect(quoteIn(rho, s, 'Rho late body.')).toBeUndefined();
    const result = validateUsed(usedProblem(rho, 'not_followed'), rho, s);
    expect(result).toEqual(usedProblemResult(rho, 'not_followed'));
    expect(result && 'quote' in result).toBe(false);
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
      expect(validateUsed(without(output, 'cause'), target, Q)).toBeUndefined();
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

    expect(
      validateRuleFile(ruleOutput([followed(), without(violated(), 'cause')]), RULE, Q),
    ).toBeUndefined();
    const rule = validateRuleFile(ruleOutput([followed(), violated()]), RULE, Q);
    expect(rule?.instructions[1]?.cause).toBe(CAUSE);
  });

  it('T4.63 rejects a cause that is empty, over 1,000 characters or null, and keeps 1,000', () => {
    const reviewer = missedItem(REVIEWER);
    for (const cause of ['', long(1001), null]) {
      expect(validateUsed(usedProblem(ALPHA, 'not_followed', { cause }), ALPHA, Q)).toBeUndefined();
      expect(
        validateUsed(usedProblem(EXPLORER, 'done_poorly', { cause }), EXPLORER, Q),
      ).toBeUndefined();
      expect(
        validateUnused({ items: [missedItem(THETA, { cause }), reviewer] }, [THETA, REVIEWER], Q),
      ).toEqual([failed(ref(THETA)), missedResult(REVIEWER)]);
      expect(validateRuleFile(ruleOutput([violated({ cause })]), RULE, Q)).toBeUndefined();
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
      expect(validateUsed(usedFine(ALPHA, { cause }), ALPHA, Q)).toBeUndefined();
      expect(
        validateUnused(
          { items: [notRelevantItem(THETA, { cause }), reviewer] },
          [THETA, REVIEWER],
          Q,
        ),
      ).toEqual([failed(ref(THETA)), missedResult(REVIEWER)]);
      expect(validateRuleFile(ruleOutput([followed({ cause })]), RULE, Q)).toBeUndefined();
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
      expect(result).toBeDefined();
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

  it('T4.66 checks a quote whenever present, also on a result without a problem', () => {
    expect(
      validateUsed(usedFine(ALPHA, { quote: 'Ordinary Session text here.' }), ALPHA, Q),
    ).toBeUndefined();
    expect(validateUsed(usedFine(ETA, { quote: 'Thanks.' }), ETA, Q)).toBeUndefined();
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
