import type { Occurrence, Problem, Report } from '@skill-scope/report';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { improvePrompt } from './improve-prompt.ts';
import type { MachineNode } from './report-tree.ts';

// Property tests for the escaping of the copy prompt (docs/tech/web.md 1.6).

const RUNS = { numRuns: 200 };

/** The characters improvePrompt promises to escape (docs/tech/web.md 1.6). */
const ESCAPED = /[`\u007f-\u009f\p{Cf}\p{Co}\p{Variation_Selector}\u2028\u2029]/u;

/** Backticks and invisible characters of each escaped class, astral ones included. */
const TRICKY = [
  '`',
  '```',
  '\u007f',
  '\u0085',
  '\u009f',
  '\u200b',
  '\u200e',
  '\u202e',
  '\u2066',
  '\ufeff',
  '\u{e0001}',
  '\ue000',
  '\u{f0000}',
  '\ufe0f',
  '\u{e0100}',
  '\u2028',
  '\u2029',
  'a',
  ' ',
  '"',
  '\\',
  '\n',
];

/** Any text, often holding characters that must be escaped. */
const text: fc.Arbitrary<string> = fc.oneof(
  fc.string({ unit: 'binary', maxLength: 20 }),
  fc.array(fc.constantFrom(...TRICKY), { maxLength: 10 }).map((parts) => parts.join('')),
);

const occurrence: fc.Arbitrary<Occurrence> = fc.record(
  {
    sessionId: text,
    labels: fc.constant(['violated' as const]),
    reason: fc.oneof(fc.constant(''), text),
    evidence: fc.constant([[1]]),
    cause: text,
    suggestion: fc.record({ change: text, reason: text }),
  },
  { requiredKeys: ['sessionId', 'labels', 'reason', 'evidence'] },
);

const problem: fc.Arbitrary<Problem> = fc.record(
  { quote: text, occurrences: fc.array(occurrence, { minLength: 1, maxLength: 2 }) },
  { requiredKeys: ['occurrences'] },
);

const problems = fc.array(problem, { maxLength: 2 });

const object = fc.record({ name: text, problems }).map(({ name, problems: p }) => ({
  name,
  sessions: 1,
  invocation: {},
  execution: {},
  graderFailed: 0,
  problems: p,
}));

const report: fc.Arbitrary<Report> = fc
  .record({
    skills: fc.array(object, { maxLength: 2 }),
    subagents: fc.array(object, { maxLength: 2 }),
    ruleFiles: fc.array(
      fc.record({ path: text, problems }).map(({ path, problems: p }) => ({
        path,
        sessions: 1,
        adherence: {},
        graderFailed: 0,
        problems: p,
      })),
      { maxLength: 2 },
    ),
  })
  .map((r) => ({
    conditions: {
      graderModels: [],
      promptVersions: [],
      gradedSessionIds: [],
      gradedSessionCostsUsd: [],
      skippedSessions: [],
    },
    ...r,
  }));

const runtime: fc.Arbitrary<MachineNode['runtime']> = fc.oneof(
  fc.constant(null),
  text.map((name) => ({ id: 'rt', name, createdAt: '2026-12-05T09:00:00.000Z', revoked: false })),
);

// Fixed text of the prompt that holds backticks on purpose.
const FENCE_OPEN = '```json\n';
const FENCE_CLOSE = '\n```\n';
const COMMAND = '`skill-scope report`';

describe('improvePrompt properties (docs/tech/web.md 1.6)', () => {
  it('PROMPT-P1: outside its fixed text, the prompt holds none of the escaped characters', () => {
    fc.assert(
      fc.property(runtime, fc.array(report, { minLength: 1, maxLength: 2 }), (rt, reports) => {
        const prompt = improvePrompt(rt, reports);
        fc.pre(prompt !== '');
        const open = prompt.indexOf(FENCE_OPEN);
        expect(prompt.endsWith(FENCE_CLOSE)).toBe(true);
        const before = prompt.slice(0, open).split(COMMAND).join('');
        const json = prompt.slice(open + FENCE_OPEN.length, -FENCE_CLOSE.length);
        expect(before).not.toMatch(ESCAPED);
        expect(json).not.toMatch(ESCAPED);
      }),
      RUNS,
    );
  });

  it('PROMPT-P2: the JSON block parses back to every name, path and text it was given', () => {
    fc.assert(
      fc.property(fc.array(report, { minLength: 1, maxLength: 2 }), (reports) => {
        const prompt = improvePrompt(null, reports);
        fc.pre(prompt !== '');
        const open = prompt.indexOf(FENCE_OPEN) + FENCE_OPEN.length;
        const data = JSON.parse(prompt.slice(open, -FENCE_CLOSE.length)) as {
          name?: string;
          path?: string;
          problems: { quote?: string; occurrences: Partial<Occurrence>[] }[];
        }[];
        const given = reports.flatMap((r) => [
          ...r.skills.filter((s) => s.problems.length > 0),
          ...r.subagents.filter((s) => s.problems.length > 0),
          ...r.ruleFiles.filter((f) => f.problems.length > 0),
        ]);
        const keys = new Set(data.map((o) => o.name ?? o.path));
        for (const o of given) expect(keys).toContain('name' in o ? o.name : o.path);
        const texts = new Set(
          data.flatMap((o) =>
            o.problems.flatMap((p) => [
              ...(p.quote === undefined ? [] : [p.quote]),
              ...p.occurrences.flatMap((x) => [x.sessionId, x.reason, x.cause]),
            ]),
          ),
        );
        for (const o of given) {
          for (const p of o.problems) {
            if (p.quote !== undefined && p.quote !== '') expect(texts).toContain(p.quote);
            for (const x of p.occurrences) {
              expect(texts).toContain(x.sessionId);
              if (x.reason !== '') expect(texts).toContain(x.reason);
            }
          }
        }
      }),
      RUNS,
    );
  });
});
