// @vitest-environment jsdom
import type {
  EvaluationResult,
  GradedSession,
  InstructionResult,
  SkillResult,
} from '@skill-scope/grader';
import { buildReport } from '@skill-scope/report';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { improvePrompt } from '../src/improve-prompt.ts';
import type { DayNode, MachineNode } from '../src/report-tree.ts';
import { findObject } from '../src/report-view.ts';
import type { ObjectKind } from '../src/report-view.ts';
import { ObjectDetail } from './object-detail.tsx';

// The real improvePrompt, counted, so a test can tell how often the card builds its prompt.
vi.mock('../src/improve-prompt.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/improve-prompt.ts')>();
  return { ...actual, improvePrompt: vi.fn(actual.improvePrompt) };
});

const TZ = process.env.TZ;
const CLAUDE_MD = '/home/user/example/CLAUDE.md';
const COPIED = 'Copied.';
const NO_TEXT =
  'Some problems below have only their labels, because their text was not uploaded. Run `skill-scope report` on that machine and read those problems there before changing the files.';
const ANY_PROMPT_BUTTON = /^Copy prompt to fix /;

let writeText: Mock<(text: string) => Promise<void>>;

beforeEach(() => {
  process.env.TZ = 'UTC';
  writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, 'clipboard');
  if (TZ === undefined) delete process.env.TZ;
  else process.env.TZ = TZ;
});

// --- Made-up data (never Session content) ---

function skill(name: string, over: Partial<Omit<SkillResult, 'target'>> = {}): SkillResult {
  return {
    target: { kind: 'skill', name },
    reason: 'made-up reason',
    invocation: 'used_as_needed',
    execution: 'followed',
    evidence: [[1]],
    ...over,
  };
}

function badSkill(name: string, over: Partial<Omit<SkillResult, 'target'>> = {}): SkillResult {
  return skill(name, {
    execution: 'not_followed',
    quote: `Made-up quote of ${name}.`,
    reason: `Made-up reason for ${name}.`,
    cause: `Made-up cause for ${name}.`,
    ...over,
  });
}

const VIOLATED: InstructionResult = {
  quote: 'Made-up instruction.',
  reason: 'Made-up reason for the instruction.',
  adherence: 'violated',
  evidence: [[1]],
};

const RESULTS: EvaluationResult[] = [
  badSkill('tdd'),
  skill('good-only'),
  skill('failed-only', {
    invocation: 'cannot_judge',
    execution: undefined,
    cannotJudgeCause: 'grader_failed',
    failure: 'made-up failure',
  }),
  badSkill('quiet', { quote: undefined, reason: '', cause: undefined }),
  {
    target: { kind: 'subagent', name: 'reviewer' },
    reason: 'Made-up reason for reviewer.',
    invocation: 'used_as_needed',
    execution: 'done_poorly',
    evidence: [[2]],
    quote: 'Made-up quote of reviewer.',
  },
  {
    target: { kind: 'rule_file', path: CLAUDE_MD, contentHash: 'made-up-hash' },
    reason: 'made-up reason',
    instructions: [VIOLATED],
  },
];

const OUTPUT: GradedSession = {
  status: 'graded',
  sessionId: 'sess-0001',
  grader: { model: 'sonnet', promptVersion: 'test00000001' },
  usage: [],
  estimatedCostUsd: 0.1,
  results: RESULTS,
};

const REPORT = buildReport([OUTPUT]);
const DAY: DayNode = { day: '2026-12-10', report: REPORT, sessionIds: ['sess-0001'] };

function machine(runtime: MachineNode['runtime']): MachineNode {
  return { runtime, sessionIds: ['sess-0001'], days: [DAY] };
}

const WORK = machine({
  id: 'rt-w',
  name: 'work-laptop',
  createdAt: '2026-12-05T09:00:00.000Z',
  revoked: false,
});
const PLACE = { machine: WORK, day: DAY, clash: false };

function show(kind: ObjectKind, name: string, place?: Parameters<typeof ObjectDetail>[0]['place']) {
  return render(
    <ObjectDetail kind={kind} name={name} summary={findObject(REPORT, kind, name)} place={place} />,
  );
}

