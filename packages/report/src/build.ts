import type {
  EventPath,
  GradeOutput,
  InstructionResult,
  Invocation,
  SkillResult,
  SkippedSession,
  SubagentResult,
  Suggestion,
} from '@skill-scope/grader';

import { estimatedCostUsd } from './cost.ts';

// Merged Evaluation Results per Skill, Subagent and Rule File (docs/tech/report.md 1, 3).

export interface Report {
  conditions: Conditions;
  skills: ObjectSummary[];
  subagents: ObjectSummary[];
  ruleFiles: RuleFileSummary[];
}

export interface Conditions {
  /** Distinct grader.model of the graded Sessions, first seen first. */
  graderModels: string[];
  /** Distinct grader.promptVersion of the graded Sessions, first seen first. */
  promptVersions: string[];
  /** In input order, repeats kept. */
  gradedSessionIds: string[];
  /** estimatedCostUsd of each graded Session, in the order of gradedSessionIds; 0 when absent. */
  gradedSessionCostsUsd: number[];
  /** In input order, repeats kept. */
  skippedSessions: Omit<SkippedSession, 'status'>[];
}

export type Execution = NonNullable<SkillResult['execution'] | SubagentResult['execution']>;
export type Adherence = InstructionResult['adherence'];

/** A Skill or a Subagent, merged by name within its kind. */
export interface ObjectSummary {
  name: string;
  /** Results merged. */
  sessions: number;
  /** Every result, problems included; only labels above 0. */
  invocation: Partial<Record<Invocation, number>>;
  execution: Partial<Record<Execution, number>>;
  /** Results with cannotJudgeCause 'grader_failed'. */
  graderFailed: number;
  /** The failure of each grader_failed result that has one; left out when empty. */
  failures?: GraderFailure[];
  problems: Problem[];
}

/** A Rule File, merged by path; contentHash is not used. */
export interface RuleFileSummary {
  path: string;
  sessions: number;
  /** Every instruction of every result; only labels above 0. */
  adherence: Partial<Record<Adherence, number>>;
  /** Rule File results with cannotJudgeCause 'grader_failed' (no instructions). */
  graderFailed: number;
  failures?: GraderFailure[];
  problems: Problem[];
}

export interface GraderFailure {
  sessionId: string;
  /** The result's failure (docs/tech/grader.md 1.6). */
  failure: string;
}

export interface Problem {
  /** The merge key; absent = problems without a quote. */
  quote?: string;
  occurrences: Occurrence[];
}

export interface Occurrence {
  sessionId: string;
  /** [invocation, execution?] or [adherence]. */
  labels: (Invocation | Execution | Adherence)[];
  /** What the agent did. */
  reason: string;
  evidence: EventPath[];
  cause?: string;
  suggestion?: Suggestion;
}

// Label orders of docs/tech/grader.md 1.4; count keys follow them.
const INVOCATIONS: Invocation[] = [
  'used_as_needed',
  'unwarranted',
  'missed',
  'not_relevant',
  'cannot_judge',
];
const EXECUTIONS: Execution[] = [
  'followed',
  'not_followed',
  'done_well',
  'done_poorly',
  'cannot_judge',
];
const ADHERENCES: Adherence[] = ['followed', 'violated', 'not_applicable', 'cannot_judge'];
const PROBLEMS: string[] = ['missed', 'unwarranted', 'not_followed', 'done_poorly', 'violated'];

type Counts<L extends string> = Partial<Record<L, number>>;

function add<L extends string>(counts: Counts<L>, label: L): void {
  counts[label] = (counts[label] ?? 0) + 1;
}

/** The counts with their keys in label order. */
function inOrder<L extends string>(counts: Counts<L>, order: L[]): Counts<L> {
  const result: Counts<L> = {};
  for (const label of order) {
    const n = counts[label];
    if (n !== undefined) result[label] = n;
  }
  return result;
}

/** The fields an occurrence takes from a result or an instruction. */
interface Found {
  reason: string;
  evidence: EventPath[];
  quote?: string;
  cause?: string;
  suggestion?: Suggestion;
}

