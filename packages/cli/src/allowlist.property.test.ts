import type {
  EvaluationResult,
  GradeOutput,
  InstructionResult,
  RuleFileResult,
  SkillResult,
  SubagentResult,
  Suggestion,
} from '@skill-scope/grader';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { toUploadOutput } from './allowlist.ts';

// Property tests for the upload allowlist (docs/dev/security.md A06). fast-check may build
// records without a prototype; structuredClone gives the expected values a plain one.

const RUNS = { numRuns: 200 };
const HOME = '/home/u';

// --- Generators of Grader outputs ------------------------------------------------------------

const text = fc.string({ maxLength: 20 });
const evidence = fc.array(fc.array(fc.nat(50), { minLength: 1, maxLength: 3 }), { maxLength: 3 });
const suggestion: fc.Arbitrary<Suggestion> = fc.record({ change: text, reason: text });
/** Rule File paths outside HOME, so the path is uploaded as it is. */
const rulePath = text.map((rest) => `/srv/${rest}`);

const skill: fc.Arbitrary<SkillResult> = fc.record(
  {
    target: fc.record({ kind: fc.constant('skill' as const), name: text }),
    reason: text,
    invocation: fc.constantFrom(
      'used_as_needed',
      'missed',
      'unwarranted',
      'not_relevant',
      'cannot_judge',
    ),
    execution: fc.constantFrom('followed', 'not_followed', 'cannot_judge'),
    evidence,
    cannotJudgeCause: fc.constantFrom('grader_failed', 'insufficient_evidence'),
    failure: text,
    quote: text,
    cause: text,
    suggestion,
  },
  { requiredKeys: ['target', 'reason', 'invocation', 'evidence'] },
);

const subagent: fc.Arbitrary<SubagentResult> = fc.record(
  {
    target: fc.record({ kind: fc.constant('subagent' as const), name: text }),
    reason: text,
    invocation: fc.constantFrom('used_as_needed', 'missed', 'not_relevant'),
    execution: fc.constantFrom('done_well', 'done_poorly', 'cannot_judge'),
    evidence,
    cannotJudgeCause: fc.constantFrom('grader_failed', 'insufficient_evidence'),
    failure: text,
    quote: text,
    cause: text,
    suggestion,
  },
  { requiredKeys: ['target', 'reason', 'invocation', 'evidence'] },
);

const instruction: fc.Arbitrary<InstructionResult> = fc.record(
  {
    quote: text,
    reason: text,
    adherence: fc.constantFrom('followed', 'violated', 'not_applicable', 'cannot_judge'),
    evidence,
    cannotJudgeCause: fc.constant('insufficient_evidence' as const),
    cause: text,
    suggestion,
  },
  { requiredKeys: ['quote', 'reason', 'adherence', 'evidence'] },
);

const ruleFile: fc.Arbitrary<RuleFileResult> = fc.record(
  {
    target: fc.record({
      kind: fc.constant('rule_file' as const),
      path: rulePath,
      contentHash: fc.stringMatching(/^[0-9a-f]{64}$/),
    }),
    reason: text,
    instructions: fc.array(instruction, { maxLength: 3 }),
    cannotJudgeCause: fc.constant('grader_failed' as const),
    failure: text,
  },
  { requiredKeys: ['target', 'reason', 'instructions'] },
);

const usageRow = fc.record({
  model: text,
  input: fc.nat(),
  output: fc.nat(),
  cacheRead: fc.nat(),
  cacheWrite: fc.nat(),
});

const output: fc.Arbitrary<GradeOutput> = fc.oneof(
  fc.record(
    {
      status: fc.constant('graded' as const),
      sessionId: text,
      grader: fc.record({ model: text, promptVersion: text }),
      usage: fc.array(usageRow, { maxLength: 2 }),
      estimatedCostUsd: fc.double({ min: 0, max: 100, noNaN: true }),
      results: fc.array(fc.oneof(skill, subagent, ruleFile), { maxLength: 4 }),
    },
    { requiredKeys: ['status', 'sessionId', 'grader', 'usage', 'results'] },
  ),
  fc.record({
    status: fc.constant('skipped' as const),
    sessionId: text,
    reason: fc.constant('session_too_long' as const),
    chars: fc.nat(),
    limit: fc.nat(),
  }),
);

// --- The allowed keys of each object, from the GradeOutput type ------------------------------

