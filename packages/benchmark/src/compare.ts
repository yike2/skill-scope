import type {
  GradeOutput,
  InstructionResult,
  RuleFileResult,
  SkillResult,
  SubagentResult,
} from '@skill-scope/grader';

// Expected labels of the benchmark set and their comparison with Evaluation Results
// (docs/tech/benchmark.md 1.4, 1.5, 3).

/** Case id → labels. */
export type ExpectedLabels = Record<string, ExpectedSession>;

export interface ExpectedSession {
  /** What the case is; for a bad case, its source case and the one change. */
  note: string;
  skills?: Record<string, ExpectedUse>;
  subagents?: Record<string, ExpectedUse>;
  /** Rule File path, as the Session Reader returns it → instructions. */
  ruleFiles?: Record<string, ExpectedInstruction[]>;
}

export interface ExpectedUse {
  invocation: 'used_as_needed' | 'unwarranted' | 'missed' | 'not_relevant';
  /** Only when used; absent = not compared. */
  execution?: 'followed' | 'not_followed' | 'done_well' | 'done_poorly';
  /** Bad cases only: marks the problem label the change creates. */
  planted?: true;
}

export interface ExpectedInstruction {
  /** Occurs exactly once in the first load of the Rule File. */
  quote: string;
  adherence: 'followed' | 'violated' | 'not_applicable';
  planted?: true;
}

/** Every value an expected label can have. */
export type LabelValue =
  | ExpectedUse['invocation']
  | NonNullable<ExpectedUse['execution']>
  | ExpectedInstruction['adherence'];

export type Outcome = 'agree' | 'disagree' | 'cannot_judge' | 'missing';

export interface LabelOutcome {
  /** 'skill <name>', 'subagent <name>' or 'rule_file <path>'. */
  object: string;
  /** The expected quote; only on adherence labels. */
  instruction?: string;
  field: 'invocation' | 'execution' | 'adherence';
  expected: string;
  /** The Grader's label; absent when missing, and for an unlisted expected not_applicable. */
  got?: string;
  outcome: Outcome;
  /** true for the implicit not_relevant of an unlisted unused Skill or Subagent. */
  implicit: boolean;
  planted: boolean;
}

export interface SessionComparison {
  labels: LabelOutcome[];
  /** Results and Grader instructions no expected label covers; counted, never compared. */
  unlabelled: number;
}

export interface Ratio {
  agree: number;
  total: number;
}

export interface Summary {
  /** Explicit expected labels, planted included; implicit ones are not counted. */
  labels: number;
  /** Outcomes of the explicit labels. */
  outcomes: Record<Outcome, number>;
  /** agree / labels × 100; 0 when there are no labels. */
  agreementPercent: number;
  planted: Ratio;
  /** Explicit labels by expected value; only values with at least one label. */
  perLabel: Partial<Record<LabelValue, Ratio>>;
  implicitNotRelevant: Ratio;
  unlabelled: number;
}

