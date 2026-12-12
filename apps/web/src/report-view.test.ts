import { buildReport, renderMarkdown } from '@skill-scope/report';
import type { ObjectSummary, Report, RuleFileSummary } from '@skill-scope/report';
import { describe, expect, it } from 'vitest';
import { MOCK_GRADE_OUTPUTS } from './mock/grade-outputs.ts';
import { countsText, findObject } from './report-view.ts';
import type { ObjectKind, Summary } from './report-view.ts';

const SESSION = '00000000-0000-4000-8000-000000000001';

function objectSummary(name: string, patch: Partial<ObjectSummary> = {}): ObjectSummary {
  return {
    name,
    sessions: 1,
    invocation: {},
    execution: {},
    graderFailed: 0,
    problems: [],
    ...patch,
  };
}

function ruleFileSummary(path: string, patch: Partial<RuleFileSummary> = {}): RuleFileSummary {
  return { path, sessions: 1, adherence: {}, graderFailed: 0, problems: [], ...patch };
}

function reportOf(patch: Partial<Report> = {}): Report {
  return { ...buildReport([]), ...patch };
}

const ALPHA = objectSummary('alpha', { invocation: { used_as_needed: 1 } });
const HELPER = objectSummary('helper', { invocation: { not_relevant: 1 } });
const CLAUDE_MD = ruleFileSummary('/home/user/example/CLAUDE.md', { adherence: { followed: 1 } });
const REPORT = reportOf({ skills: [ALPHA], subagents: [HELPER], ruleFiles: [CLAUDE_MD] });

describe('findObject', () => {
  it('FIND-01: finds a Skill by name', () => {
    expect(findObject(REPORT, 'skill', 'alpha')).toEqual(ALPHA);
  });

  it('FIND-02: finds a Subagent by name', () => {
    expect(findObject(REPORT, 'subagent', 'helper')).toEqual(HELPER);
  });

  it('FIND-03: finds a Rule File by path', () => {
    expect(findObject(REPORT, 'rule_file', '/home/user/example/CLAUDE.md')).toEqual(CLAUDE_MD);
  });

  it('FIND-04: keeps a Skill and a Subagent of the same name apart', () => {
    const skill = objectSummary('reviewer', { sessions: 1 });
    const subagent = objectSummary('reviewer', { sessions: 2 });
    const report = reportOf({ skills: [skill], subagents: [subagent] });
    const asSkill = findObject(report, 'skill', 'reviewer');
    expect(asSkill).toEqual(skill);
    expect(asSkill).not.toEqual(subagent);
    const asSubagent = findObject(report, 'subagent', 'reviewer');
    expect(asSubagent).toEqual(subagent);
    expect(asSubagent).not.toEqual(skill);
  });

  it('FIND-05: a name or path not in the Report is undefined', () => {
    expect(findObject(REPORT, 'skill', 'unknown-skill')).toBeUndefined();
    expect(findObject(REPORT, 'subagent', 'unknown-subagent')).toBeUndefined();
    expect(findObject(REPORT, 'rule_file', '/home/user/example/missing.md')).toBeUndefined();
  });

  it('FIND-06: the kind decides where to look', () => {
    expect(findObject(REPORT, 'skill', '/home/user/example/CLAUDE.md')).toBeUndefined();
    expect(findObject(REPORT, 'rule_file', 'alpha')).toBeUndefined();
  });

  it('FIND-07: the key is matched exactly, not decoded', () => {
    const grilling = objectSummary('example-plugin:grilling');
    const report = reportOf({ skills: [grilling] });
    expect(findObject(report, 'skill', 'example-plugin:grilling')).toEqual(grilling);
    expect(findObject(report, 'skill', 'example-plugin%3Agrilling')).toBeUndefined();
  });
});

