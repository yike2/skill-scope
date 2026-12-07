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
import type { RuleFileTarget, UnusedTarget, Use, UsedTarget } from './targets.js';

// Checks of every model output in code (docs/tech/grader.md 1.5, 1.6). Every function takes an
// `unknown` output, never throws on it, and copies only the fields of section 3 into results.

/** The fixed reason of a grader_failed result. */
export const GRADER_FAILED_REASON = 'The Grader could not produce a valid result for this object.';

type Kind = UsedTarget['kind'];
type Obj = Record<string, unknown>;

const USED = ['used_as_needed', 'unwarranted', 'cannot_judge'] as const;
const UNUSED = ['missed', 'not_relevant', 'cannot_judge'] as const;
const SKILL_EXECUTION = ['followed', 'not_followed', 'cannot_judge'] as const;
const SUBAGENT_EXECUTION = ['done_well', 'done_poorly', 'cannot_judge'] as const;
const ADHERENCE = ['followed', 'violated', 'not_applicable', 'cannot_judge'] as const;
const PROBLEMS = ['missed', 'unwarranted', 'not_followed', 'done_poorly', 'violated'];
const NO_EVIDENCE_NEEDED = ['not_relevant', 'not_applicable', 'cannot_judge'];

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= 1000;
}

function label<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return allowed.find((l) => l === value);
}