function norm(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function named(expected: string): (name: string) => boolean {
  return (name) => norm(name) === norm(expected);
}

function one(name: string): HTMLElement {
  const found = screen.queryAllByRole('button', { name: named(name) });
  expect(found, name).toHaveLength(1);
  const [button] = found;
  if (button === undefined) throw new Error(`no button ${name}`);
  return button;
}

function isBefore(a: Node, b: Node): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

async function copy(button: HTMLElement): Promise<string> {
  fireEvent.click(button);
  await waitFor(() => {
    expect(writeText).toHaveBeenCalledTimes(1);
  });
  return writeText.mock.calls[0]?.[0] ?? '';
}

describe('ObjectDetail Copy prompt', () => {
  it("DET-P-01: a Skill with problems on a machine's day has the button after the h1, copying its prompt", async () => {
    const { container } = show('skill', 'tdd', PLACE);
    const button = one('Copy prompt to fix this Skill tdd from work-laptop on 2026-12-10');
    const h1 = screen.getByRole('heading', { level: 1 });
    const panel = container.querySelector('aside');
    if (panel === null) throw new Error('no properties panel');
    expect(isBefore(h1, button)).toBe(true);
    expect(isBefore(button, panel)).toBe(true);

    expect(norm(button.textContent ?? '')).toBe('Copy prompt to fix this Skill');
    // Label in Name (WCAG 2.5.3): the accessible name starts with the visible text.
    expect(button.getAttribute('aria-label')?.startsWith('Copy prompt to fix this Skill ')).toBe(
      true,
    );
    expect(
      screen.getByText(
        'Paste this prompt into the coding agent on work-laptop and it will update this Skill for you.',
      ),
    ).toBeDefined();
    const expected = improvePrompt(WORK.runtime, [DAY.report], { kind: 'skill', key: 'tdd' });
    expect(container.querySelector('pre')?.textContent).toBe(
      expected.split('\n').slice(0, 4).join('\n'),
    );

    const prompt = await copy(button);
    expect(prompt).toBe(expected);
    await waitFor(() => {
      expect(button.parentElement?.querySelector('[aria-live="polite"]')?.textContent).toBe(COPIED);
    });
  });

  it('DET-P-02: Subagent and Rule File names; a name clash adds the created time; no Runtime reads Revoked Runtime', () => {
    const subagent = show('subagent', 'reviewer', PLACE);
    one('Copy prompt to fix this Subagent reviewer from work-laptop on 2026-12-10');
    subagent.unmount();

    const rule = show('rule_file', CLAUDE_MD, PLACE);
    one(`Copy prompt to fix this Rule File ${CLAUDE_MD} from work-laptop on 2026-12-10`);
    rule.unmount();

    const created = new Date('2026-12-05T09:00:00.000Z').toLocaleString('en', {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
    const clash = show('skill', 'tdd', { ...PLACE, clash: true });
    one(`Copy prompt to fix this Skill tdd from work-laptop (created ${created}) on 2026-12-10`);
    clash.unmount();

    show('skill', 'tdd', { machine: machine(null), day: DAY, clash: false });
    one('Copy prompt to fix this Skill tdd from Revoked Runtime on 2026-12-10');
  });

  it("DET-P-03: no button on All Runtimes (unlike on a machine's day)", () => {
    const onDay = show('skill', 'tdd', PLACE);
    one('Copy prompt to fix this Skill tdd from work-laptop on 2026-12-10');
    onDay.unmount();

    show('skill', 'tdd', 'all');
    expect(screen.getByRole('heading', { level: 1 })).toBeDefined();
    expect(screen.queryAllByRole('button', { name: ANY_PROMPT_BUTTON })).toHaveLength(0);
  });

  it("DET-P-04: no button without a place (unlike on a machine's day)", () => {
    const onDay = show('skill', 'tdd', PLACE);
    one('Copy prompt to fix this Skill tdd from work-laptop on 2026-12-10');
    onDay.unmount();

    show('skill', 'tdd');
    expect(screen.getByRole('heading', { level: 1 })).toBeDefined();
    expect(screen.queryAllByRole('button', { name: ANY_PROMPT_BUTTON })).toHaveLength(0);
  });

  it('DET-P-05: no button for an object without problems (unlike tdd)', () => {
    const bad = show('skill', 'tdd', PLACE);
    one('Copy prompt to fix this Skill tdd from work-laptop on 2026-12-10');
    bad.unmount();

    for (const name of ['good-only', 'failed-only']) {
      const { unmount } = show('skill', name, PLACE);
      expect(screen.getByRole('heading', { level: 1 })).toBeDefined();
      expect(screen.queryAllByRole('button', { name: ANY_PROMPT_BUTTON }), name).toHaveLength(0);
      unmount();
    }
  });

  it('DET-P-06: no button for an object not in the Report (unlike tdd)', () => {
    const bad = show('skill', 'tdd', PLACE);
    one('Copy prompt to fix this Skill tdd from work-laptop on 2026-12-10');
    bad.unmount();

    show('skill', 'no-such-skill', PLACE);
    expect(screen.queryAllByRole('button', { name: ANY_PROMPT_BUTTON })).toHaveLength(0);
  });

  it("DET-P-07: without uploaded text the card's button and the note's Copy prompt have distinct names", async () => {
    show('skill', 'quiet', PLACE);
    const texts = screen.getAllByRole('button').map((button) => norm(button.textContent ?? ''));
    expect(texts).toContain('Copy prompt');
    expect(texts).toContain('Copy prompt to fix this Skill');
    expect(screen.getAllByRole('button', { name: 'Copy prompt' })).toHaveLength(1);
    const button = one('Copy prompt to fix this Skill quiet from work-laptop on 2026-12-10');
    const prompt = await copy(button);
    expect(prompt).toContain(NO_TEXT);
  });

  it('DET-P-08: the preview holds no Grader text and no Runtime name, which the copied prompt has', async () => {
    const G = 'GRADER-SENTINEL';
    const R = 'RUNTIME-SENTINEL';
    const report = buildReport([
      {
        ...OUTPUT,
        results: [
          badSkill('tdd', {
            quote: `${G} quote`,
            reason: `${G} reason`,
            cause: `${G} cause`,
            suggestion: { change: `${G} change`, reason: `${G} why` },
          }),
        ],
      },
    ]);
    const day: DayNode = { ...DAY, report };
    const runtime = { id: 'rt-s', name: R, createdAt: '2026-12-05T09:00:00.000Z', revoked: false };
    const { container } = render(
      <ObjectDetail
        kind="skill"
        name="tdd"
        summary={findObject(report, 'skill', 'tdd')}
        place={{ machine: { runtime, sessionIds: ['sess-0001'], days: [day] }, day, clash: false }}
      />,
    );
    const preview = container.querySelector('pre')?.textContent ?? '';
    expect(preview).toContain('Please improve my Skills');
    expect(preview).not.toContain(G);
    expect(preview).not.toContain(R);
    const prompt = await copy(one(`Copy prompt to fix this Skill tdd from ${R} on 2026-12-10`));
    expect(prompt).toContain(`${G} reason`);
    expect(prompt).toContain(R);
  });

  it('DET-P-09: the prompt is built once, not again on a re-render with equal props or a click', async () => {
    const { rerender } = render(
      <ObjectDetail
        kind="skill"
        name="tdd"
        summary={findObject(REPORT, 'skill', 'tdd')}
        place={PLACE}
      />,
    );
    vi.mocked(improvePrompt).mockClear();
    // A new place object and a new summary with the same machine, day and object.
    rerender(
      <ObjectDetail
        kind="skill"
        name="tdd"
        summary={findObject(REPORT, 'skill', 'tdd')}
        place={{ ...PLACE }}
      />,
    );
    await copy(one('Copy prompt to fix this Skill tdd from work-laptop on 2026-12-10'));
    expect(vi.mocked(improvePrompt)).not.toHaveBeenCalled();
  });
});
