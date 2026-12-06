/* eslint-disable @typescript-eslint/no-unused-vars -- stub parameters until the feat(grader) commit */
export const SYSTEM_PROMPT = '';

export const USED_SKILL_TEMPLATE = '';
export const USED_SUBAGENT_TEMPLATE = '';
export const UNUSED_TEMPLATE = '';
export const RULE_FILE_TEMPLATE = '';

export const USED_SKILL_SCHEMA: object = {};
export const USED_SUBAGENT_SCHEMA: object = {};
export const UNUSED_SCHEMA: object = {};
export const RULE_FILE_SCHEMA: object = {};

/** Replaces each {{name}} in one pass; throws on a placeholder with no value. */
export function fill(template: string, values: Record<string, string>): string {
  throw new Error('not implemented');
}

/** First 12 hex characters of the SHA-256 of the system prompt, templates and schemas. */
export const promptVersion: string = '';