const KEYS = {
  graded: ['status', 'sessionId', 'grader', 'usage', 'estimatedCostUsd', 'results'],
  skipped: ['status', 'sessionId', 'reason', 'chars', 'limit'],
  grader: ['model', 'promptVersion'],
  usage: ['model', 'input', 'output', 'cacheRead', 'cacheWrite'],
  objectResult: [
    'target',
    'reason',
    'invocation',
    'execution',
    'evidence',
    'cannotJudgeCause',
    'failure',
    'quote',
    'cause',
    'suggestion',
  ],
  objectTarget: ['kind', 'name'],
  ruleFile: ['target', 'reason', 'instructions', 'cannotJudgeCause', 'failure'],
  ruleTarget: ['kind', 'path', 'contentHash'],
  instruction: [
    'quote',
    'reason',
    'adherence',
    'evidence',
    'cannotJudgeCause',
    'cause',
    'suggestion',
  ],
  suggestion: ['change', 'reason'],
};

type Loose = Record<string, unknown>;

/** Extra keys with planted values, none of them an allowed key of that object. */
function extras(allowed: string[]): fc.Arbitrary<Loose> {
  return fc.dictionary(
    fc.string({ minLength: 1, maxLength: 8 }).filter((k) => !allowed.includes(k)),
    fc.oneof(fc.string(), fc.object()),
    { maxKeys: 3, noNullPrototype: true },
  );
}

/** The output with extra keys added to every object of it, as a hostile or newer Grader might. */
function withExtras(o: GradeOutput): fc.Arbitrary<GradeOutput> {
  const add = <T extends object>(value: T, allowed: string[]): fc.Arbitrary<T> =>
    extras(allowed).map((extra) => ({ ...extra, ...value }));
  if (o.status === 'skipped') return add(o, KEYS.skipped);
  const suggestionOf = (s: Suggestion | undefined) =>
    s === undefined ? fc.constant(undefined) : add(s, KEYS.suggestion);
  const resultOf = (r: EvaluationResult): fc.Arbitrary<EvaluationResult> => {
    if ('instructions' in r) {
      return fc
        .tuple(
          add(r.target, KEYS.ruleTarget),
          fc.tuple(
            ...r.instructions.map((i) =>
              suggestionOf(i.suggestion).chain((s) =>
                add({ ...i, ...(s === undefined ? {} : { suggestion: s }) }, KEYS.instruction),
              ),
            ),
          ),
        )
        .chain(([target, instructions]) =>
          add({ ...r, target, instructions } as RuleFileResult, KEYS.ruleFile),
        );
    }
    return fc
      .tuple(add(r.target, KEYS.objectTarget), suggestionOf(r.suggestion))
      .chain(([target, s]) =>
        add(
          { ...r, target, ...(s === undefined ? {} : { suggestion: s }) } as EvaluationResult,
          KEYS.objectResult,
        ),
      );
  };
  return fc
    .tuple(
      add(o.grader, KEYS.grader),
      fc.tuple(...o.usage.map((u) => add(u, KEYS.usage))),
      fc.tuple(...o.results.map(resultOf)),
    )
    .chain(([grader, usage, results]) => add({ ...o, grader, usage, results }, KEYS.graded));
}

/** An output and the same output with extra keys at every level. */
const outputWithExtras = output.chain((clean) =>
  withExtras(clean).map((dirty) => ({ clean, dirty })),
);

/** Every key of the uploaded output, with the allowed keys of the object it sits in. */
function keyProblems(o: GradeOutput): string[] {
  const problems: string[] = [];
  const check = (value: unknown, allowed: string[], where: string): void => {
    for (const key of Object.keys(value as Loose)) {
      if (!allowed.includes(key)) problems.push(`${where}.${key}`);
    }
  };
  if (o.status === 'skipped') {
    check(o, KEYS.skipped, 'output');
    return problems;
  }
  check(o, KEYS.graded, 'output');
  check(o.grader, KEYS.grader, 'grader');
  for (const u of o.usage) check(u, KEYS.usage, 'usage');
  for (const r of o.results) {
    if ('instructions' in r) {
      check(r, KEYS.ruleFile, 'ruleFile');
      check(r.target, KEYS.ruleTarget, 'ruleFile.target');
      for (const i of r.instructions) {
        check(i, KEYS.instruction, 'instruction');
        if (i.suggestion !== undefined) check(i.suggestion, KEYS.suggestion, 'suggestion');
      }
    } else {
      check(r, KEYS.objectResult, 'result');
      check(r.target, KEYS.objectTarget, 'result.target');
      if (r.suggestion !== undefined) check(r.suggestion, KEYS.suggestion, 'suggestion');
    }
  }
  return problems;
}

/** A copy of the object without the given keys. */
function omit<T extends object>(value: T, keys: string[]): T {
  const copy = { ...value } as Loose;
  for (const key of keys) delete copy[key];
  return copy as T;
}

