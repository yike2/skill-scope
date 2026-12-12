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

/** The table row that holds the link with this name; its cells are Name, Sessions, Labels, Problems. */
function rowOf(name: string): HTMLElement {
  const rows = screen
    .queryAllByRole('row')
    .filter((item) => within(item).queryByRole('link', { name }) !== null);
  expect(rows, name).toHaveLength(1);
  const [row] = rows;
  if (row === undefined) throw new Error(`no row for ${name}`);
  return row;
}

function cellOf(row: HTMLElement, index: number, name: string): HTMLElement {
  const cell = row.children[index];
  expect(cell, `cell ${index} of ${name}`).toBeDefined();
  if (!(cell instanceof HTMLElement)) throw new Error(`no cell ${index} for ${name}`);
  return cell;
}

function isBefore(a: Node, b: Node): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

function textOf(node: Node): string {
  return (node.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function groupHeaders(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('th[scope="rowgroup"]'));
}

/** The tbody whose group header row starts with this kind name. */
function groupBody(container: HTMLElement, kind: string): HTMLElement {
  const headers = groupHeaders(container).filter((th) => textOf(th).startsWith(kind));
  expect(headers, `group header ${kind}`).toHaveLength(1);
  const body = headers[0]?.closest('tbody');
  expect(body, `tbody of ${kind}`).toBeTruthy();
  if (body === null || body === undefined) throw new Error(`no tbody for ${kind}`);
  return body;
}

describe('ReportList', () => {
  it('LIST-01: an empty Report shows the empty note and nothing else', () => {
    const { container } = render(<ReportList report={buildReport([])} />);
    expect(
      screen.getByText('No Evaluation Results yet. They appear after the first grading run.'),
    ).toBeDefined();
    expect(screen.queryByRole('table')).toBeNull();
    expect(groupHeaders(container)).toHaveLength(0);
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    expect(screen.queryByText('None graded.')).toBeNull();
  });

  it('LIST-02: the Mock Report shows the three kinds in order', () => {
    const { container } = render(<ReportList report={MOCK_REPORT} />);
    expect(screen.queryAllByRole('table')).toHaveLength(1);
    const headers = groupHeaders(container);
    expect(headers).toHaveLength(3);
    const kinds = ['Skills', 'Subagents', 'Rule Files'];
    headers.forEach((th, i) => {
      expect(textOf(th).startsWith(kinds[i] ?? ''), `group header ${i}`).toBe(true);
    });
    const [skills, subagents, ruleFiles] = headers;
    if (skills === undefined || subagents === undefined || ruleFiles === undefined) {
      throw new Error('expected three group headers');
    }
    expect(isBefore(skills, subagents)).toBe(true);
    expect(isBefore(subagents, ruleFiles)).toBe(true);
    const bodies = headers.map((th) => th.closest('tbody'));
    for (const body of bodies) expect(body).toBeTruthy();
    expect(new Set(bodies).size).toBe(3);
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

  it('LIST-05: each row holds its Sessions number and number of problems', () => {
    render(<ReportList report={MOCK_REPORT} />);
    const rows: [string, string, string | undefined][] = [
      ['example-plugin:grilling', '2', '1 problem'],
      ['archify', '2', undefined],
      ['tdd', '1', undefined],
      ['code-reviewer', '1', '1 problem'],
      ['Explore', '2', undefined],
      [CLAUDE_MD, '2', '2 problems'],
      [AGENTS_MD, '1', undefined],
    ];
    for (const [name, sessions, problems] of rows) {
      const row = rowOf(name);
      expect(textOf(cellOf(row, 1, name)), name).toBe(sessions);
      const problemsCell = cellOf(row, 3, name);
      const text = textOf(problemsCell);
      if (problems === undefined) {
        expect(text, name).toContain('—');
        expect(within(problemsCell).queryByText('No problems'), name).not.toBeNull();
        expect(text, name).not.toMatch(/\d+ problems?/);
      } else {
        expect(text, name).toContain(problems);
        if (problems === '1 problem') expect(text, name).not.toMatch(/1 problems/);
      }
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
    const { container } = render(<ReportList report={reportOf({ skills: [skill('alpha')] })} />);
    const skills = groupBody(container, 'Skills');
    const subagents = groupBody(container, 'Subagents');
    const ruleFiles = groupBody(container, 'Rule Files');
    const link = screen.getByRole('link', { name: 'alpha' });
    expect(skills.contains(link)).toBe(true);
    expect(screen.getAllByText('None graded.')).toHaveLength(2);
    expect(within(subagents).queryAllByText('None graded.')).toHaveLength(1);
    expect(within(ruleFiles).queryAllByText('None graded.')).toHaveLength(1);
    expect(within(skills).queryAllByText('None graded.')).toHaveLength(0);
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
