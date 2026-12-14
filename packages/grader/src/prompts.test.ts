import { describe, expect, it, vi } from 'vitest';

import {
  RULE_FILE_SCHEMA,
  RULE_FILE_TEMPLATE,
  SYSTEM_PROMPT,
  UNUSED_SCHEMA,
  UNUSED_TEMPLATE,
  USED_SKILL_SCHEMA,
  USED_SUBAGENT_SCHEMA,
  fill,
  promptVersion,
} from './prompts.ts';

/** Reads a nested key path of a JSON Schema, or undefined. */
function get(value: unknown, ...keys: string[]): unknown {
  let current = value;
  for (const key of keys) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/** The property names of a schema object, in declaration order. */
function propertyOrder(schema: unknown): string[] {
  const properties = get(schema, 'properties');
  return typeof properties === 'object' && properties !== null ? Object.keys(properties) : [];
}

/** Every object key anywhere in a value. */
function allKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(allKeys);
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, child]) => [key, ...allKeys(child)]);
}

function expectBefore(order: string[], first: string, second: string): void {
  expect(order).toContain(first);
  expect(order).toContain(second);
  expect(order.indexOf(first)).toBeLessThan(order.indexOf(second));
}

describe('promptVersion', () => {
  it('T3.1 is 12 lowercase hex characters and stable', async () => {
    expect(promptVersion).toMatch(/^[0-9a-f]{12}$/);
    vi.resetModules();
    const again = await import('./prompts.ts');
    expect(again.promptVersion).toBe(promptVersion);
  });
});

describe('schemas', () => {
  it('T3.2 put reason before every label it supports and never name a field reasoning', () => {
    for (const schema of [USED_SKILL_SCHEMA, USED_SUBAGENT_SCHEMA]) {
      const order = propertyOrder(schema);
      expectBefore(order, 'reason', 'invocation');
      expectBefore(order, 'reason', 'execution');
    }

    const item = get(UNUSED_SCHEMA, 'properties', 'items', 'items');
    expectBefore(propertyOrder(item), 'reason', 'invocation');

    expectBefore(propertyOrder(RULE_FILE_SCHEMA), 'reason', 'instructions');
    const instruction = get(RULE_FILE_SCHEMA, 'properties', 'instructions', 'items');
    expectBefore(propertyOrder(instruction), 'reason', 'adherence');

    for (const schema of [
      USED_SKILL_SCHEMA,
      USED_SUBAGENT_SCHEMA,
      UNUSED_SCHEMA,
      RULE_FILE_SCHEMA,
    ]) {
      expect(allKeys(schema)).not.toContain('reasoning');
    }
  });
});

describe('quote and cause', () => {
  it('T3.5 used schemas have optional quote and cause after the labels', () => {
    for (const schema of [USED_SKILL_SCHEMA, USED_SUBAGENT_SCHEMA]) {
      expect(propertyOrder(schema)).toEqual([
        'reason',
        'invocation',
        'execution',
        'evidence',
        'quote',
        'cause',
        'suggestion',
      ]);
      expect(get(schema, 'properties', 'quote')).toEqual({ type: 'string' });
      expect(get(schema, 'properties', 'cause')).toEqual({ type: 'string' });
      expect(get(schema, 'required')).toEqual(['reason', 'invocation', 'execution', 'evidence']);
    }
  });

  it('T3.6 the unused item has optional quote and cause after the labels', () => {
    const item = get(UNUSED_SCHEMA, 'properties', 'items', 'items');

    expect(propertyOrder(item)).toEqual([
      'kind',
      'name',
      'reason',
      'invocation',
      'evidence',
      'quote',
      'cause',
      'suggestion',
    ]);
    expect(get(item, 'properties', 'quote')).toEqual({ type: 'string' });
    expect(get(item, 'properties', 'cause')).toEqual({ type: 'string' });
    expect(get(item, 'required')).toEqual(['kind', 'name', 'reason', 'invocation', 'evidence']);
  });

  it('T3.7 the instruction has an optional cause; the Rule File itself has none', () => {
    const instruction = get(RULE_FILE_SCHEMA, 'properties', 'instructions', 'items');

    expect(propertyOrder(instruction)).toEqual([
      'quote',
      'reason',
      'adherence',
      'evidence',
      'cause',
      'suggestion',
    ]);
    expect(get(instruction, 'properties', 'cause')).toEqual({ type: 'string' });
    expect(get(instruction, 'required')).toEqual(['quote', 'reason', 'adherence', 'evidence']);
    expect(propertyOrder(RULE_FILE_SCHEMA)).toEqual(['reason', 'instructions']);
  });

  it('T3.8 changes promptVersion from the version before quote and cause', () => {
    expect(promptVersion).toMatch(/^[0-9a-f]{12}$/);
    expect(promptVersion).not.toBe('cc1b5928d514');
  });
});

