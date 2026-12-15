import { describe, expect, it } from 'vitest';

// The Grader's own prompt and schemas: the source the descriptions must match (#145).
import {
  RULE_FILE_SCHEMA,
  SYSTEM_PROMPT,
  UNUSED_SCHEMA,
  USED_SKILL_SCHEMA,
  USED_SUBAGENT_SCHEMA,
} from '../../grader/src/prompts.ts';
import { LABEL_DESCRIPTIONS, labelDescription } from './labels.ts';
import type { LabelField } from './labels.ts';

const FIELDS: LabelField[] = ['invocation', 'execution', 'adherence'];

/** Every enum value of a property named `key`, anywhere in the schema. */
function enums(schema: unknown, key: string): string[] {
  if (schema === null || typeof schema !== 'object') return [];
  const found: string[] = [];
  for (const [k, v] of Object.entries(schema)) {
    if (k === key && v !== null && typeof v === 'object' && 'enum' in v && Array.isArray(v.enum)) {
      found.push(...(v.enum as string[]));
    }
    found.push(...enums(v, key));
  }
  return found;
}

const SCHEMAS = [USED_SKILL_SCHEMA, USED_SUBAGENT_SCHEMA, UNUSED_SCHEMA, RULE_FILE_SCHEMA];

function schemaLabels(field: LabelField): string[] {
  return [...new Set(SCHEMAS.flatMap((schema) => enums(schema, field)))].sort();
}

describe('LABEL_DESCRIPTIONS', () => {
  it('LD-01 has exactly the labels of each field in the Grader schemas', () => {
    for (const field of FIELDS) {
      expect(schemaLabels(field).length, field).toBeGreaterThan(0);
      expect(Object.keys(LABEL_DESCRIPTIONS[field]).sort(), field).toEqual(schemaLabels(field));
    }
  });

  it('LD-02 gives every label one short sentence', () => {
    for (const field of FIELDS) {
      for (const [label, text] of Object.entries(LABEL_DESCRIPTIONS[field])) {
        expect(text, `${field} ${label}`).toMatch(/^[A-Z][^\n]*\.$/);
        expect(text.length, `${field} ${label}`).toBeLessThanOrEqual(80);
      }
    }
  });

  it('LD-03 uses the Grader prompt definitions of the invocation labels and cannot_judge', () => {
    for (const [label, text] of Object.entries(LABEL_DESCRIPTIONS.invocation)) {
      const definition = `${text.charAt(0).toLowerCase()}${text.slice(1, -1)}`;
      expect(SYSTEM_PROMPT, label).toContain(`${label} (${definition})`);
    }
    for (const field of FIELDS) {
      expect(LABEL_DESCRIPTIONS[field].cannot_judge, field).toBe(
        'The Session does not show enough to judge.',
      );
    }
  });

  it('LD-04 uses the Grader prompt wording of the execution and adherence labels', () => {
    expect(SYSTEM_PROMPT).toContain("whether the agent followed the Skill's content");
    expect(SYSTEM_PROMPT).toContain('whether the delegated subtask was done well');
    expect(SYSTEM_PROMPT).toContain('not_applicable (it never applied)');
    expect(LABEL_DESCRIPTIONS.execution).toMatchObject({
      followed: "The agent followed the Skill's content.",
      not_followed: "The agent did not follow the Skill's content.",
      done_well: 'The delegated subtask was done well.',
      done_poorly: 'The delegated subtask was done poorly.',
    });
    expect(LABEL_DESCRIPTIONS.adherence).toMatchObject({
      followed: 'The agent followed the instruction.',
      violated: 'The agent broke the instruction.',
      not_applicable: 'The instruction never applied.',
    });
  });

  it('LD-05 tells followed of a Skill apart from followed of a Rule File instruction', () => {
    expect(LABEL_DESCRIPTIONS.execution.followed).not.toBe(LABEL_DESCRIPTIONS.adherence.followed);
  });
});

describe('labelDescription', () => {
  it('LD-06 returns the description of the label in that field', () => {
    expect(labelDescription('invocation', 'missed')).toBe('Not used, but the task called for it.');
    expect(labelDescription('execution', 'followed')).toBe(LABEL_DESCRIPTIONS.execution.followed);
    expect(labelDescription('adherence', 'followed')).toBe(LABEL_DESCRIPTIONS.adherence.followed);
  });

  it('LD-07 returns undefined for a label of another field', () => {
    expect(labelDescription('adherence', 'missed')).toBeUndefined();
    expect(labelDescription('invocation', 'violated')).toBeUndefined();
    expect(labelDescription('execution', 'not_applicable')).toBeUndefined();
  });
});
