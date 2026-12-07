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