describe('unused call', () => {
  it('T3.9 says a named object is missed only when, for that request, the agent did the work itself', () => {
    expect(UNUSED_TEMPLATE).toContain(
      '- If the user asked for an object by its name or a close variant of it, and for that request the agent used neither it nor a similar object and did the work itself, answer missed. If the agent used a similar object for that request, this object was not missed.',
    );
    expect(UNUSED_TEMPLATE).not.toContain('at another point');
    // The bullet sits in the task, after the data blocks.
    expect(UNUSED_TEMPLATE.indexOf('close variant')).toBeGreaterThan(
      UNUSED_TEMPLATE.indexOf('</objects>'),
    );
  });

  it('T3.10 changes promptVersion from the version before that bullet', () => {
    expect(promptVersion).toMatch(/^[0-9a-f]{12}$/);
    expect(promptVersion).not.toBe('c12a7d9c3606');
  });
});

describe('quotes and reloaded Rule Files', () => {
  it('T3.11 asks for Rule File quotes of at most 1,000 characters copied from the content', () => {
    expect(RULE_FILE_TEMPLATE).toContain(
      '- List every instruction in the file, not only those that came into play. Give each one as a "quote" copied exactly from the content, at most 1,000 characters, with adherence not_applicable when it never applied.',
    );
    // Skill and Subagent quotes are still asked to copy the original wording.
    expect(SYSTEM_PROMPT).toContain('copied exactly');
  });

  it('T3.14 says a kept prohibition is followed, and not_applicable is for what was never called for', () => {
    expect(RULE_FILE_TEMPLATE).toContain(
      `- An instruction that forbids something, such as "don't", "never" or an item in a Don't list, is followed whenever the agent did not do the forbidden thing, even if nothing in the Session came close to it; cite the events that show what the agent did instead, such as the work it carried out. not_applicable is only for an instruction that requires or describes something the Session never called for.`,
    );
    // The bullet sits in the task, after the data blocks.
    expect(RULE_FILE_TEMPLATE.indexOf('forbids something')).toBeGreaterThan(
      RULE_FILE_TEMPLATE.indexOf('</rule_file>'),
    );
  });

  it('T3.12 says nothing of a boundary in the Rule File call', () => {
    expect(RULE_FILE_TEMPLATE).not.toContain('boundary');
    expect(RULE_FILE_TEMPLATE).not.toContain('judge only the events before');
  });
});

describe('Session content in written text', () => {
  it('T3.15 asks in the Answer section to keep Session content out of reason, cause and suggestion', () => {
    const rule =
      '- In "reason", "cause" and both "suggestion" fields, leave out what only the Session shows: its code, file paths, personal names, email addresses, URLs, secrets such as keys, tokens and passwords, and the user\'s own words. Refer to it by its pointer instead. You may write the names of the Skill, Subagent or Rule File and wording from their own text.';
    expect(SYSTEM_PROMPT).toContain(rule);
    expect(SYSTEM_PROMPT.indexOf('Answer:')).toBeGreaterThanOrEqual(0);
    expect(SYSTEM_PROMPT.indexOf(rule)).toBeGreaterThan(SYSTEM_PROMPT.indexOf('Answer:'));
    // The narrower bullet on "reason" stays.
    expect(SYSTEM_PROMPT).toContain('Cite pointers instead of copying Session text.');
  });

  it('T3.16 changes promptVersion from the version before that rule', () => {
    expect(promptVersion).toMatch(/^[0-9a-f]{12}$/);
    expect(promptVersion).not.toBe('0df712c74115');
  });
});

describe('fill', () => {
  it('T3.3 inserts values as is, in one pass', () => {
    const value = 'Session text with {{session}} and {{unknown}} in it.';

    expect(fill('Before {{session}} after.', { session: value })).toBe(
      'Before Session text with {{session}} and {{unknown}} in it. after.',
    );
    expect(fill('{{a}} then {{b}}', { a: '{{b}}', b: 'B' })).toBe('{{b}} then B');
  });

  it('T3.4 throws on a placeholder that has no value', () => {
    expect(fill('Hello {{name}}.', { name: 'world' })).toBe('Hello world.'); // control
    expect(() => fill('Hello {{name}} and {{missing}}.', { name: 'world' })).toThrow();
  });
});
