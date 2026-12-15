// @vitest-environment jsdom
import type { EvaluationResult, GradedSession, SkillResult } from '@skill-scope/grader';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Upload } from '../src/api.ts';
import { ResultsPage } from './results-page.tsx';

const navigation = vi.hoisted(() => ({ router: { replace: (() => {}) as (url: string) => void } }));

vi.mock('next/navigation', () => ({
  useRouter: () => navigation.router,
  usePathname: () => '/results',
}));

const TZ = process.env.TZ;
const CLAUDE_MD = '/home/user/example/CLAUDE.md';
const HTML_REASON = '<img src=x onerror=alert(1)> made-up reason';

beforeEach(() => {
  process.env.TZ = 'UTC';
  navigation.router = { replace: vi.fn<(url: string) => void>() };
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(() => Promise.resolve(answer(200, { uploads: UPLOADS }))),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  if (TZ === undefined) delete process.env.TZ;
  else process.env.TZ = TZ;
});

// --- Made-up uploads (never Session content) ---

interface Rt {
  id: string;
  name: string;
  createdAt: string;
  revoked: boolean;
}

const W: Rt = {
  id: 'rt-w',
  name: 'work-laptop',
  createdAt: '2026-12-05T09:00:00.000Z',
  revoked: false,
};
const O: Rt = {
  id: 'rt-o',
  name: 'old-laptop',
  createdAt: '2026-11-20T09:00:00.000Z',
  revoked: true,
};

function badSkill(name: string, reason: string): SkillResult {
  return {
    target: { kind: 'skill', name },
    invocation: 'used_as_needed',
    execution: 'not_followed',
    quote: `Made-up quote of ${name}.`,
    reason,
    cause: `Made-up cause for ${name}.`,
    suggestion: { change: `Made-up change for ${name}.`, reason: `Made-up why for ${name}.` },
    evidence: [[1]],
  };
}

function ruleFile(path: string): EvaluationResult {
  return {
    target: { kind: 'rule_file', path, contentHash: 'made-up-hash' },
    reason: 'made-up reason',
    instructions: [
      { quote: 'Made-up instruction.', reason: 'made-up', adherence: 'followed', evidence: [[1]] },
    ],
  };
}

function graded(sessionId: string, results: EvaluationResult[]): GradedSession {
  return {
    status: 'graded',
    sessionId,
    grader: { model: 'sonnet', promptVersion: 'test00000001' },
    usage: [],
    estimatedCostUsd: 0.1,
    results,
  };
}

function upload(runtime: Rt, uploadedAt: string, output: GradedSession): Upload {
  return {
    sessionId: output.sessionId,
    runtimeId: runtime.id,
    runtimeName: runtime.name,
    runtimeRevoked: runtime.revoked,
    runtimeCreatedAt: runtime.createdAt,
    uploadedAt,
    output,
  };
}

// Newest first, as GET /api/uploads answers.
const UPLOADS: Upload[] = [
  upload(
    W,
    '2026-12-10T14:00:00.000Z',
    graded('sess-0001', [badSkill('grill', HTML_REASON), ruleFile(CLAUDE_MD)]),
  ),
  upload(W, '2026-12-09T10:00:00.000Z', graded('sess-0002', [badSkill('grill', 'Day nine.')])),
  upload(O, '2026-12-03T11:15:00.000Z', graded('sess-0003', [badSkill('grill', 'Old one.')])),
];

function answer(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as Response;
}

function seen(node: Node): string {
  return (node.textContent ?? '').replace(/\s+/g, ' ').trim();
}

async function renderPage(): Promise<HTMLElement> {
  const { container } = render(<ResultsPage />);
  await waitFor(() => {
    expect(container.querySelectorAll('section').length).toBe(2);
  });
  return container;
}

/** The day details whose h3 reads this day. */
function dayOf(container: HTMLElement, day: string): HTMLDetailsElement {
  const h3 = Array.from(container.querySelectorAll('h3')).find((h) => seen(h) === day);
  const details = h3?.closest('details');
  if (details === null || details === undefined) throw new Error(`no day ${day}`);
  return details;
}

function linkIn(container: HTMLElement, day: string, name: string): HTMLElement {
  return within(dayOf(container, day)).getByRole('link', { name });
}

function drawer(): HTMLElement {
  return screen.getByRole('dialog');
}

/** The text of the panel's dd after the dt whose text is exactly this term. */
function property(term: string): string {
  const dt = Array.from(within(drawer()).getByRole('complementary').querySelectorAll('dt')).find(
    (d) => seen(d) === term,
  );
  const dd = dt?.nextElementSibling;
  return dd === null || dd === undefined ? '' : seen(dd);
}

