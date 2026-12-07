import type { Session } from '@skill-scope/session-reader';

import { callClaudeCli } from './claude-cli.js';
import {
  RULE_FILE_SCHEMA,
  RULE_FILE_TEMPLATE,
  SYSTEM_PROMPT,
  UNUSED_SCHEMA,
  UNUSED_TEMPLATE,
  USED_SKILL_SCHEMA,
  USED_SKILL_TEMPLATE,
  USED_SUBAGENT_SCHEMA,
  USED_SUBAGENT_TEMPLATE,
  fill,
  promptVersion,
} from './prompts.js';
import { renderSession, toData, type Level } from './render.js';
import type { EvaluationResult, GradeOptions, GradeOutput, ModelUsage } from './result.js';
import { pickTargets } from './targets.js';
import {
  failedObject,
  failedRuleFile,
  validateRuleFile,
  validateUnused,
  validateUsed,
} from './validate.js';

const LEVELS: Level[] = [0, 1, 2];

/** Grades every Skill, Subagent and Rule File of one Session (docs/tech/grader.md 2). */
export async function grade(session: Session, options: GradeOptions): Promise<GradeOutput> {
  const { model, callModel = callClaudeCli, maxSessionChars = 400_000 } = options;

  // The first shortening level that fits is used for every call (1.7).
  let rendered = '';
  let level: Level = 0;
  for (level of LEVELS) {
    rendered = renderSession(session, level);
    if (rendered.length <= maxSessionChars) break;
  }
  if (rendered.length > maxSessionChars) {
    return {
      status: 'skipped',
      sessionId: session.sessionId,
      reason: 'session_too_long',
      chars: rendered.length,
      limit: maxSessionChars,
    };
  }

  const usage = new Map<string, ModelUsage>();

  /** One model call; a rejected call or invalid output gives the fallback results (1.6). */
  async function ask<R>(
    template: string,
    data: Record<string, string>,
    schema: object,
    validate: (output: unknown) => R | undefined,
    fallback: () => R,
  ): Promise<R> {
    // Outside the try: a template bug throws instead of becoming grader_failed.
    const prompt = fill(template, { session: rendered, ...data });
    try {
      const response = await callModel({ model, system: SYSTEM_PROMPT, prompt, schema });
      for (const u of response.usage) {
        const sum = usage.get(u.model) ?? {
          model: u.model,
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
        };
        sum.input += u.input;
        sum.output += u.output;
        sum.cacheRead += u.cacheRead;
        sum.cacheWrite += u.cacheWrite;
        usage.set(u.model, sum);
      }
      return validate(response.output) ?? fallback();
    } catch {
      // The error is dropped: its message may hold Session content or CLI output.
      return fallback();
    }
  }

  // Calls run one after another, in the result order of 1.2.
  const targets = pickTargets(session);
  const results: EvaluationResult[] = [];
  for (const target of [...targets.usedSkills, ...targets.usedSubagents]) {
    const skill = target.kind === 'skill';
    const { kind, name, description, uses } = target;
    results.push(
      await ask(
        skill ? USED_SKILL_TEMPLATE : USED_SUBAGENT_TEMPLATE,
        { objects: toData({ kind, name, description, uses }) },
        skill ? USED_SKILL_SCHEMA : USED_SUBAGENT_SCHEMA,
        (output) => validateUsed(output, target, session),
        () => failedObject(target, true),
      ),
    );
  }
  if (targets.unused.length > 0) {
    results.push(
      ...(await ask(
        UNUSED_TEMPLATE,
        { objects: toData(targets.unused) },
        UNUSED_SCHEMA,
        (output) => validateUnused(output, targets.unused, session),
        () => targets.unused.map((target) => failedObject(target, false)),
      )),
    );
  }
  for (const target of targets.ruleFiles) {
    const { path, content, boundary } = target;
    // A Rule File with a boundary sees only the events before it, at the same level (1.7).
    const cut =
      boundary === undefined
        ? rendered
        : renderSession({ ...session, events: session.events.slice(0, boundary) }, level);
    results.push(
      await ask(
        RULE_FILE_TEMPLATE,
        {
          session: cut,
          rule_file: toData({ path, content, boundary }),
        },
        RULE_FILE_SCHEMA,
        (output) => validateRuleFile(output, target, session),
        () => failedRuleFile(target),
      ),
    );
  }

  return {
    status: 'graded',
    sessionId: session.sessionId,
    grader: { model, promptVersion },
    usage: [...usage.values()],
    results,
  };
}