/** Pointers that resolve to events, all below the boundary when there is one. */
function evidenceOf(value: unknown, session: Session, boundary?: number): EventPath[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const paths: EventPath[] = [];
  for (const path of value) {
    if (!Array.isArray(path) || !path.every((n): n is number => Number.isInteger(n))) {
      return undefined;
    }
    const [first] = path;
    if (first === undefined || resolvePath(session, path) === undefined) return undefined;
    if (boundary !== undefined && first >= boundary) return undefined;
    paths.push([...path]);
  }
  return paths;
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

/** The checks shared by a result and an instruction, given its labels already checked. */
function check(
  item: Obj,
  labels: string[],
  session: Session,
  boundary?: number,
): Checked | undefined {
  if (!isText(item.reason)) return undefined;
  const evidence = evidenceOf(item.evidence, session, boundary);
  if (evidence === undefined) return undefined;
  if (evidence.length === 0 && !labels.every((l) => NO_EVIDENCE_NEEDED.includes(l))) {
    return undefined;
  }
  // A cause and a suggestion are checked whenever present, and kept only on a problem.
  if (item.cause !== undefined && !isText(item.cause)) return undefined;
  const cause = isText(item.cause) ? item.cause : undefined;
  let suggestion: Suggestion | undefined;
  const value = item.suggestion;
  if (value !== undefined) {
    if (!isObj(value) || !isText(value.change) || !isText(value.reason)) return undefined;
    suggestion = { change: value.change, reason: value.reason };
  }
  const problem = labels.some((l) => PROBLEMS.includes(l));
  if (problem && (cause === undefined || suggestion === undefined)) return undefined;
  return {
    reason: item.reason,
    evidence,
    cannotJudge: labels.includes('cannot_judge'),
    problem,
    ...(problem ? { cause, suggestion } : {}),
  };
}

/** The Session that holds the event at `path`: the top-level one or a Subagent Session. */
function holderOf(session: Session, path: EventPath): Session | undefined {
  if (path.length <= 1) return session;
  const event = resolvePath(session, path.slice(0, -1));
  return event?.type === 'tool_call' ? event.subagent?.session : undefined;
}

/**
 * The quotable text of a Skill or Subagent (docs/tech/grader.md 1.4): its description, and for a
 * used Skill at each use: at a tool call, its output and every meta user event after the use in
 * the same Session that is linked to that call; at a typed command, the next user event if meta.
 */
function quotable(
  target: { kind: Kind; description?: string; uses?: readonly Use[] },
  session: Session,
): string[] {
  const texts = target.description === undefined ? [] : [target.description];
  if (target.kind === 'skill') {
    for (const { at } of target.uses ?? []) {
      const holder = holderOf(session, at);
      const index = at.at(-1);
      if (holder === undefined || index === undefined) continue;
      const event = holder.events[index];
      const after = holder.events.slice(index + 1);
      if (event?.type === 'tool_call') {
        if (event.result !== undefined) texts.push(event.result.output);
        for (const e of after) {
          if (e.type === 'user' && e.meta && e.toolCallId === event.id) texts.push(e.text);
        }
      } else {
        const next = after.find((e) => e.type === 'user');
        if (next?.type === 'user' && next.meta) texts.push(next.text);
      }
    }
  }
  return texts.filter((text) => text !== '');
}

/** check() plus the quote of a Skill or Subagent, checked against its quotable text. */
function checkObject(
  item: Obj,
  labels: string[],
  session: Session,
  texts: string[],
): Checked | undefined {
  const checked = check(item, labels, session);
  if (checked === undefined) return undefined;
  // A quote is checked whenever present, required on a problem when there is quotable text, and
  // kept only on a problem.
  const { quote } = item;
  if (quote !== undefined && !(isText(quote) && texts.some((text) => text.includes(quote)))) {
    return undefined;
  }
  if (checked.problem && quote === undefined && texts.length > 0) return undefined;
  return checked.problem && isText(quote) ? { ...checked, quote } : checked;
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

/** A used Skill or Subagent call's output as a result, or undefined when it is invalid. */
export function validateUsed(
  output: unknown,
  target: Pick<UsedTarget, 'kind' | 'name' | 'description' | 'uses'>,
  session: Session,
): SkillResult | SubagentResult | undefined {
  if (!isObj(output)) return undefined;
  const invocation = label(output.invocation, USED);
  if (invocation === undefined) return undefined;
  const { name } = target;
  const texts = quotable(target, session);
  if (target.kind === 'skill') {
    const execution = label(output.execution, SKILL_EXECUTION);
    const checked = execution && checkObject(output, [invocation, execution], session, texts);
    return checked && { target: { kind: 'skill', name }, ...body(invocation, checked), execution };
  }
  const execution = label(output.execution, SUBAGENT_EXECUTION);
  const checked = execution && checkObject(output, [invocation, execution], session, texts);
  return checked && { target: { kind: 'subagent', name }, ...body(invocation, checked), execution };
}

/** One result per requested object, in requested order; grader_failed for each invalid one. */
export function validateUnused(
  output: unknown,
  targets: readonly Pick<UnusedTarget, 'kind' | 'name' | 'description'>[],
  session: Session,
): (SkillResult | SubagentResult)[] {
  const items = isObj(output) && Array.isArray(output.items) ? output.items : [];
  return targets.map((target) => {
    const matches = items.filter(
      (item): item is Obj => isObj(item) && item.kind === target.kind && item.name === target.name,
    );
    return (
      (matches.length === 1 && unusedResult(matches[0], target, session)) ||
      failedObject(target, false)
    );
  });
}

function unusedResult(
  item: Obj | undefined,
  target: Pick<UnusedTarget, 'kind' | 'name' | 'description'>,
  session: Session,
): SkillResult | SubagentResult | undefined {
  const invocation = label(item?.invocation, UNUSED);
  if (item === undefined || invocation === undefined) return undefined;
  const checked = checkObject(item, [invocation], session, quotable(target, session));
  return checked && withTarget(target, body(invocation, checked));
}

/** Whitespace for quote matching: never a non-breaking space or a byte order mark (1.5). */
const WHITESPACE = /[ \t\n\r\f\v]+/;

/**
 * The content's own text for an instruction quote (1.5): the quote itself when it is a substring,
 * else, for a quote of at most 1,000 characters, the first match of the trimmed quote with each
 * whitespace run in it matching any whitespace run.
 */
function findQuote(quote: unknown, content: string): string | undefined {
  if (typeof quote !== 'string' || quote.trim() === '') return undefined;
  if (content.includes(quote)) return quote;
  if (quote.length > 1000) return undefined;
  // Empty parts come from leading and trailing whitespace, which is not matched.
  const pattern = quote
    .split(WHITESPACE)
    .filter((part) => part !== '')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join(WHITESPACE.source);
  return new RegExp(pattern).exec(content)?.[0];
}

/** A Rule File call's output as a result, or undefined when it is invalid. */
export function validateRuleFile(
  output: unknown,
  target: RuleFileTarget,
  session: Session,
): RuleFileResult | undefined {
  if (!isObj(output) || !isText(output.reason)) return undefined;
  const { instructions } = output;
  if (!Array.isArray(instructions) || instructions.length === 0) return undefined;
  const results: InstructionResult[] = [];
  for (const item of instructions) {
    if (!isObj(item)) return undefined;
    const quote = findQuote(item.quote, target.content);
    if (quote === undefined) return undefined;
    const adherence = label(item.adherence, ADHERENCE);
    if (adherence === undefined) return undefined;
    const checked = check(item, [adherence], session, target.boundary);
    if (checked === undefined) return undefined;
    results.push({
      quote,
      reason: checked.reason,
      adherence,
      evidence: checked.evidence,
      ...(checked.cannotJudge ? { cannotJudgeCause: 'insufficient_evidence' as const } : {}),
      ...(checked.cause === undefined ? {} : { cause: checked.cause }),
      ...(checked.suggestion === undefined ? {} : { suggestion: checked.suggestion }),
    });
  }
  return { target: ruleFileTarget(target), reason: output.reason, instructions: results };
}

function ruleFileTarget(target: RuleFileTarget): RuleFileResult['target'] {
  return { kind: 'rule_file', path: target.path, contentHash: target.contentHash };
}

/** The grader_failed result of a Skill or Subagent; a used one also gets execution. */
export function failedObject(
  target: { kind: Kind; name: string },
  used: boolean,
): SkillResult | SubagentResult {
  return withTarget(target, {
    reason: GRADER_FAILED_REASON,
    invocation: 'cannot_judge',
    ...(used ? { execution: 'cannot_judge' as const } : {}),
    evidence: [],
    cannotJudgeCause: 'grader_failed',
  });
}

/** The grader_failed result of a Rule File. */
export function failedRuleFile(target: RuleFileTarget): RuleFileResult {
  return {
    target: ruleFileTarget(target),
    reason: GRADER_FAILED_REASON,
    instructions: [],
    cannotJudgeCause: 'grader_failed',
  };
}
