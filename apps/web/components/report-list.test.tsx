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

/** The badges inside an element, as [text, tone] pairs in document order. */
function badgesIn(el: Element): [string, string | null][] {
  return Array.from(el.querySelectorAll('[data-slot="badge"]')).map((badge) => [
    textOf(badge),
    badge.getAttribute('data-variant'),
  ]);
}

const EMPTY_NOTE = 'No Evaluation Results yet. They appear after the first grading run.';
const S1 = '00000000-0000-4000-8000-000000000001';

/** BADGE-03: every label of each kind, cannot_judge included. */
const ALL_LABELS_REPORT = reportOf({
  skills: [
    {
      name: 'alpha',
      sessions: 15,
      invocation: {
        used_as_needed: 1,
        unwarranted: 2,
        missed: 1234,
        not_relevant: 4,
        cannot_judge: 5,
      },
      execution: { followed: 1, not_followed: 2, done_well: 3, done_poorly: 4, cannot_judge: 5 },
      graderFailed: 0,
      problems: [],
    },
  ],
  ruleFiles: [
    {
      path: CLAUDE_MD,
      sessions: 3,
      adherence: { followed: 1, violated: 2, not_applicable: 3, cannot_judge: 4 },
      graderFailed: 0,
      problems: [],
    },
  ],
});

const RAW_VALUES = [
  'not_relevant',
  'used_as_needed',
  'not_followed',
  'done_well',
  'done_poorly',
  'not_applicable',
  'cannot_judge',
  'cannot judge',
];

