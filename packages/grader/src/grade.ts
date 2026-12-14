import type { Session } from '@skill-scope/session-reader';

import { callClaudeCli } from './claude-cli.ts';
import { maskResult } from './mask.ts';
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
} from './prompts.ts';
import { renderSession, toData, type Level } from './render.ts';
import type {
  EvaluationResult,
  GradeOptions,
  GradeOutput,
  ModelResponse,
  ModelUsage,
} from './result.ts';
import { pickTargets } from './targets.ts';
import {
  CALL_FAILED,
  failedObject,
  failedRuleFile,
  validateRuleFile,
  validateUnused,
  validateUsed,
} from './validate.ts';

const LEVELS: Level[] = [0, 1, 2];

/** Grades every Skill, Subagent and Rule File of one Session (docs/tech/grader.md 2). */
export async function grade(session: Session, options: GradeOptions): Promise<GradeOutput> {
  const { model, callModel = callClaudeCli, maxSessionChars = 400_000, onNoCost } = options;

  // The first shortening level that fits is used for every call (1.7).
  let rendered = '';
  for (const level of LEVELS) {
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
  let estimatedCostUsd = 0;

  // One model call (1.6): a rejected call gives the fallback results; validate turns invalid
  // output into grader_failed results itself.
  async function ask<R>(
    template: string,
    data: Record<string, string>,
    schema: object,
    validate: (output: unknown) => R,
    fallback: (failure: string) => R,
  ): Promise<R> {
    // Outside the try: a template bug throws instead of becoming grader_failed.
    const prompt = fill(template, { session: rendered, ...data });
    let response: ModelResponse;
    try {
      response = await callModel({ model, system: SYSTEM_PROMPT, prompt, schema });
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
      estimatedCostUsd += response.costUsd ?? 0;
    } catch {
      // The error is dropped: its message may hold Session content or CLI output.
      return fallback(CALL_FAILED);
    }
    if (response.costUsd === undefined) onNoCost?.();
    return validate(response.output);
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
        (failure) => failedObject(target, true, failure),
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
        (failure) => targets.unused.map((target) => failedObject(target, false, failure)),
      )),
    );
  }
  for (const target of targets.ruleFiles) {
    const { path, content } = target;
    results.push(
      await ask(
        RULE_FILE_TEMPLATE,
        { rule_file: toData({ path, content }) },
        RULE_FILE_SCHEMA,
        (output) => validateRuleFile(output, target, session),
        (failure) => failedRuleFile(target, failure),
      ),
    );
  }

  return {
    status: 'graded',
    sessionId: session.sessionId,
    grader: { model, promptVersion },
    usage: [...usage.values()],
    estimatedCostUsd,
    results: results.map(maskResult),
  };
}
