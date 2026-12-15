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

describe('ReportList rowAction', () => {
  it('LIST-D-01: each row holds its action in the Problems cell; without rowAction no row holds a button', () => {
    const rowAction = vi.fn((row: { kind: ObjectKind; key: string; name: string }) => (
      <button type="button">{`act ${row.kind} ${row.key}`}</button>
    ));
    const { unmount } = render(<ReportList report={MOCK_REPORT} rowAction={rowAction} />);
    const rows = objectRows();
    expect(rows).toHaveLength(7);
    for (const row of rows) {
      const buttons = within(row).getAllByRole('button');
      expect(buttons).toHaveLength(1);
      // The fourth cell is Problems.
      expect(row.children[3]?.contains(buttons[0] ?? null)).toBe(true);
    }
    expect(rowAction.mock.calls.map(([row]) => [row.kind, row.key, row.name])).toEqual([
      ['skill', 'example-plugin:grilling', 'example-plugin:grilling'],
      ['skill', 'archify', 'archify'],
      ['skill', 'tdd', 'tdd'],
      ['subagent', 'code-reviewer', 'code-reviewer'],
      ['subagent', 'Explore', 'Explore'],
      ['rule_file', CLAUDE_MD, CLAUDE_MD],
      ['rule_file', AGENTS_MD, AGENTS_MD],
    ]);
    unmount();

    render(<ReportList report={MOCK_REPORT} />);
    for (const row of objectRows()) expect(within(row).queryAllByRole('button')).toHaveLength(0);
  });
});
