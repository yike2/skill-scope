import type { Session } from '@skill-scope/session-reader';

import { resolvePath } from './render.js';
import type {
  EventPath,
  InstructionResult,
  Invocation,
  RuleFileResult,
  SkillResult,
  SubagentResult,
  Suggestion,
} from './result.js';
import type { RuleFileTarget, UnusedTarget, UsedTarget } from './targets.js';

// Checks of every model output in code (docs/tech/grader.md 1.5, 1.6). Every function takes an
// `unknown` output, never throws on it, and copies only the fields of section 3 into results.
// Invalid output becomes a grader_failed result whose failure names the field of the first check
// that failed and a fixed phrase, never text of the output.

/** The fixed reason of a grader_failed result. */
export const GRADER_FAILED_REASON = 'The Grader could not produce a valid result for this object.';

/** The failure of every object of a model call that rejected. */
export const CALL_FAILED = 'model call failed';

type Kind = UsedTarget['kind'];
type Obj = Record<string, unknown>;

const USED = ['used_as_needed', 'unwarranted', 'cannot_judge'] as const;
const UNUSED = ['missed', 'not_relevant', 'cannot_judge'] as const;
const SKILL_EXECUTION = ['followed', 'not_followed', 'cannot_judge'] as const;
const SUBAGENT_EXECUTION = ['done_well', 'done_poorly', 'cannot_judge'] as const;
const ADHERENCE = ['followed', 'violated', 'not_applicable', 'cannot_judge'] as const;
const PROBLEMS = ['missed', 'unwarranted', 'not_followed', 'done_poorly', 'violated'];
const NO_EVIDENCE_NEEDED = ['not_relevant', 'not_applicable', 'cannot_judge'];

/** The cause of the error a failed check throws; its message is the failure detail (1.6). */
const CHECK = Symbol('check');

function fail(field: string, phrase: string): never {
  throw new Error(`${field}: ${phrase}`, { cause: CHECK });
}

/** The failure detail of a failed check, or rethrows anything else. */
function failureOf(error: unknown): string {
  if (error instanceof Error && error.cause === CHECK) return error.message;
  throw error;
}

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function obj(value: unknown, field: string): Obj {
  return isObj(value) ? value : fail(field, 'not an object');
}

function text(value: unknown, field: string): string {
  return typeof value === 'string' && value.length >= 1 && value.length <= 1000
    ? value
    : fail(field, 'not 1 to 1,000 characters');
}

/** A quote is stored as given; only its shape is checked (1.5). */
function quoteOf(value: unknown, field: string): string {
  const quote = text(value, field);
  return quote.trim() === '' ? fail(field, 'whitespace only') : quote;
}

function label<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  return allowed.find((l) => l === value) ?? fail(field, 'not an allowed label');
}

function evidenceOf(value: unknown, session: Session, field: string): EventPath[] {
  if (!Array.isArray(value)) fail(field, 'not an array');
  return value.map((path: unknown, i) =>
    Array.isArray(path) &&
    path.length > 0 &&
    path.every((n) => Number.isInteger(n)) &&
    resolvePath(session, path as EventPath) !== undefined
      ? [...(path as EventPath)]
      : fail(`${field}[${i}]`, 'not a pointer to an event'),
  );
}

interface Checked {
  reason: string;
  evidence: EventPath[];
  cannotJudge: boolean;
  problem: boolean;
  /** Only on a problem. */
  quote?: string;
  /** Only on a problem. */
  cause?: string;
  /** Only on a problem. */
  suggestion?: Suggestion;
}

/**
 * The checks shared by a result and an instruction, given its labels already checked. `at` is the
 * field path of the item, such as '' or 'items[0].'.
 */
function check(item: Obj, labels: string[], session: Session, at: string): Checked {
  const reason = text(item.reason, `${at}reason`);
  const evidence = evidenceOf(item.evidence, session, `${at}evidence`);
  if (evidence.length === 0 && !labels.every((l) => NO_EVIDENCE_NEEDED.includes(l))) {
    fail(`${at}evidence`, 'empty');
  }
  // A cause and a suggestion are checked whenever present, and kept only on a problem.
  const cause = item.cause === undefined ? undefined : text(item.cause, `${at}cause`);
  let suggestion: Suggestion | undefined;
  if (item.suggestion !== undefined) {
    const value = obj(item.suggestion, `${at}suggestion`);
    suggestion = {
      change: text(value.change, `${at}suggestion.change`),
      reason: text(value.reason, `${at}suggestion.reason`),
    };
  }
  const problem = labels.some((l) => PROBLEMS.includes(l));
  if (problem && cause === undefined) fail(`${at}cause`, 'missing on a problem');
  if (problem && suggestion === undefined) fail(`${at}suggestion`, 'missing on a problem');
  return {
    reason,
    evidence,
    cannotJudge: labels.includes('cannot_judge'),
    problem,
    ...(problem ? { cause, suggestion } : {}),
  };
}

/** check() plus the optional quote of a Skill or Subagent, kept only on a problem. */
function checkObject(item: Obj, labels: string[], session: Session, at: string): Checked {
  const checked = check(item, labels, session, at);
  if (item.quote === undefined) return checked;
  const quote = quoteOf(item.quote, `${at}quote`);
  return checked.problem ? { ...checked, quote } : checked;
}

/** The fields of a Skill or Subagent result other than target and a kind's own execution. */
type Body = Omit<SkillResult, 'target' | 'execution'> & { execution?: 'cannot_judge' };

