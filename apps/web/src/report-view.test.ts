import { buildReport, renderMarkdown } from '@skill-scope/report';
import type { ObjectSummary, Report, RuleFileSummary } from '@skill-scope/report';
import { describe, expect, it } from 'vitest';
import { MOCK_GRADE_OUTPUTS } from './mock/grade-outputs.ts';
import { findObject, labelCounts, labelText, labelTone } from './report-view.ts';
import type { FieldCounts, Label, ObjectKind, Summary } from './report-view.ts';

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

describe('labelCounts', () => {
  it('COUNT-01: one Session, both fields', () => {
    const summary = objectSummary('alpha', {
      sessions: 1,
      invocation: { used_as_needed: 1 },
      execution: { followed: 1 },
    });
    expect(labelCounts(summary)).toEqual([
      { field: 'invocation', counts: [{ label: 'used_as_needed', n: 1 }] },
      { field: 'execution', counts: [{ label: 'followed', n: 1 }] },
    ]);
  });

  it('COUNT-02: several Sessions, an empty field is left out', () => {
    const summary = objectSummary('alpha', {
      sessions: 3,
      invocation: { not_relevant: 3 },
      execution: {},
    });
    expect(labelCounts(summary)).toEqual([
      { field: 'invocation', counts: [{ label: 'not_relevant', n: 3 }] },
    ]);
  });

  it("COUNT-03: labels come in the Report's order", () => {
    const summary = objectSummary('alpha', {
      sessions: 2,
      invocation: { unwarranted: 1, missed: 1 },
      execution: { followed: 1 },
    });
    expect(labelCounts(summary)).toEqual([
      {
        field: 'invocation',
        counts: [
          { label: 'unwarranted', n: 1 },
          { label: 'missed', n: 1 },
        ],
      },
      { field: 'execution', counts: [{ label: 'followed', n: 1 }] },
    ]);
  });

  it('COUNT-04: cannot_judge is left out', () => {
    const summary = objectSummary('helper', {
      sessions: 3,
      invocation: { used_as_needed: 2, cannot_judge: 1 },
      execution: { done_well: 1, cannot_judge: 1 },
    });
    const result = labelCounts(summary);
    expect(result).toEqual([
      { field: 'invocation', counts: [{ label: 'used_as_needed', n: 2 }] },
      { field: 'execution', counts: [{ label: 'done_well', n: 1 }] },
    ]);
    for (const { counts } of result) {
      expect(counts.map((c) => c.label)).not.toContain('cannot_judge');
    }
  });

  it('COUNT-05: a field with only cannot_judge is left out', () => {
    const summary = objectSummary('alpha', {
      sessions: 1,
      invocation: { cannot_judge: 1 },
      execution: {},
    });
    expect(labelCounts(summary)).toEqual([]);
  });

  it('COUNT-06: a Grader failure is not counted', () => {
    const summary = objectSummary('helper', {
      sessions: 1,
      invocation: { cannot_judge: 1 },
      execution: { cannot_judge: 1 },
      graderFailed: 1,
      failures: [{ sessionId: SESSION, failure: 'model call failed' }],
    });
    const result = labelCounts(summary);
    expect(result).toEqual([]);
    const json = JSON.stringify(result);
    expect(json).not.toContain('model call failed');
    expect(json).not.toContain('graderFailed');
  });

  it('COUNT-07: a Rule File lists adherence without cannot_judge', () => {
    const summary = ruleFileSummary('/home/user/example/CLAUDE.md', {
      sessions: 3,
      adherence: { followed: 4, violated: 2, not_applicable: 1, cannot_judge: 2 },
    });
    expect(labelCounts(summary)).toEqual([
      {
        field: 'adherence',
        counts: [
          { label: 'followed', n: 4 },
          { label: 'violated', n: 2 },
          { label: 'not_applicable', n: 1 },
        ],
      },
    ]);
  });

  it('COUNT-08: a failed Rule File has no counts', () => {
    const summary = ruleFileSummary('/home/user/example/AGENTS.md', {
      sessions: 1,
      adherence: {},
      graderFailed: 1,
      failures: [{ sessionId: SESSION, failure: 'model call failed' }],
    });
    expect(labelCounts(summary)).toEqual([]);
  });

  it('COUNT-09: counts are numbers, and Sessions is not a label count', () => {
    const summary = objectSummary('alpha', {
      sessions: 1234,
      invocation: { used_as_needed: 1234 },
    });
    const result = labelCounts(summary);
    expect(result).toEqual([
      { field: 'invocation', counts: [{ label: 'used_as_needed', n: 1234 }] },
    ]);
    expect(typeof result[0]?.counts[0]?.n).toBe('number');
  });

  it('COUNT-10: an empty summary has no counts', () => {
    const skill = objectSummary('alpha', { invocation: {}, execution: {}, graderFailed: 0 });
    const ruleFile = ruleFileSummary('/home/user/example/CLAUDE.md', {
      adherence: {},
      graderFailed: 0,
    });
    expect(labelCounts(skill)).toEqual([]);
    expect(labelCounts(ruleFile)).toEqual([]);
  });
});

