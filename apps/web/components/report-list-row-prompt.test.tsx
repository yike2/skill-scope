// @vitest-environment jsdom
import type { GradeOutput } from '@skill-scope/grader';
import { buildReport } from '@skill-scope/report';
import { cleanup, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MOCK_GRADE_OUTPUTS } from '../src/mock/grade-outputs.ts';
import type { ObjectKind } from '../src/report-view.ts';
import { ReportList } from './report-list.tsx';

afterEach(() => {
  cleanup();
});

const MOCK_REPORT = buildReport(MOCK_GRADE_OUTPUTS);
const CLAUDE_MD = '/home/user/example/CLAUDE.md';
const AGENTS_MD = '/home/user/example/AGENTS.md';

// A Report with a Skill and a Rule File but no Subagents, so its Subagents group says "None graded.".
const NO_SUBAGENTS: GradeOutput = {
  status: 'graded',
  sessionId: 'sess-0001',
  grader: { model: 'sonnet', promptVersion: 'test00000001' },
  usage: [],
  results: [
    {
      target: { kind: 'skill', name: 'tdd' },
      reason: 'made-up reason',
      invocation: 'used_as_needed',
      execution: 'followed',
      evidence: [[1]],
    },
    {
      target: { kind: 'rule_file', path: CLAUDE_MD, contentHash: 'made-up-hash' },
      reason: 'made-up reason',
      instructions: [
        {
          quote: 'Made-up instruction.',
          reason: 'made-up',
          adherence: 'followed',
          evidence: [[1]],
        },
      ],
    },
  ],
};

type RowPrompt = (row: { kind: ObjectKind; name: string }) => ReactNode;

function promptControl(): RowPrompt {
  return vi.fn((row: { kind: ObjectKind; name: string }) => (
    <button type="button">{`prompt ${row.kind} ${row.name}`}</button>
  ));
}

/** The object rows: the rows holding a link. */
function objectRows(): HTMLElement[] {
  return screen.getAllByRole('row').filter((row) => within(row).queryByRole('link') !== null);
}

/** The header cell texts of the column header row of the first table. */
function headers(container: HTMLElement): string[] {
  const row = container.querySelector('thead tr');
  if (row === null) throw new Error('no header row');
  return Array.from(row.children).map((cell) => (cell.textContent ?? '').trim());
}

function rowGroupSpans(container: HTMLElement): number[] {
  return Array.from(container.querySelectorAll<HTMLTableCellElement>('th[scope="rowgroup"]')).map(
    (th) => th.colSpan,
  );
}

function noneGradedSpan(): number {
  const cell = screen.getByText('None graded.').closest('td');
  if (cell === null) throw new Error('no None graded. cell');
  return cell.colSpan;
}

/** The buttons of a row other than its label badges (which are buttons for their tooltips). */
function rowButtons(row: HTMLElement): HTMLElement[] {
  return within(row)
    .queryAllByRole('button')
    .filter((button) => button.dataset.slot !== 'badge');
}

describe('ReportList rowPrompt', () => {
  it('LIST-P-01: with rowPrompt the header has Name, Sessions, Labels, Prompt, Problems', () => {
    const { container } = render(<ReportList report={MOCK_REPORT} rowPrompt={promptControl()} />);
    expect(headers(container)).toEqual(['Name', 'Sessions', 'Labels', 'Prompt', 'Problems']);
  });

  it('LIST-P-02: each row holds its prompt control in the fourth cell, called with kind and name', () => {
    const rowPrompt = vi.fn((row: { kind: ObjectKind; name: string }) => (
      <button type="button">{`prompt ${row.kind} ${row.name}`}</button>
    ));
    render(<ReportList report={MOCK_REPORT} rowPrompt={rowPrompt} />);
    const rows = objectRows();
    expect(rows).toHaveLength(7);
    for (const row of rows) {
      expect(row.children).toHaveLength(5);
      const buttons = rowButtons(row);
      expect(buttons).toHaveLength(1);
      expect(row.children[3]?.contains(buttons[0] ?? null)).toBe(true);
    }
    expect(rowPrompt.mock.calls.map(([row]) => row)).toEqual([
      { kind: 'skill', name: 'example-plugin:grilling' },
      { kind: 'skill', name: 'archify' },
      { kind: 'skill', name: 'tdd' },
      { kind: 'subagent', name: 'code-reviewer' },
      { kind: 'subagent', name: 'Explore' },
      { kind: 'rule_file', name: CLAUDE_MD },
      { kind: 'rule_file', name: AGENTS_MD },
    ]);
  });

  it('LIST-P-03: with rowPrompt and rowAction the prompt is in Prompt, the action in Problems', () => {
    render(
      <ReportList
        report={MOCK_REPORT}
        rowPrompt={promptControl()}
        rowAction={({ kind, name }) => <button type="button">{`act ${kind} ${name}`}</button>}
      />,
    );
    for (const row of objectRows()) {
      expect(row.children).toHaveLength(5);
      const prompt = within(row).getByRole('button', { name: /^prompt / });
      const action = within(row).getByRole('button', { name: /^act / });
      expect(row.children[3]?.contains(prompt)).toBe(true);
      expect(row.children[4]?.contains(action)).toBe(true);
    }
  });

  it('LIST-P-04: with rowPrompt the group headers and "None graded." span 5 columns', () => {
    const { container } = render(
      <ReportList report={buildReport([NO_SUBAGENTS])} rowPrompt={promptControl()} />,
    );
    expect(rowGroupSpans(container)).toEqual([5, 5, 5]);
    expect(noneGradedSpan()).toBe(5);
  });

  it('LIST-P-05: a row whose rowPrompt returns null has an empty Prompt cell', () => {
    const rowPrompt = (row: { kind: ObjectKind; name: string }) =>
      row.name === 'archify' ? null : <button type="button">{`prompt ${row.name}`}</button>;
    render(<ReportList report={MOCK_REPORT} rowPrompt={rowPrompt} />);
    const archify = objectRows().find((row) =>
      within(row).queryByRole('link', { name: 'archify' }),
    );
    if (archify === undefined) throw new Error('no archify row');
    expect(archify.children).toHaveLength(5);
    expect(archify.children[3]?.childNodes).toHaveLength(0);
    expect(rowButtons(archify)).toHaveLength(0);
  });

  it('LIST-P-06: without rowPrompt the table keeps four columns (unlike with it)', () => {
    const withPrompt = render(
      <ReportList report={buildReport([NO_SUBAGENTS])} rowPrompt={promptControl()} />,
    );
    expect(headers(withPrompt.container)).toContain('Prompt');
    withPrompt.unmount();

    const { container } = render(<ReportList report={buildReport([NO_SUBAGENTS])} />);
    expect(headers(container)).toEqual(['Name', 'Sessions', 'Labels', 'Problems']);
    expect(rowGroupSpans(container)).toEqual([4, 4, 4]);
    expect(noneGradedSpan()).toBe(4);
    for (const row of objectRows()) expect(row.children).toHaveLength(4);
  });
});
