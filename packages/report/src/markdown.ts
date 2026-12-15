import type { Occurrence, Problem, Report } from './build.ts';
import { formatUsd } from './cost.ts';
import { LABEL_DESCRIPTIONS } from './labels.ts';
import type { LabelField } from './labels.ts';

export interface MarkdownOptions {
  /** Show cannot_judge counts, Grader failed and failure details (docs/tech/report.md 1.6). */
  dev?: boolean;
}

// Markdown text of a Report (docs/tech/report.md 1.6, 1.7). Every value goes through code(),
// block() or prose(), so model output renders as text.

const LINE_BREAK = /\r\n|\r|\n/g;

/** The length of the longest run of backticks in the text, 0 when there is none. */
function longestTicks(text: string): number {
  return (text.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 0);
}

/** An inline code span for names, paths, Session IDs, model and prompt version. */
function code(text: string): string {
  const flat = text.replace(LINE_BREAK, ' ');
  const ticks = '`'.repeat(longestTicks(flat) + 1);
  const pad = flat.startsWith('`') || flat.endsWith('`') ? ' ' : '';
  return `${ticks}${pad}${flat}${pad}${ticks}`;
}

/** A fenced code block for a quote. */
function block(text: string): string {
  const fence = '`'.repeat(Math.max(3, longestTicks(text) + 1));
  return `${fence}text\n${text}\n${fence}`;
}

