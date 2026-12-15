// @vitest-environment jsdom
import { buildReport } from '@skill-scope/report';
import { cleanup, render, screen, within } from '@testing-library/react';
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

/** The object rows: the rows holding a link. */
function objectRows(): HTMLElement[] {
  return screen.getAllByRole('row').filter((row) => within(row).queryByRole('link') !== null);
}

/** The buttons of a row other than its label badges (which are buttons for their tooltips). */
function rowButtons(row: HTMLElement): HTMLElement[] {
  return within(row)
    .queryAllByRole('button')
    .filter((button) => button.dataset.slot !== 'badge');
}

describe('ReportList rowAction', () => {
  it('LIST-D-01: each row holds its action in the Problems cell; without rowAction no row holds a button', () => {
    const rowAction = vi.fn((row: { kind: ObjectKind; name: string }) => (
      <button type="button">{`act ${row.kind} ${row.name}`}</button>
    ));
    const { unmount } = render(<ReportList report={MOCK_REPORT} rowAction={rowAction} />);
    const rows = objectRows();
    expect(rows).toHaveLength(7);
    for (const row of rows) {
      const buttons = rowButtons(row);
      expect(buttons).toHaveLength(1);
      // The fourth cell is Problems.
      expect(row.children[3]?.contains(buttons[0] ?? null)).toBe(true);
    }
    // Exactly the kind and the name (or path) of each row.
    expect(rowAction.mock.calls.map(([row]) => row)).toEqual([
      { kind: 'skill', name: 'example-plugin:grilling' },
      { kind: 'skill', name: 'archify' },
      { kind: 'skill', name: 'tdd' },
      { kind: 'subagent', name: 'code-reviewer' },
      { kind: 'subagent', name: 'Explore' },
      { kind: 'rule_file', name: CLAUDE_MD },
      { kind: 'rule_file', name: AGENTS_MD },
    ]);
    unmount();

    render(<ReportList report={MOCK_REPORT} />);
    for (const row of objectRows()) expect(rowButtons(row)).toHaveLength(0);
  });
});
