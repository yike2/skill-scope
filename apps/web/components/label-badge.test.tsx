// @vitest-environment jsdom
import { LABEL_DESCRIPTIONS } from '@skill-scope/report';
import type { ObjectSummary, Report, RuleFileSummary } from '@skill-scope/report';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LabelBadge } from './label-badge.tsx';
import { ObjectDetail } from './object-detail.tsx';
import { ReportList } from './report-list.tsx';

// All data is made up (#145).

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  Object.defineProperty(window, 'ResizeObserver', {
    configurable: true,
    writable: true,
    value: ResizeObserverStub,
  });
});

afterEach(cleanup);

const SKILL: ObjectSummary = {
  name: 'alpha',
  sessions: 2,
  invocation: { used_as_needed: 2 },
  execution: { followed: 1, not_followed: 1 },
  graderFailed: 0,
  problems: [
    {
      quote: 'Run the checks.',
      occurrences: [
        {
          sessionId: 's-1',
          labels: ['used_as_needed', 'not_followed'],
          reason: 'Skipped the checks.',
          evidence: [[1]],
        },
      ],
    },
  ],
};

const RULE_FILE: RuleFileSummary = {
  path: '/repo/CLAUDE.md',
  sessions: 1,
  adherence: { followed: 3, violated: 1 },
  graderFailed: 0,
  problems: [
    {
      quote: 'Never push.',
      occurrences: [{ sessionId: 's-1', labels: ['violated'], reason: 'Pushed.', evidence: [[2]] }],
    },
  ],
};

const REPORT: Report = {
  conditions: {
    graderModels: ['sonnet'],
    promptVersions: ['v1'],
    gradedSessionIds: ['s-1'],
    gradedSessionCostsUsd: [0.1],
    skippedSessions: [],
  },
  skills: [SKILL],
  subagents: [],
  ruleFiles: [RULE_FILE],
};

/** The text of the element(s) the button's aria-describedby points to. */
function description(button: HTMLElement): string {
  const ids = (button.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  return ids.map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
}

function badge(name: string, root: HTMLElement = document.body): HTMLElement {
  return within(root).getByRole('button', { name });
}

describe('LabelBadge', () => {
  it('LB-01 with a field, is a button named by its text and count and described by the label description', () => {
    render(<LabelBadge field="invocation" label="missed" n={2} />);

    const button = badge('missed 2');
    expect(button.getAttribute('type')).toBe('button');
    expect(description(button)).toBe(LABEL_DESCRIPTIONS.invocation.missed);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('LB-02 shows the description in a tooltip on hover', async () => {
    render(<LabelBadge field="adherence" label="not_applicable" />);

    fireEvent.pointerMove(badge('not applicable'), { pointerType: 'mouse' });

    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip.textContent).toBe(LABEL_DESCRIPTIONS.adherence.not_applicable);
  });

  it('LB-03 shows the tooltip on keyboard focus and hides it on blur, keeping one description', async () => {
    render(<LabelBadge field="execution" label="done_poorly" />);
    const button = badge('done poorly');

    act(() => {
      button.focus();
    });

    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip.textContent).toBe(LABEL_DESCRIPTIONS.execution.done_poorly);
    expect(description(button)).toBe(LABEL_DESCRIPTIONS.execution.done_poorly);
    act(() => {
      button.blur();
    });
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(description(button)).toBe(LABEL_DESCRIPTIONS.execution.done_poorly);
  });

  it('LB-04 opens the tooltip on a touch tap', async () => {
    render(<LabelBadge field="invocation" label="unwarranted" />);
    const button = badge('unwarranted');

    fireEvent.pointerDown(button, { pointerType: 'touch' });
    fireEvent.pointerUp(button, { pointerType: 'touch' });
    fireEvent.click(button);

    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip.textContent).toBe(LABEL_DESCRIPTIONS.invocation.unwarranted);
  });

  it('LB-05 without a field, or with a label of another field, is a plain badge with no tooltip', () => {
    const { container } = render(
      <>
        <LabelBadge label="followed" />
        <LabelBadge field="adherence" label="missed" />
      </>,
    );

    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(container.querySelector('[aria-describedby]')).toBeNull();
    expect(container.textContent).toContain('followed');
    expect(container.textContent).toContain('missed');
  });
});

describe('label badges in the list and detail pages', () => {
  it('LB-06 /results rows describe each count badge by its field', () => {
    render(<ReportList report={REPORT} />);

    expect(description(badge('used as needed 2'))).toBe(
      LABEL_DESCRIPTIONS.invocation.used_as_needed,
    );
    expect(description(badge('followed 1'))).toBe(LABEL_DESCRIPTIONS.execution.followed);
    expect(description(badge('not followed 1'))).toBe(LABEL_DESCRIPTIONS.execution.not_followed);
    expect(description(badge('followed 3'))).toBe(LABEL_DESCRIPTIONS.adherence.followed);
    expect(description(badge('violated 1'))).toBe(LABEL_DESCRIPTIONS.adherence.violated);
  });

  it('LB-07 a Skill detail describes the Properties counts and the occurrence labels', () => {
    render(<ObjectDetail kind="skill" name="alpha" summary={SKILL} />);

    expect(description(badge('followed 1'))).toBe(LABEL_DESCRIPTIONS.execution.followed);
    expect(description(badge('used as needed'))).toBe(LABEL_DESCRIPTIONS.invocation.used_as_needed);
    expect(description(badge('not followed'))).toBe(LABEL_DESCRIPTIONS.execution.not_followed);
  });

  it('LB-08 a Rule File detail describes its occurrence labels as adherence', () => {
    render(<ObjectDetail kind="rule_file" name="/repo/CLAUDE.md" summary={RULE_FILE} />);

    expect(description(badge('followed 3'))).toBe(LABEL_DESCRIPTIONS.adherence.followed);
    expect(description(badge('violated'))).toBe(LABEL_DESCRIPTIONS.adherence.violated);
  });
});