function body(invocation: Invocation, checked: Checked): Body {
  return {
    reason: checked.reason,
    invocation,
    evidence: checked.evidence,
    ...(checked.cannotJudge ? { cannotJudgeCause: 'insufficient_evidence' as const } : {}),
    ...(checked.quote === undefined ? {} : { quote: checked.quote }),
    ...(checked.cause === undefined ? {} : { cause: checked.cause }),
    ...(checked.suggestion === undefined ? {} : { suggestion: checked.suggestion }),
  };
}

function withTarget(
  target: { kind: Kind; name: string },
  fields: Body,
): SkillResult | SubagentResult {
  const { name } = target;
  return target.kind === 'skill'
    ? { target: { kind: 'skill' as const, name }, ...fields }
    : { target: { kind: 'subagent' as const, name }, ...fields };
}

/** A used Skill or Subagent call's output as a result, grader_failed when it is invalid. */
export function validateUsed(
  output: unknown,
  target: Pick<UsedTarget, 'kind' | 'name'>,
  session: Session,
): SkillResult | SubagentResult {
  try {
    const item = obj(output, 'output');
    const invocation = label(item.invocation, USED, 'invocation');
    const { name } = target;
    if (target.kind === 'skill') {
      const execution = label(item.execution, SKILL_EXECUTION, 'execution');
      const checked = checkObject(item, [invocation, execution], session, '');
      return { target: { kind: 'skill', name }, ...body(invocation, checked), execution };
    }
    const execution = label(item.execution, SUBAGENT_EXECUTION, 'execution');
    const checked = checkObject(item, [invocation, execution], session, '');
    return { target: { kind: 'subagent', name }, ...body(invocation, checked), execution };
  } catch (error) {
    return failedObject(target, true, failureOf(error));
  }
}

/** One result per requested object, in requested order; grader_failed for each invalid one. */
export function validateUnused(
  output: unknown,
  targets: readonly Pick<UnusedTarget, 'kind' | 'name'>[],
  session: Session,
): (SkillResult | SubagentResult)[] {
  let items: unknown[];
  try {
    const value = obj(output, 'output').items;
    items = Array.isArray(value) ? value : fail('items', 'not an array');
  } catch (error) {
    const failure = failureOf(error);
    return targets.map((target) => failedObject(target, false, failure));
  }
  return targets.map((target) => {
    try {
      // Items whose kind and name were not requested are ignored.
      const indices = items.flatMap((item, i) =>
        isObj(item) && item.kind === target.kind && item.name === target.name ? [i] : [],
      );
      const [index] = indices;
      if (index === undefined) fail('items', 'no item for this object');
      if (indices.length > 1) fail('items', 'listed more than once');
      const item = items[index] as Obj;
      const at = `items[${index}].`;
      const invocation = label(item.invocation, UNUSED, `${at}invocation`);
      return withTarget(target, body(invocation, checkObject(item, [invocation], session, at)));
    } catch (error) {
      return failedObject(target, false, failureOf(error));
    }
  });
}

/** A Rule File call's output as a result, grader_failed when it is invalid. */
export function validateRuleFile(
  output: unknown,
  target: RuleFileTarget,
  session: Session,
): RuleFileResult {
  try {
    const item = obj(output, 'output');
    const reason = text(item.reason, 'reason');
    const { instructions } = item;
    if (!Array.isArray(instructions)) fail('instructions', 'not an array');
    if (instructions.length === 0) fail('instructions', 'empty');
    const results = instructions.map((value: unknown, i): InstructionResult => {
      const instruction = obj(value, `instructions[${i}]`);
      const at = `instructions[${i}].`;
      const quote = quoteOf(instruction.quote, `${at}quote`);
      const adherence = label(instruction.adherence, ADHERENCE, `${at}adherence`);
      const checked = check(instruction, [adherence], session, at);
      return {
        quote,
        reason: checked.reason,
        adherence,
        evidence: checked.evidence,
        ...(checked.cannotJudge ? { cannotJudgeCause: 'insufficient_evidence' as const } : {}),
        ...(checked.cause === undefined ? {} : { cause: checked.cause }),
        ...(checked.suggestion === undefined ? {} : { suggestion: checked.suggestion }),
      };
    });
    return { target: ruleFileTarget(target), reason, instructions: results };
  } catch (error) {
    return failedRuleFile(target, failureOf(error));
  }
}

function ruleFileTarget(target: RuleFileTarget): RuleFileResult['target'] {
  return { kind: 'rule_file', path: target.path, contentHash: target.contentHash };
}

/** The grader_failed result of a Skill or Subagent; a used one also gets execution. */
export function failedObject(
  target: { kind: Kind; name: string },
  used: boolean,
  failure: string,
): SkillResult | SubagentResult {
  return withTarget(target, {
    reason: GRADER_FAILED_REASON,
    invocation: 'cannot_judge',
    ...(used ? { execution: 'cannot_judge' as const } : {}),
    evidence: [],
    cannotJudgeCause: 'grader_failed',
    failure,
  });
}

/** The grader_failed result of a Rule File. */
export function failedRuleFile(target: RuleFileTarget, failure: string): RuleFileResult {
  return {
    target: ruleFileTarget(target),
    reason: GRADER_FAILED_REASON,
    instructions: [],
    cannotJudgeCause: 'grader_failed',
    failure,
  };
}