/** Model prose on one line, with the Markdown characters escaped. */
function prose(text: string): string {
  return text.replace(LINE_BREAK, ' ').replace(/[\\`*_[\]<>&~$|]/g, '\\$&');
}

/** "- Grader model: `x`", with the plural label for several values and "none" for none. */
function listLine(one: string, many: string, values: string[]): string {
  const label = values.length > 1 ? many : one;
  return `- ${label}: ${values.length === 0 ? 'none' : values.join(', ')}`;
}

function conditions(report: Report): string {
  const { graderModels, promptVersions, gradedSessionIds, gradedSessionCostsUsd, skippedSessions } =
    report.conditions;
  // Amounts sit in code spans, so GitHub does not render text between two `$` as math.
  const graded = gradedSessionIds.map(
    (id, i) => `${code(id)} (${code(formatUsd(gradedSessionCostsUsd[i] ?? 0))})`,
  );
  const total = gradedSessionCostsUsd.reduce((sum, usd) => sum + usd, 0);
  const skipped = skippedSessions.map(
    (s) => `${code(s.sessionId)} (${s.reason}: ${s.chars} characters, limit ${s.limit})`,
  );
  return [
    listLine('Grader model', 'Grader models', graderModels.map(code)),
    listLine('Prompt version', 'Prompt versions', promptVersions.map(code)),
    `- Graded Sessions (${graded.length}): ${graded.join(', ') || 'none'}`,
    `- Estimated cost: ${code(formatUsd(total))}, the API price of the tokens; with a Claude subscription it is not money charged.`,
    `- Skipped Sessions (${skipped.length}): ${skipped.join(', ') || 'none'}`,
  ].join('\n');
}

/**
 * "2 Sessions. invocation: missed 1, not_relevant 1." Only with dev: cannot_judge and
 * "Grader failed: N." (docs/tech/report.md 1.6).
 */
function countsLine(
  sessions: number,
  fields: [string, Partial<Record<string, number>>][],
  graderFailed: number,
  dev: boolean,
): string {
  const parts = [`${sessions} ${sessions === 1 ? 'Session' : 'Sessions'}.`];
  for (const [field, counts] of fields) {
    const entries = Object.entries(counts)
      .filter(([label]) => dev || label !== 'cannot_judge')
      .map(([label, n]) => `${label} ${n ?? 0}`);
    if (entries.length > 0) parts.push(`${field}: ${entries.join(', ')}.`);
  }
  if (dev && graderFailed > 0) parts.push(`Grader failed: ${graderFailed}.`);
  return parts.join(' ');
}

/** The paragraphs of one problem. */
function problemBlocks(problem: Problem, number: number): string[] {
  const { quote, occurrences } = problem;
  const session = (o: Occurrence): string => `- Session ${code(o.sessionId)}`;
  const did = occurrences.map((o) => {
    const at = o.evidence.map((path) => `[${path.join(', ')}]`).join(', ');
    return `${session(o)} at ${at} (${o.labels.join(', ')}): ${prose(o.reason)}`;
  });
  const causes = occurrences.flatMap((o) =>
    o.cause === undefined ? [] : [`${session(o)}: ${prose(o.cause)}`],
  );
  const changes = occurrences.flatMap((o) =>
    o.suggestion === undefined
      ? []
      : [`${session(o)}: ${prose(o.suggestion.change)} Why: ${prose(o.suggestion.reason)}`],
  );
  return [
    `#### Problem ${number}`,
    ...(quote === undefined ? ['Quote: none.'] : ['Quote:', block(quote)]),
    'What the agent did:',
    did.join('\n'),
    ...(causes.length === 0 ? [] : ['Likely cause:', causes.join('\n')]),
    ...(changes.length === 0 ? [] : ['Suggested change:', changes.join('\n')]),
  ];
}

/** A Skill, Subagent or Rule File as the section of a kind needs it. */
interface Entry {
  name: string;
  counts: string;
  problems: Problem[];
}

/** The paragraphs of the section of one kind. */
function kindBlocks(title: string, entries: Entry[]): string[] {
  if (entries.length === 0) return [`## ${title}`, 'None graded.'];
  const withProblems = entries.filter((e) => e.problems.length > 0);
  const without = entries.filter((e) => e.problems.length === 0);
  return [
    `## ${title}`,
    ...withProblems.flatMap((e) => [
      `### ${code(e.name)}`,
      e.counts,
      ...e.problems.flatMap((p, i) => problemBlocks(p, i + 1)),
    ]),
    ...(without.length === 0
      ? []
      : ['### Without problems', without.map((e) => `- ${code(e.name)}: ${e.counts}`).join('\n')]),
  ];
}

/**
 * The "## Labels" legend: each label the text shows, in a counts line (cannot_judge only with dev)
 * or an occurrence, with its field and description; in field order, then label order (1.6, 1.8).
 * None when the text shows no label.
 */
function legendBlocks(report: Report, dev: boolean): string[] {
  const shown = new Set<string>();
  const show = (field: LabelField, labels: string[]): void => {
    for (const label of labels) shown.add(`${field} ${label}`);
  };
  const counted = (counts: Partial<Record<string, number>>): string[] =>
    Object.keys(counts).filter((label) => dev || label !== 'cannot_judge');
  for (const o of [...report.skills, ...report.subagents]) {
    show('invocation', counted(o.invocation));
    show('execution', counted(o.execution));
    for (const { labels } of o.problems.flatMap((p) => p.occurrences)) {
      show('invocation', labels.slice(0, 1));
      show('execution', labels.slice(1));
    }
  }
  for (const r of report.ruleFiles) {
    show('adherence', counted(r.adherence));
    for (const { labels } of r.problems.flatMap((p) => p.occurrences)) show('adherence', labels);
  }
  const lines = (Object.keys(LABEL_DESCRIPTIONS) as LabelField[]).flatMap((field) =>
    Object.entries(LABEL_DESCRIPTIONS[field])
      .filter(([label]) => shown.has(`${field} ${label}`))
      .map(([label, text]) => `- ${label} (${field}): ${text}`),
  );
  return lines.length === 0 ? [] : ['## Labels', lines.join('\n')];
}

/** The Report as Markdown, ending with one newline. */
export function renderMarkdown(report: Report, { dev = false }: MarkdownOptions = {}): string {
  const objects = (list: Report['skills']): Entry[] =>
    list.map((o) => ({
      name: o.name,
      counts: countsLine(
        o.sessions,
        [
          ['invocation', o.invocation],
          ['execution', o.execution],
        ],
        o.graderFailed,
        dev,
      ),
      problems: o.problems,
    }));
  const ruleFiles: Entry[] = report.ruleFiles.map((r) => ({
    name: r.path,
    counts: countsLine(r.sessions, [['adherence', r.adherence]], r.graderFailed, dev),
    problems: r.problems,
  }));
  const blocks = [
    '# Evaluation Results',
    '## Conditions',
    conditions(report),
    ...kindBlocks('Skills', objects(report.skills)),
    ...kindBlocks('Subagents', objects(report.subagents)),
    ...kindBlocks('Rule Files', ruleFiles),
    ...legendBlocks(report, dev),
  ];
  if (dev) {
    // Skills, then Subagents, then Rule Files, in object order (1.6).
    const failures = [
      ...report.skills.map((o) => ['Skill', o.name, o.failures] as const),
      ...report.subagents.map((o) => ['Subagent', o.name, o.failures] as const),
      ...report.ruleFiles.map((r) => ['Rule File', r.path, r.failures] as const),
    ].flatMap(([kind, name, list]) =>
      (list ?? []).map(
        (f) => `- ${kind} ${code(name)} in Session ${code(f.sessionId)}: ${code(f.failure)}`,
      ),
    );
    blocks.push('## Grader Failures', failures.length === 0 ? 'None.' : failures.join('\n'));
  }
  return `${blocks.join('\n\n')}\n`;
}