describe('countsText', () => {
  it('COUNT-01: one Session, both fields', () => {
    const summary = objectSummary('alpha', {
      sessions: 1,
      invocation: { used_as_needed: 1 },
      execution: { followed: 1 },
    });
    expect(countsText(summary)).toBe(
      '1 Session. invocation: used_as_needed 1. execution: followed 1.',
    );
  });

  it('COUNT-02: several Sessions, an empty field is left out', () => {
    const summary = objectSummary('alpha', {
      sessions: 3,
      invocation: { not_relevant: 3 },
      execution: {},
    });
    expect(countsText(summary)).toBe('3 Sessions. invocation: not_relevant 3.');
  });

  it("COUNT-03: labels come in the Report's order", () => {
    const summary = objectSummary('alpha', {
      sessions: 2,
      invocation: { unwarranted: 1, missed: 1 },
      execution: { followed: 1 },
    });
    expect(countsText(summary)).toBe(
      '2 Sessions. invocation: unwarranted 1, missed 1. execution: followed 1.',
    );
  });

  it('COUNT-04: cannot_judge is left out', () => {
    const summary = objectSummary('helper', {
      sessions: 3,
      invocation: { used_as_needed: 2, cannot_judge: 1 },
      execution: { done_well: 1, cannot_judge: 1 },
    });
    expect(countsText(summary)).toBe(
      '3 Sessions. invocation: used_as_needed 2. execution: done_well 1.',
    );
  });

  it('COUNT-05: a field with only cannot_judge is left out', () => {
    const summary = objectSummary('alpha', {
      sessions: 1,
      invocation: { cannot_judge: 1 },
      execution: {},
    });
    expect(countsText(summary)).toBe('1 Session.');
  });

  it('COUNT-06: a Grader failure is not shown', () => {
    const summary = objectSummary('helper', {
      sessions: 1,
      invocation: { cannot_judge: 1 },
      execution: { cannot_judge: 1 },
      graderFailed: 1,
      failures: [{ sessionId: SESSION, failure: 'model call failed' }],
    });
    const text = countsText(summary);
    expect(text).toBe('1 Session.');
    expect(text).not.toContain('Grader failed');
    expect(text).not.toContain('model call failed');
  });

  it('COUNT-07: a Rule File lists adherence without cannot_judge', () => {
    const summary = ruleFileSummary('/home/user/example/CLAUDE.md', {
      sessions: 3,
      adherence: { followed: 4, violated: 2, not_applicable: 1, cannot_judge: 2 },
    });
    expect(countsText(summary)).toBe(
      '3 Sessions. adherence: followed 4, violated 2, not_applicable 1.',
    );
  });

  it('COUNT-08: a failed Rule File shows only its Session count', () => {
    const summary = ruleFileSummary('/home/user/example/AGENTS.md', {
      sessions: 1,
      adherence: {},
      graderFailed: 1,
      failures: [{ sessionId: SESSION, failure: 'model call failed' }],
    });
    expect(countsText(summary)).toBe('1 Session.');
  });

  it('COUNT-09: numbers are plain digits', () => {
    const summary = objectSummary('alpha', { sessions: 1234 });
    expect(countsText(summary).startsWith('1234 Sessions.')).toBe(true);
  });
});

/** The 7 objects of the Mock Report with their counts lines (test-cases.md, Conventions). */
const MOCK_ROWS: [ObjectKind, string, string][] = [
  [
    'skill',
    'example-plugin:grilling',
    '2 Sessions. invocation: unwarranted 1, missed 1. execution: followed 1.',
  ],
  ['skill', 'archify', '2 Sessions. invocation: not_relevant 2.'],
  ['skill', 'tdd', '1 Session.'],
  [
    'subagent',
    'code-reviewer',
    '1 Session. invocation: used_as_needed 1. execution: done_poorly 1.',
  ],
  ['subagent', 'Explore', '2 Sessions. invocation: used_as_needed 1. execution: done_well 1.'],
  [
    'rule_file',
    '/home/user/example/CLAUDE.md',
    '2 Sessions. adherence: followed 2, violated 2, not_applicable 1.',
  ],
  ['rule_file', '/home/user/example/AGENTS.md', '1 Session.'],
];

/** A direct lookup, so these cases do not depend on findObject. */
function lookUp(report: Report, kind: ObjectKind, key: string): Summary | undefined {
  if (kind === 'skill') return report.skills.find((s) => s.name === key);
  if (kind === 'subagent') return report.subagents.find((s) => s.name === key);
  return report.ruleFiles.find((r) => r.path === key);
}

describe('Mock Report', () => {
  it('VIEW-01: holds the expected objects by kind, in order', () => {
    const report = buildReport(MOCK_GRADE_OUTPUTS);
    expect(report.skills.map((s) => s.name)).toEqual(['example-plugin:grilling', 'archify', 'tdd']);
    expect(report.subagents.map((s) => s.name)).toEqual(['code-reviewer', 'Explore']);
    expect(report.ruleFiles.map((r) => r.path)).toEqual([
      '/home/user/example/CLAUDE.md',
      '/home/user/example/AGENTS.md',
    ]);
  });

  it('VIEW-02: each counts line is in the default Markdown', () => {
    const report = buildReport(MOCK_GRADE_OUTPUTS);
    const markdown = renderMarkdown(report);
    for (const [kind, key] of MOCK_ROWS) {
      const summary = lookUp(report, kind, key);
      expect(summary, `${kind} ${key}`).toBeDefined();
      if (summary === undefined) continue;
      const counts = countsText(summary);
      const line =
        summary.problems.length > 0 ? `### \`${key}\`\n\n${counts}` : `- \`${key}\`: ${counts}`;
      expect(markdown).toContain(line);
    }
  });

  it('VIEW-03: each counts line is the expected text', () => {
    const report = buildReport(MOCK_GRADE_OUTPUTS);
    for (const [kind, key, line] of MOCK_ROWS) {
      const summary = lookUp(report, kind, key);
      expect(summary, `${kind} ${key}`).toBeDefined();
      if (summary === undefined) continue;
      expect(countsText(summary)).toBe(line);
    }
  });
});
