// @vitest-environment jsdom
import { buildReport } from '@skill-scope/report';
import { cleanup, createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MOCK_GRADE_OUTPUTS } from '../src/mock/grade-outputs.ts';
import type { ObjectKind } from '../src/report-view.ts';
import { ReportList } from './report-list.tsx';

afterEach(() => {
  cleanup();
});

const MOCK_REPORT = buildReport(MOCK_GRADE_OUTPUTS);
const CLAUDE_MD = '/home/user/example/CLAUDE.md';

type Open = (row: { kind: ObjectKind; name: string }, link: HTMLAnchorElement) => void;

/** Clicks the link with these options; answers whether the click was prevented. */
function click(link: HTMLElement, init: MouseEventInit = {}): boolean {
  const event = createEvent.click(link, { button: 0, ...init });
  fireEvent(link, event);
  return event.defaultPrevented;
}

describe('ReportList onRowOpen', () => {
  it.each([
    ['skill', 'tdd', '/skills/tdd'],
    ['subagent', 'code-reviewer', '/subagents/code-reviewer'],
    ['rule_file', CLAUDE_MD, `/rule-files?path=${encodeURIComponent(CLAUDE_MD)}`],
  ] as const)(
    'ROWOPEN-01: a plain click on a %s name calls onRowOpen with its kind, name and link, and is prevented',
    (kind, name, href) => {
      const onRowOpen = vi.fn<Open>();
      render(<ReportList report={MOCK_REPORT} onRowOpen={onRowOpen} />);
      const link = screen.getByRole('link', { name });
      expect(link.getAttribute('href')).toBe(href);
      expect(click(link)).toBe(true);
      expect(onRowOpen).toHaveBeenCalledTimes(1);
      expect(onRowOpen).toHaveBeenCalledWith({ kind, name }, link);
    },
  );

  it.each([
    ['Ctrl', { ctrlKey: true }],
    ['Cmd', { metaKey: true }],
    ['Shift', { shiftKey: true }],
    ['Alt', { altKey: true }],
    ['middle button', { button: 1 }],
  ] as const)(
    'ROWOPEN-02: a %s click keeps the link: onRowOpen is not called and nothing is prevented',
    (_what, init) => {
      const onRowOpen = vi.fn<Open>();
      render(<ReportList report={MOCK_REPORT} onRowOpen={onRowOpen} />);
      const link = screen.getByRole('link', { name: 'tdd' });
      expect(click(link, init)).toBe(false);
      expect(onRowOpen).not.toHaveBeenCalled();
      expect(link.getAttribute('href')).toBe('/skills/tdd');
    },
  );

  it('ROWOPEN-03: without onRowOpen a plain click is not prevented', () => {
    render(<ReportList report={MOCK_REPORT} />);
    expect(click(screen.getByRole('link', { name: 'tdd' }))).toBe(false);
  });

  it("ROWOPEN-04: a click on the row's action does not open the row", () => {
    const onRowOpen = vi.fn<Open>();
    render(
      <ReportList
        report={MOCK_REPORT}
        onRowOpen={onRowOpen}
        rowAction={({ name }) => <button type="button">{`act ${name}`}</button>}
      />,
    );
    const row = screen
      .getAllByRole('row')
      .find((r) => within(r).queryByRole('link', { name: 'tdd' }) !== null);
    if (row === undefined) throw new Error('no tdd row');
    fireEvent.click(within(row).getByRole('button', { name: 'act tdd' }));
    expect(onRowOpen).not.toHaveBeenCalled();
  });
});