/** Compares one case's expected labels with the Grader output (docs/tech/benchmark.md 1.5). */
export function compareSession(expected: ExpectedSession, output: GradeOutput): SessionComparison {
  const results = output.status === 'graded' ? output.results : [];
  const labels: LabelOutcome[] = [];
  let unlabelled = 0;

  /** Adds one label; got undefined = missing unless unlisted is set, and then no got key. */
  function add(
    label: Omit<LabelOutcome, 'got' | 'outcome'>,
    got: string | undefined,
    unlisted = false,
  ): void {
    let outcome: Outcome;
    if (unlisted) outcome = 'agree';
    else if (got === undefined) outcome = 'missing';
    else if (got === 'cannot_judge') outcome = 'cannot_judge';
    else outcome = got === label.expected ? 'agree' : 'disagree';
    labels.push({ ...label, ...(got === undefined ? {} : { got }), outcome });
  }

  // Skills and Subagents, keyed by kind and name.
  const uses = results.filter(
    (r): r is SkillResult | SubagentResult => r.target.kind !== 'rule_file',
  );
  for (const kind of ['skill', 'subagent'] as const) {
    const listed = (kind === 'skill' ? expected.skills : expected.subagents) ?? {};
    for (const [name, want] of Object.entries(listed)) {
      const result = uses.find((r) => r.target.kind === kind && r.target.name === name);
      const object = `${kind} ${name}`;
      // A planted entry marks its problem label: invocation for missed and unwarranted, else
      // execution (not_followed, done_poorly).
      const plantedOnInvocation =
        want.planted === true &&
        (want.invocation === 'missed' || want.invocation === 'unwarranted');
      add(
        {
          object,
          field: 'invocation',
          expected: want.invocation,
          implicit: false,
          planted: plantedOnInvocation,
        },
        result?.invocation,
      );
      if (want.execution !== undefined) {
        add(
          {
            object,
            field: 'execution',
            expected: want.execution,
            implicit: false,
            planted: want.planted === true && !plantedOnInvocation,
          },
          result?.execution,
        );
      }
    }
    for (const result of uses) {
      if (result.target.kind !== kind || Object.hasOwn(listed, result.target.name)) continue;
      if (result.execution !== undefined) {
        unlabelled++; // an unlisted used object
        continue;
      }
      add(
        {
          object: `${kind} ${result.target.name}`,
          field: 'invocation',
          expected: 'not_relevant',
          implicit: true,
          planted: false,
        },
        result.invocation,
      );
    }
  }

  // Rule Files, keyed by path; instructions matched by quote.
  const ruleFiles = results.filter((r): r is RuleFileResult => r.target.kind === 'rule_file');
  const listedFiles = expected.ruleFiles ?? {};
  for (const [path, instructions] of Object.entries(listedFiles)) {
    const result = ruleFiles.find((r) => r.target.path === path);
    const matched = new Set<InstructionResult>();
    for (const want of instructions) {
      let got: string | undefined;
      // An expected not_applicable instruction the Grader did not list agrees (1.5).
      let unlisted = false;
      if (result?.cannotJudgeCause === 'grader_failed') {
        got = 'cannot_judge';
      } else if (result !== undefined) {
        const match = matchInstruction(want.quote, result.instructions);
        if (match !== undefined) matched.add(match);
        got = match?.adherence;
        unlisted = match === undefined && want.adherence === 'not_applicable';
      }
      add(
        {
          object: `rule_file ${path}`,
          instruction: want.quote,
          field: 'adherence',
          expected: want.adherence,
          implicit: false,
          planted: want.planted === true,
        },
        got,
        unlisted,
      );
    }
    if (result !== undefined) unlabelled += result.instructions.length - matched.size;
  }
  unlabelled += ruleFiles.filter((r) => !Object.hasOwn(listedFiles, r.target.path)).length;

  return { labels, unlabelled };
}

/**
 * The Grader instruction an expected snippet matches: the shortest quote containing the snippet;
 * else the longest quote of at least 20 characters the snippet contains; ties to the first.
 */
function matchInstruction(
  snippet: string,
  instructions: InstructionResult[],
): InstructionResult | undefined {
  let best: InstructionResult | undefined;
  for (const i of instructions) {
    if (i.quote.includes(snippet) && (best === undefined || i.quote.length < best.quote.length)) {
      best = i;
    }
  }
  if (best !== undefined) return best;
  for (const i of instructions) {
    if (
      i.quote.length >= 20 &&
      snippet.includes(i.quote) &&
      (best === undefined || i.quote.length > best.quote.length)
    ) {
      best = i;
    }
  }
  return best;
}

/** Totals over the comparisons of a run (docs/tech/benchmark.md 1.5, 1.6). */
export function summarize(comparisons: SessionComparison[]): Summary {
  const outcomes: Record<Outcome, number> = { agree: 0, disagree: 0, cannot_judge: 0, missing: 0 };
  const planted: Ratio = { agree: 0, total: 0 };
  const perLabel: Partial<Record<LabelValue, Ratio>> = {};
  const implicitNotRelevant: Ratio = { agree: 0, total: 0 };
  let labels = 0;
  let unlabelled = 0;

  for (const comparison of comparisons) {
    unlabelled += comparison.unlabelled;
    for (const label of comparison.labels) {
      const agree = label.outcome === 'agree' ? 1 : 0;
      if (label.implicit) {
        implicitNotRelevant.total++;
        implicitNotRelevant.agree += agree;
        continue;
      }
      labels++;
      outcomes[label.outcome]++;
      if (label.planted) {
        planted.total++;
        planted.agree += agree;
      }
      const ratio = (perLabel[label.expected as LabelValue] ??= { agree: 0, total: 0 });
      ratio.total++;
      ratio.agree += agree;
    }
  }

  return {
    labels,
    outcomes,
    agreementPercent: labels === 0 ? 0 : (outcomes.agree / labels) * 100,
    planted,
    perLabel,
    implicitNotRelevant,
    unlabelled,
  };
}