/** Adds an occurrence to the problem with the same quote, when the labels hold a problem. */
function addProblem(
  problems: Problem[],
  sessionId: string,
  labels: Occurrence['labels'],
  found: Found,
): void {
  if (!labels.some((l) => PROBLEMS.includes(l))) return;
  const { quote, reason, evidence, cause, suggestion } = found;
  const occurrence: Occurrence = {
    sessionId,
    labels,
    reason,
    evidence,
    ...(cause === undefined ? {} : { cause }),
    ...(suggestion === undefined ? {} : { suggestion }),
  };
  const problem = problems.find((p) => p.quote === quote);
  if (problem === undefined) {
    problems.push({ ...(quote === undefined ? {} : { quote }), occurrences: [occurrence] });
  } else {
    problem.occurrences.push(occurrence);
  }
}

/** Objects with a problem first, then the rest; each group in code-unit order of its key. */
function sorted<T extends { problems: Problem[] }>(
  list: Iterable<T>,
  key: (item: T) => string,
): T[] {
  return [...list].sort((a, b) => {
    const group = Number(b.problems.length > 0) - Number(a.problems.length > 0);
    if (group !== 0) return group;
    const x = key(a);
    const y = key(b);
    return x < y ? -1 : x > y ? 1 : 0;
  });
}

/** Merges the Evaluation Results of the given Grader outputs (docs/tech/report.md 2). */
export function buildReport(outputs: GradeOutput[]): Report {
  const conditions: Conditions = {
    graderModels: [],
    promptVersions: [],
    gradedSessionIds: [],
    gradedSessionCostsUsd: [],
    skippedSessions: [],
  };
  const skills = new Map<string, ObjectSummary>();
  const subagents = new Map<string, ObjectSummary>();
  const ruleFiles = new Map<string, RuleFileSummary>();

  for (const output of outputs) {
    if (output.status === 'skipped') {
      const { sessionId, reason, chars, limit } = output;
      conditions.skippedSessions.push({ sessionId, reason, chars, limit });
      continue;
    }
    const { sessionId, grader } = output;
    if (!conditions.graderModels.includes(grader.model)) {
      conditions.graderModels.push(grader.model);
    }
    if (!conditions.promptVersions.includes(grader.promptVersion)) {
      conditions.promptVersions.push(grader.promptVersion);
    }
    conditions.gradedSessionIds.push(sessionId);
    conditions.gradedSessionCostsUsd.push(estimatedCostUsd(output));

    for (const result of output.results) {
      const failed = result.cannotJudgeCause === 'grader_failed';
      if ('instructions' in result) {
        const { path } = result.target;
        const summary = ruleFiles.get(path) ?? {
          path,
          sessions: 0,
          adherence: {},
          graderFailed: 0,
          problems: [],
        };
        ruleFiles.set(path, summary);
        summary.sessions += 1;
        summary.graderFailed += failed ? 1 : 0;
        if (failed && result.failure !== undefined) {
          (summary.failures ??= []).push({ sessionId, failure: result.failure });
        }
        for (const instruction of result.instructions) {
          add(summary.adherence, instruction.adherence);
          addProblem(summary.problems, sessionId, [instruction.adherence], instruction);
        }
        continue;
      }
      const { name } = result.target;
      const map = result.target.kind === 'skill' ? skills : subagents;
      const summary = map.get(name) ?? {
        name,
        sessions: 0,
        invocation: {},
        execution: {},
        graderFailed: 0,
        problems: [],
      };
      map.set(name, summary);
      summary.sessions += 1;
      summary.graderFailed += failed ? 1 : 0;
      if (failed && result.failure !== undefined) {
        (summary.failures ??= []).push({ sessionId, failure: result.failure });
      }
      add(summary.invocation, result.invocation);
      const labels: Occurrence['labels'] = [result.invocation];
      if (result.execution !== undefined) {
        add(summary.execution, result.execution);
        labels.push(result.execution);
      }
      addProblem(summary.problems, sessionId, labels, result);
    }
  }

  const objects = (map: Map<string, ObjectSummary>): ObjectSummary[] =>
    sorted(map.values(), (o) => o.name).map((o) => ({
      ...o,
      invocation: inOrder(o.invocation, INVOCATIONS),
      execution: inOrder(o.execution, EXECUTIONS),
    }));
  return {
    conditions,
    skills: objects(skills),
    subagents: objects(subagents),
    ruleFiles: sorted(ruleFiles.values(), (r) => r.path).map((r) => ({
      ...r,
      adherence: inOrder(r.adherence, ADHERENCES),
    })),
  };
}
