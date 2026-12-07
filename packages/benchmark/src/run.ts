import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { grade } from '@skill-scope/grader';
import type { GradeOutput, ModelUsage } from '@skill-scope/grader';
import { readClaudeCodeSession } from '@skill-scope/session-reader';

import { compareSession, summarize } from './compare.js';
import type { ExpectedLabels, LabelValue, Ratio, SessionComparison } from './compare.js';

// The benchmark start script (docs/tech/benchmark.md): `pnpm benchmark [case …]`.
// It prints labels, times, token counts and failure details only, never Grader text or Session
// text.

const MODEL = 'sonnet';
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SESSIONS_DIR = join(ROOT, 'set', 'sessions');
const RESULTS_DIR = join(ROOT, 'results');
const LABEL_ORDER: LabelValue[] = [
  'used_as_needed',
  'unwarranted',
  'missed',
  'not_relevant',
  'followed',
  'not_followed',
  'done_well',
  'done_poorly',
  'violated',
  'not_applicable',
];

type Tokens = Omit<ModelUsage, 'model'>;

function zeroTokens(): Tokens {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
}

function addTokens(sum: Tokens, usage: Tokens): void {
  sum.input += usage.input;
  sum.output += usage.output;
  sum.cacheRead += usage.cacheRead;
  sum.cacheWrite += usage.cacheWrite;
}

function tokensText(t: Tokens): string {
  return `in ${t.input}, out ${t.output}, cache read ${t.cacheRead}, cache write ${t.cacheWrite}`;
}

function ratioText(r: Ratio): string {
  return `${r.agree}/${r.total}`;
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

const expected = JSON.parse(
  readFileSync(join(ROOT, 'set', 'expected.json'), 'utf8'),
) as ExpectedLabels;

// Every id is checked before any model call.
const args = [...new Set(process.argv.slice(2))];
const unknown = args.filter((id) => !Object.hasOwn(expected, id));
if (unknown.length > 0) {
  console.error(`Unknown case id: ${unknown.join(', ')}`);
  process.exit(1);
}
const ids = (args.length > 0 ? args : Object.keys(expected)).sort();

// Every Session is read before the first grade() call, so a bad log fails before any model spend.
const sessions = await Promise.all(
  ids.map(async (id) => ({
    id,
    session: await readClaudeCodeSession(join(SESSIONS_DIR, `${id}.jsonl`)),
  })),
);

const cases: { id: string; timeMs: number; output: GradeOutput; comparison: SessionComparison }[] =
  [];
const tokensByModel = new Map<string, Tokens>();

for (const { id, session } of sessions) {
  const labels = expected[id];
  if (labels === undefined) continue; // checked above
  const start = performance.now();
  const output = await grade(session, { model: MODEL });
  const timeMs = performance.now() - start;
  const comparison = compareSession(labels, output);
  cases.push({ id, timeMs, output, comparison });

  const tokens = zeroTokens();
  for (const usage of output.status === 'graded' ? output.usage : []) {
    addTokens(tokens, usage);
    const perModel = tokensByModel.get(usage.model) ?? zeroTokens();
    addTokens(perModel, usage);
    tokensByModel.set(usage.model, perModel);
  }

  const explicit = comparison.labels.filter((l) => !l.implicit);
  const agree = explicit.filter((l) => l.outcome === 'agree').length;
  console.log(
    `${id}  ${output.status}  ${seconds(timeMs)}  tokens ${tokensText(tokens)}  ` +
      `agree ${agree}/${explicit.length}`,
  );
  for (const l of explicit) {
    if (l.outcome === 'agree') continue;
    const parts = [
      l.object,
      ...(l.instruction === undefined ? [] : [JSON.stringify(l.instruction)]),
      l.field,
      `expected ${l.expected}`,
      `got ${l.got ?? 'missing'}`,
      ...(l.planted ? ['planted'] : []),
    ];
    console.log(`    ${parts.join('  ')}`);
  }
  // A failure detail holds only fixed phrases, field names and indices (docs/tech/grader.md 1.6).
  for (const result of output.status === 'graded' ? output.results : []) {
    if (result.cannotJudgeCause !== 'grader_failed') continue;
    const { target } = result;
    const name = target.kind === 'rule_file' ? target.path : target.name;
    console.log(`    ${target.kind} ${name}  grader_failed  ${result.failure ?? '-'}`);
  }
}

const summary = summarize(cases.map((c) => c.comparison));
const promptVersion =
  cases.map((c) => c.output).find((o) => o.status === 'graded')?.grader.promptVersion ?? null;
const totalMs = cases.reduce((sum, c) => sum + c.timeMs, 0);

console.log('');
console.log(`model: ${MODEL}`);
console.log(`prompt version: ${promptVersion ?? '-'}`);
console.log(`Sessions: ${cases.length}`);
console.log(
  `agreement: ${summary.outcomes.agree}/${summary.labels} ` +
    `(${summary.agreementPercent.toFixed(1)}%)  planted labels: ${ratioText(summary.planted)}`,
);
console.log(
  `disagree: ${summary.outcomes.disagree}  cannot_judge: ${summary.outcomes.cannot_judge}  ` +
    `missing: ${summary.outcomes.missing}`,
);
console.log('per label:');
for (const value of LABEL_ORDER) {
  const ratio = summary.perLabel[value];
  if (ratio !== undefined) console.log(`    ${value}  ${ratioText(ratio)}`);
}
console.log(`implicit not_relevant: ${ratioText(summary.implicitNotRelevant)}`);
console.log(`unlabelled: ${summary.unlabelled}`);
const meanMs = cases.length === 0 ? 0 : totalMs / cases.length;
console.log(`grading time: total ${seconds(totalMs)}, mean ${seconds(meanMs)}`);
console.log('tokens per model:');
for (const [model, tokens] of tokensByModel) console.log(`    ${model}  ${tokensText(tokens)}`);

// The file holds the full Grader output, which echoes Session text: git-ignored, never printed.
mkdirSync(RESULTS_DIR, { recursive: true });
const file = join(RESULTS_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
writeFileSync(
  file,
  `${JSON.stringify({ model: MODEL, promptVersion, cases, summary }, null, 2)}\n`,
);
console.log(`results file: ${file}`);