async function nextTask(): Promise<void> {
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

describe('ResultsPage details drawer', () => {
  it("DRAW-01: a plain click on a name opens that object's details for its machine and day", async () => {
    const container = await renderPage();
    fireEvent.click(linkIn(container, '2026-12-10', 'grill'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { level: 2, name: 'grill' })).toBeDefined();
    expect(seen(dialog)).toContain('Skill');
    expect(property('Runtime')).toBe('work-laptop');
    expect(property('Day')).toBe('2026-12-10');
    expect(within(dialog).getByText('Made-up quote of grill.')).toBeDefined();
    // HTML is text, and only this day's problems are shown (filtered out: day nine's reason).
    expect(seen(dialog)).toContain(HTML_REASON);
    expect(dialog.querySelector('img')).toBeNull();
    expect(seen(dialog)).not.toContain('Day nine.');
    expect(within(dialog).queryByRole('navigation')).toBeNull();
    expect(
      within(dialog).getByRole('button', {
        name: 'Copy prompt to fix this Skill grill from work-laptop on 2026-12-10',
      }),
    ).toBeDefined();
  });

  it("DRAW-02: the same name under the revoked machine opens that machine's day", async () => {
    const container = await renderPage();
    fireEvent.click(linkIn(container, '2026-12-03', 'grill'));
    await screen.findByRole('dialog');
    expect(property('Runtime')).toContain('old-laptop');
    expect(property('Runtime')).toContain('revoked');
    expect(property('Day')).toBe('2026-12-03');
    expect(seen(drawer())).toContain('Old one.');
    expect(seen(drawer())).not.toContain('Day nine.');
  });

  it('DRAW-03: a Rule File row opens with its path as the heading', async () => {
    const container = await renderPage();
    fireEvent.click(linkIn(container, '2026-12-10', CLAUDE_MD));
    await screen.findByRole('dialog');
    expect(within(drawer()).getByRole('heading', { level: 2, name: CLAUDE_MD })).toBeDefined();
    expect(property('Kind')).toBe('Rule File');
  });

  it('DRAW-07: opening focuses the drawer itself, so no label badge tooltip opens (#145)', async () => {
    const container = await renderPage();
    fireEvent.click(linkIn(container, '2026-12-10', CLAUDE_MD));
    await screen.findByRole('dialog');
    expect(within(drawer()).getAllByRole('button', { name: /^followed/ }).length).toBeGreaterThan(
      0,
    );
    expect(document.activeElement).toBe(drawer());
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it.each(['Escape', 'the close button', 'a click outside'] as const)(
    'DRAW-04: %s closes the drawer and focus goes back to the name',
    async (way) => {
      const container = await renderPage();
      const link = linkIn(container, '2026-12-10', 'grill');
      fireEvent.click(link);
      await screen.findByRole('dialog');
      if (way === 'Escape') fireEvent.keyDown(drawer(), { key: 'Escape' });
      else if (way === 'the close button') {
        fireEvent.click(within(drawer()).getByRole('button', { name: 'Close' }));
      } else {
        await nextTask();
        fireEvent.pointerDown(document.body);
        fireEvent.click(document.body);
      }
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
      expect(document.activeElement).toBe(link);
    },
  );

  it('DRAW-05: the tree keeps its nodes and open and closed levels while the drawer opens and closes', async () => {
    const container = await renderPage();
    const sections = Array.from(container.querySelectorAll('section'));
    const details = Array.from(container.querySelectorAll('details'));
    const nine = dayOf(container, '2026-12-09');
    nine.open = false;
    fireEvent.click(linkIn(container, '2026-12-10', 'grill'));
    await screen.findByRole('dialog');
    fireEvent.keyDown(drawer(), { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(Array.from(container.querySelectorAll('section'))).toEqual(sections);
    expect(Array.from(container.querySelectorAll('details'))).toEqual(details);
    expect(nine.open).toBe(false);
    expect(dayOf(container, '2026-12-10').open).toBe(true);
  });

  it('DRAW-06: a modified click and the row Delete button open no drawer', async () => {
    const container = await renderPage();
    const link = linkIn(container, '2026-12-10', 'grill');
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { button: 1 }]) {
      fireEvent.click(link, init);
      expect(screen.queryByRole('dialog')).toBeNull();
    }
    fireEvent.click(
      within(dayOf(container, '2026-12-10')).getByRole('button', {
        name: 'Delete results of Skill grill on 2026-12-10',
      }),
    );
    expect(await screen.findByRole('alertdialog')).toBeDefined();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
