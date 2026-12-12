// @vitest-environment jsdom
import { buildReport } from '@skill-scope/report';
import type { ObjectSummary, Report, RuleFileSummary } from '@skill-scope/report';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MOCK_GRADE_OUTPUTS } from '../src/mock/grade-outputs.ts';
import { ReportList } from './report-list.tsx';

afterEach(() => {
  cleanup();
});

const MOCK_REPORT = buildReport(MOCK_GRADE_OUTPUTS);
const CLAUDE_MD = '/home/user/example/CLAUDE.md';
const AGENTS_MD = '/home/user/example/AGENTS.md';

function skill(name: string): ObjectSummary {
  return {
    name,
    sessions: 1,
    invocation: { used_as_needed: 1 },
    execution: { followed: 1 },
    graderFailed: 0,
    problems: [],
  };
}

function ruleFile(path: string): RuleFileSummary {
  return { path, sessions: 1, adherence: { followed: 1 }, graderFailed: 0, problems: [] };
}

function reportOf(patch: Partial<Report>): Report {
  return { ...buildReport([]), ...patch };
}

/** The list item that holds the link with this name. */
function rowOf(name: string): HTMLElement {
  const rows = screen
    .getAllByRole('listitem')
    .filter((item) => within(item).queryByRole('link', { name }) !== null);
  expect(rows, name).toHaveLength(1);
  const [row] = rows;
  if (row === undefined) throw new Error(`no row for ${name}`);
  return row;
}

function isBefore(a: Node, b: Node): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

describe('ReportList', () => {
  it('LIST-01: an empty Report shows the empty note and nothing else', () => {
    render(<ReportList report={buildReport([])} />);
    expect(
      screen.getByText('No Evaluation Results yet. They appear after the first grading run.'),
    ).toBeDefined();
    for (const name of ['Skills', 'Subagents', 'Rule Files']) {
      expect(screen.queryByRole('heading', { name })).toBeNull();
    }
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    expect(screen.queryByText('None graded.')).toBeNull();
  });

  it('LIST-02: the Mock Report shows the three kinds in order', () => {
    render(<ReportList report={MOCK_REPORT} />);
    const skills = screen.getByRole('heading', { level: 2, name: 'Skills' });
    const subagents = screen.getByRole('heading', { level: 2, name: 'Subagents' });
    const ruleFiles = screen.getByRole('heading', { level: 2, name: 'Rule Files' });
    expect(isBefore(skills, subagents)).toBe(true);
    expect(isBefore(subagents, ruleFiles)).toBe(true);
    expect(
      screen.queryByText('No Evaluation Results yet. They appear after the first grading run.'),
    ).toBeNull();
  });

  it('LIST-03: each object links to its detail page', () => {
    render(<ReportList report={MOCK_REPORT} />);
    const links = screen
      .getAllByRole('link')
      .map((link) => [link.textContent, link.getAttribute('href')]);
    expect(links).toEqual([
      ['example-plugin:grilling', '/skills/example-plugin%3Agrilling'],
      ['archify', '/skills/archify'],
      ['tdd', '/skills/tdd'],
      ['code-reviewer', '/subagents/code-reviewer'],
      ['Explore', '/subagents/Explore'],
      [CLAUDE_MD, '/rule-files?path=%2Fhome%2Fuser%2Fexample%2FCLAUDE.md'],
      [AGENTS_MD, '/rule-files?path=%2Fhome%2Fuser%2Fexample%2FAGENTS.md'],
    ]);
  });

  it("LIST-04: objects come in the Report's order", () => {
    render(<ReportList report={MOCK_REPORT} />);
    expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual([
      'example-plugin:grilling',
      'archify',
      'tdd',
      'code-reviewer',
      'Explore',
      CLAUDE_MD,
      AGENTS_MD,
    ]);
  });

  it('LIST-05: each row holds its counts line and number of problems', () => {
    render(<ReportList report={MOCK_REPORT} />);
    const rows: [string, string, string][] = [
      [
        'example-plugin:grilling',
        '2 Sessions. invocation: unwarranted 1, missed 1. execution: followed 1.',
        '1 problem',
      ],
      ['archify', '2 Sessions. invocation: not_relevant 2.', 'No problems'],
      ['tdd', '1 Session.', 'No problems'],
      [
        'code-reviewer',
        '1 Session. invocation: used_as_needed 1. execution: done_poorly 1.',
        '1 problem',
      ],
      [
        'Explore',
        '2 Sessions. invocation: used_as_needed 1. execution: done_well 1.',
        'No problems',
      ],
      [CLAUDE_MD, '2 Sessions. adherence: followed 2, violated 2, not_applicable 1.', '2 problems'],
      [AGENTS_MD, '1 Session.', 'No problems'],
    ];
    for (const [name, counts, problems] of rows) {
      const text = rowOf(name).textContent ?? '';
      expect(text, name).toContain(counts);
      expect(text, name).toContain(problems);
      if (problems === '1 problem') expect(text, name).not.toMatch(/1 problems/);
    }
  });

  it('LIST-06: conditions, skipped Sessions, Grader failures and cannot_judge are not shown', () => {
    const { container } = render(<ReportList report={MOCK_REPORT} />);
    expect(screen.getAllByRole('link')).toHaveLength(7);
    const text = container.textContent ?? '';
    for (const hidden of [
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
      '00000000-0000-4000-8000-000000000003',
      'session_too_long',
      'sonnet',
      'mock00000001',
      'model call failed',
      'cannot_judge',
      'insufficient_evidence',
      'Grader failed',
      '612480',
      'The Grader could not produce a valid result for this object.',
    ]) {
      expect(text).not.toContain(hidden);
    }
  });

  it('LIST-07: a kind with no objects shows None graded.', () => {
    render(<ReportList report={reportOf({ skills: [skill('alpha')] })} />);
    const skills = screen.getByRole('heading', { level: 2, name: 'Skills' });
    const subagents = screen.getByRole('heading', { level: 2, name: 'Subagents' });
    const ruleFiles = screen.getByRole('heading', { level: 2, name: 'Rule Files' });
    const link = screen.getByRole('link', { name: 'alpha' });
    expect(isBefore(skills, link) && isBefore(link, subagents)).toBe(true);
    const notes = screen.getAllByText('None graded.');
    expect(notes).toHaveLength(2);
    const [first, second] = notes;
    if (first === undefined || second === undefined) throw new Error('expected two notes');
    expect(isBefore(subagents, first) && isBefore(first, ruleFiles)).toBe(true);
    expect(isBefore(ruleFiles, second)).toBe(true);
  });

  it('LIST-08: a path holding HTML shows as text', () => {
    const path = '/home/user/example/<img src=x onerror=alert(1)>.md';
    const { container } = render(<ReportList report={reportOf({ ruleFiles: [ruleFile(path)] })} />);
    const link = screen.getByRole('link', { name: path });
    expect(link.textContent).toBe(path);
    expect(container.querySelector('img')).toBeNull();
    expect(link.getAttribute('href')).toBe(`/rule-files?path=${encodeURIComponent(path)}`);
  });
});