describe('labelText and labelTone', () => {
  const TEXTS: [Label, string][] = [
    ['used_as_needed', 'used as needed'],
    ['unwarranted', 'unwarranted'],
    ['missed', 'missed'],
    ['not_relevant', 'not relevant'],
    ['followed', 'followed'],
    ['not_followed', 'not followed'],
    ['done_well', 'done well'],
    ['done_poorly', 'done poorly'],
    ['violated', 'violated'],
    ['not_applicable', 'not applicable'],
    ['cannot_judge', 'cannot judge'],
  ];

  it('LABEL-01: every label has readable lower-case text', () => {
    for (const [label, text] of TEXTS) {
      const result = labelText(label);
      expect(result, label).toBe(text);
      expect(result, label).not.toContain('_');
      expect(result, label).toBe(result.toLowerCase());
    }
  });

  it('LABEL-02: the problem labels are bad', () => {
    const labels: Label[] = ['missed', 'unwarranted', 'not_followed', 'done_poorly', 'violated'];
    for (const label of labels) expect(labelTone(label), label).toBe('bad');
  });

  it('LABEL-03: the labels of things done right are good', () => {
    const labels: Label[] = ['used_as_needed', 'followed', 'done_well'];
    for (const label of labels) expect(labelTone(label), label).toBe('good');
  });

  it('LABEL-04: the labels that do not apply are neutral', () => {
    const labels: Label[] = ['not_relevant', 'not_applicable', 'cannot_judge'];
    for (const label of labels) expect(labelTone(label), label).toBe('neutral');
  });
});

/** The 7 objects of the Mock Report with their label counts (test-cases.md, Conventions). */
const MOCK_ROWS: [ObjectKind, string, FieldCounts[]][] = [
  [
    'skill',
    'example-plugin:grilling',
    [
      {
        field: 'invocation',
        counts: [
          { label: 'unwarranted', n: 1 },
          { label: 'missed', n: 1 },
        ],
      },
      { field: 'execution', counts: [{ label: 'followed', n: 1 }] },
    ],
  ],
  ['skill', 'archify', [{ field: 'invocation', counts: [{ label: 'not_relevant', n: 2 }] }]],
  ['skill', 'tdd', []],
  [
    'subagent',
    'code-reviewer',
    [
      { field: 'invocation', counts: [{ label: 'used_as_needed', n: 1 }] },
      { field: 'execution', counts: [{ label: 'done_poorly', n: 1 }] },
    ],
  ],
  [
    'subagent',
    'Explore',
    [
      { field: 'invocation', counts: [{ label: 'used_as_needed', n: 1 }] },
      { field: 'execution', counts: [{ label: 'done_well', n: 1 }] },
    ],
  ],
  [
    'rule_file',
    '/home/user/example/CLAUDE.md',
    [
      {
        field: 'adherence',
        counts: [
          { label: 'followed', n: 2 },
          { label: 'violated', n: 2 },
          { label: 'not_applicable', n: 1 },
        ],
      },
    ],
  ],
  ['rule_file', '/home/user/example/AGENTS.md', []],
];

/** A direct lookup, so these cases do not depend on findObject. */
function lookUp(report: Report, kind: ObjectKind, key: string): Summary | undefined {
  if (kind === 'skill') return report.skills.find((s) => s.name === key);
  if (kind === 'subagent') return report.subagents.find((s) => s.name === key);
  return report.ruleFiles.find((r) => r.path === key);
}

/** The default Markdown's counts line, built from the Sessions number and labelCounts. */
function markdownCountsLine(summary: Summary): string {
  const parts = [`${summary.sessions} ${summary.sessions === 1 ? 'Session' : 'Sessions'}.`];
  for (const { field, counts } of labelCounts(summary)) {
    parts.push(`${field}: ${counts.map(({ label, n }) => `${label} ${n}`).join(', ')}.`);
  }
  return parts.join(' ');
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

  it('VIEW-02: the label counts match the counts lines of the default Markdown', () => {
    const report = buildReport(MOCK_GRADE_OUTPUTS);
    const markdown = renderMarkdown(report);
    for (const [kind, key] of MOCK_ROWS) {
      const summary = lookUp(report, kind, key);
      expect(summary, `${kind} ${key}`).toBeDefined();
      if (summary === undefined) continue;
      const counts = markdownCountsLine(summary);
      const line =
        summary.problems.length > 0 ? `### \`${key}\`\n\n${counts}\n` : `- \`${key}\`: ${counts}\n`;
      expect(markdown).toContain(line);
    }
  });

  it('VIEW-03: each object has the expected label counts', () => {
    const report = buildReport(MOCK_GRADE_OUTPUTS);
    for (const [kind, key, expected] of MOCK_ROWS) {
      const summary = lookUp(report, kind, key);
      expect(summary, `${kind} ${key}`).toBeDefined();
      if (summary === undefined) continue;
      expect(labelCounts(summary), `${kind} ${key}`).toEqual(expected);
    }
  });

  it('VIEW-04: every occurrence of every problem has a bad label', () => {
    const report = buildReport(MOCK_GRADE_OUTPUTS);
    const problems = [...report.skills, ...report.subagents, ...report.ruleFiles].flatMap(
      (s) => s.problems,
    );
    const occurrences = problems.flatMap((p) => p.occurrences);
    expect(problems).toHaveLength(4);
    expect(occurrences).toHaveLength(5);
    for (const occurrence of occurrences) {
      expect(
        occurrence.labels.some((label) => labelTone(label) === 'bad'),
        `${occurrence.sessionId} ${occurrence.labels.join(', ')}`,
      ).toBe(true);
    }
  });
});