/** A Skill with n problems, each one occurrence labelled missed. */
function skillWithProblems(name: string, n: number, sessions = 1): ObjectSummary {
  return {
    name,
    sessions,
    invocation: n > 0 ? { missed: n } : { used_as_needed: 1 },
    execution: {},
    graderFailed: 0,
    problems: Array.from({ length: n }, (_, i) => ({
      quote: `Quote ${i + 1} of ${name}.`,
      occurrences: [
        { sessionId: S1, labels: ['missed' as const], reason: `Reason ${i + 1}.`, evidence: [] },
      ],
    })),
  };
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

  it('LIST-09: each kind is a group header row with its count', () => {
    const { container } = render(<ReportList report={MOCK_REPORT} />);
    const headers = groupHeaders(container);
    expect(headers).toHaveLength(3);
    const patterns = [/^Skills\s*3$/, /^Subagents\s*2$/, /^Rule Files\s*2$/];
    headers.forEach((th, i) => {
      expect(th.getAttribute('colspan'), `colSpan of group header ${i}`).toBe('4');
      expect(textOf(th)).toMatch(patterns[i] ?? /^$/);
    });
    const linksOf = (kind: string): (string | null)[] =>
      within(groupBody(container, kind))
        .queryAllByRole('link')
        .map((link) => link.textContent);
    expect(linksOf('Skills')).toEqual(['example-plugin:grilling', 'archify', 'tdd']);
    expect(linksOf('Subagents')).toEqual(['code-reviewer', 'Explore']);
    expect(linksOf('Rule Files')).toEqual([CLAUDE_MD, AGENTS_MD]);
  });

  it('LIST-10: a kind with no objects keeps its header, with 0 and one None graded. row', () => {
    const { container } = render(<ReportList report={reportOf({ skills: [skill('alpha')] })} />);
    const headers = groupHeaders(container).map(textOf);
    expect(headers).toHaveLength(3);
    expect(headers[0]).toMatch(/^Skills\s*1$/);
    expect(headers[1]).toMatch(/^Subagents\s*0$/);
    expect(headers[2]).toMatch(/^Rule Files\s*0$/);
    for (const kind of ['Subagents', 'Rule Files']) {
      const body = groupBody(container, kind);
      const rows = Array.from(body.querySelectorAll('tr'));
      expect(rows, kind).toHaveLength(2);
      const row = rows[1];
      expect(row === undefined ? '' : textOf(row), kind).toBe('None graded.');
      expect(within(body).queryAllByRole('link'), kind).toHaveLength(0);
    }
  });

  it('LIST-11: one header row names the four columns, and every object row has four cells', () => {
    const { container } = render(<ReportList report={MOCK_REPORT} />);
    const headerRows = Array.from(container.querySelectorAll('thead tr'));
    expect(headerRows).toHaveLength(1);
    const [headerRow] = headerRows;
    const columns = headerRow === undefined ? [] : Array.from(headerRow.children).map(textOf);
    expect(columns).toEqual(['Name', 'Sessions', 'Labels', 'Problems']);
    for (const name of [
      'example-plugin:grilling',
      'archify',
      'tdd',
      'code-reviewer',
      'Explore',
      CLAUDE_MD,
      AGENTS_MD,
    ]) {
      expect(rowOf(name).children, name).toHaveLength(4);
    }
  });

  it('BADGE-01: the Labels cell shows one badge per label count, with readable text', () => {
    render(<ReportList report={MOCK_REPORT} />);
    const expected: [string, string[]][] = [
      ['example-plugin:grilling', ['unwarranted 1', 'missed 1', 'followed 1']],
      ['archify', ['not relevant 2']],
      ['code-reviewer', ['used as needed 1', 'done poorly 1']],
      ['Explore', ['used as needed 1', 'done well 1']],
      [CLAUDE_MD, ['followed 2', 'violated 2', 'not applicable 1']],
    ];
    for (const [name, texts] of expected) {
      const cell = cellOf(rowOf(name), 2, name);
      expect(
        badgesIn(cell).map(([text]) => text),
        name,
      ).toEqual(texts);
    }
  });

  it('BADGE-02: each badge carries the tone of its label', () => {
    render(<ReportList report={MOCK_REPORT} />);
    const expected: [string, string[]][] = [
      ['example-plugin:grilling', ['bad', 'bad', 'good']],
      ['archify', ['neutral']],
      ['code-reviewer', ['good', 'bad']],
      ['Explore', ['good', 'good']],
      [CLAUDE_MD, ['good', 'bad', 'neutral']],
    ];
    for (const [name, tones] of expected) {
      const cell = cellOf(rowOf(name), 2, name);
      expect(
        badgesIn(cell).map(([, tone]) => tone),
        name,
      ).toEqual(tones);
    }
  });

  it('BADGE-03: every label shows with its text and tone, and cannot_judge never shows', () => {
    const { container } = render(<ReportList report={ALL_LABELS_REPORT} />);
    expect(badgesIn(cellOf(rowOf('alpha'), 2, 'alpha'))).toEqual([
      ['used as needed 1', 'good'],
      ['unwarranted 2', 'bad'],
      ['missed 1234', 'bad'],
      ['not relevant 4', 'neutral'],
      ['followed 1', 'good'],
      ['not followed 2', 'bad'],
      ['done well 3', 'good'],
      ['done poorly 4', 'bad'],
    ]);
    expect(badgesIn(cellOf(rowOf(CLAUDE_MD), 2, CLAUDE_MD))).toEqual([
      ['followed 1', 'good'],
      ['violated 2', 'bad'],
      ['not applicable 3', 'neutral'],
    ]);
    for (const [text] of badgesIn(container)) {
      expect(text.startsWith('cannot judge'), text).toBe(false);
    }
  });

  it('LIST-12: an object with only cannot_judge or a Grader failure shows a dash for labels', () => {
    render(<ReportList report={MOCK_REPORT} />);
    for (const name of ['tdd', AGENTS_MD]) {
      const row = rowOf(name);
      const labels = cellOf(row, 2, name);
      expect(badgesIn(labels), name).toEqual([]);
      expect(textOf(labels), name).toBe('—');
      expect(within(row).queryAllByRole('link', { name }), name).toHaveLength(1);
      expect(textOf(cellOf(row, 1, name)), name).toBe('1');
    }
  });

  it('LIST-13: no raw label value reaches the page', () => {
    for (const report of [MOCK_REPORT, ALL_LABELS_REPORT]) {
      const { container } = render(<ReportList report={report} />);
      const text = container.textContent ?? '';
      for (const raw of RAW_VALUES) expect(text).not.toContain(raw);
      for (const [badge] of badgesIn(container)) expect(badge).not.toContain('_');
      cleanup();
    }
  });

  it('LIST-14: the problem count reads 1 problem or N problems, and a dash for zero', () => {
    const report = reportOf({
      skills: [
        skillWithProblems('zero', 0, 1234),
        skillWithProblems('one', 1),
        skillWithProblems('two', 2),
        skillWithProblems('twelve', 12),
      ],
    });
    render(<ReportList report={report} />);
    const zeroRow = rowOf('zero');
    const zero = cellOf(zeroRow, 3, 'zero');
    expect(textOf(zero)).toContain('—');
    const note = within(zero).queryByText('No problems');
    expect(note, 'No problems in the zero row').not.toBeNull();
    expect(note?.classList.contains('sr-only')).toBe(true);
    expect(textOf(cellOf(rowOf('one'), 3, 'one'))).toBe('1 problem');
    expect(textOf(cellOf(rowOf('two'), 3, 'two'))).toBe('2 problems');
    expect(textOf(cellOf(rowOf('twelve'), 3, 'twelve'))).toBe('12 problems');
    expect(textOf(cellOf(zeroRow, 1, 'zero'))).toBe('1234');
  });

  it('LIST-15: the empty note sits in an empty state', () => {
    render(<ReportList report={buildReport([])} />);
    const note = screen.getByText(EMPTY_NOTE);
    expect(note.closest('[data-slot="empty"]')).not.toBeNull();
  });

  it('LIST-16: with linkParam every row link carries it; without it, links are unchanged', () => {
    const param = 'runtime=rt-1&day=2026-12-10';
    const { unmount } = render(<ReportList report={MOCK_REPORT} linkParam={param} />);
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      `/skills/example-plugin%3Agrilling?${param}`,
      `/skills/archify?${param}`,
      `/skills/tdd?${param}`,
      `/subagents/code-reviewer?${param}`,
      `/subagents/Explore?${param}`,
      `/rule-files?path=%2Fhome%2Fuser%2Fexample%2FCLAUDE.md&${param}`,
      `/rule-files?path=%2Fhome%2Fuser%2Fexample%2FAGENTS.md&${param}`,
    ]);
    unmount();

    render(<ReportList report={MOCK_REPORT} />);
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '/skills/example-plugin%3Agrilling',
      '/skills/archify',
      '/skills/tdd',
      '/subagents/code-reviewer',
      '/subagents/Explore',
      '/rule-files?path=%2Fhome%2Fuser%2Fexample%2FCLAUDE.md',
      '/rule-files?path=%2Fhome%2Fuser%2Fexample%2FAGENTS.md',
    ]);
  });
});