/** The clean output as it is uploaded without consent: model-written text empty or left out. */
function withoutText(o: GradeOutput): GradeOutput {
  if (o.status === 'skipped') return o;
  return {
    ...o,
    results: o.results.map((r): EvaluationResult => {
      if ('instructions' in r) {
        return {
          ...r,
          reason: '',
          instructions: r.instructions.map((i) => ({
            ...omit(i, ['cause', 'suggestion']),
            quote: '',
            reason: '',
          })),
        };
      }
      return { ...omit(r, ['quote', 'cause', 'suggestion']), reason: '' };
    }),
  };
}

describe('toUploadOutput properties (docs/dev/security.md A06)', () => {
  it('ALLOW-P1: no key outside GradeOutput is kept, with or without consent', () => {
    fc.assert(
      fc.property(outputWithExtras, fc.boolean(), ({ dirty }, consent) => {
        expect(keyProblems(toUploadOutput(dirty, consent, HOME))).toEqual([]);
      }),
      RUNS,
    );
  });

  it('ALLOW-P2: with consent the output is the input without its extra keys', () => {
    fc.assert(
      fc.property(outputWithExtras, ({ clean, dirty }) => {
        expect(toUploadOutput(dirty, true, HOME)).toStrictEqual(structuredClone(clean));
      }),
      RUNS,
    );
  });

  it('ALLOW-P3: without consent the model-written text is empty or absent, the rest kept', () => {
    fc.assert(
      fc.property(outputWithExtras, ({ clean, dirty }) => {
        expect(toUploadOutput(dirty, false, HOME)).toStrictEqual(
          structuredClone(withoutText(clean)),
        );
      }),
      RUNS,
    );
  });

  it('ALLOW-P4: the input is not changed', () => {
    fc.assert(
      fc.property(outputWithExtras, fc.boolean(), ({ dirty }, consent) => {
        const before = structuredClone(dirty);
        toUploadOutput(dirty, consent, HOME);
        expect(dirty).toStrictEqual(before);
      }),
      RUNS,
    );
  });

  // --- The home prefix of a Rule File path -----------------------------------------------------

  const segment = fc.string({ unit: fc.constantFrom('a', 'b', 'U', '.', '-', ' '), minLength: 1 });
  const home = fc
    .tuple(fc.array(segment, { minLength: 1, maxLength: 3 }), fc.constantFrom('', '/', '//'))
    .map(([segments, trailing]) => `/${segments.join('/')}${trailing}`);
  /** Paths built from the home folder: inside it, equal to it, sharing a prefix only, or apart. */
  const pathNear = (h: string): fc.Arbitrary<string> => {
    const bare = h.replace(/\/+$/, '');
    return fc.oneof(
      fc.constant(bare),
      fc.constant(`${bare}/`),
      segment.map((s) => `${bare}/${s}`),
      segment.map((s) => `${bare}${s}/x`),
      segment.map((s) => `${bare.slice(0, -1)}${s}`),
      segment.map((s) => `/${s}${bare}`),
      fc.string(),
    );
  };

  function uploadedPath(path: string, homeFolder: string, consent: boolean): string {
    const result: RuleFileResult = {
      target: { kind: 'rule_file', path, contentHash: 'c'.repeat(64) },
      reason: 'r',
      instructions: [],
    };
    const uploaded = toUploadOutput(
      {
        status: 'graded',
        sessionId: 's',
        grader: { model: 'm', promptVersion: 'v' },
        usage: [],
        results: [result],
      },
      consent,
      homeFolder,
    );
    if (uploaded.status !== 'graded') throw new Error('not graded');
    const uploadedResult = uploaded.results[0] as RuleFileResult;
    return uploadedResult.target.path;
  }

  it('ALLOW-P5: a path becomes ~ + rest only on a whole-segment home prefix, else stays', () => {
    fc.assert(
      fc.property(
        home.chain((h) => fc.tuple(fc.constant(h), pathNear(h))),
        fc.boolean(),
        ([h, path], consent) => {
          const bare = h.replace(/\/+$/, '');
          const uploaded = uploadedPath(path, h, consent);
          if (path === bare || path.startsWith(`${bare}/`)) {
            expect(uploaded).toBe(`~${path.slice(bare.length)}`);
          } else {
            expect(uploaded).toBe(path);
          }
        },
      ),
      RUNS,
    );
  });

  it('ALLOW-P6: an empty home or / replaces nothing', () => {
    fc.assert(
      fc.property(fc.constantFrom('', '/', '//'), fc.string(), (h, path) => {
        expect(uploadedPath(path, h, false)).toBe(path);
      }),
      RUNS,
    );
  });
});
