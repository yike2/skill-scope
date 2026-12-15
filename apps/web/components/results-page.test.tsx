// @vitest-environment jsdom
import type {
  EvaluationResult,
  GradedSession,
  GradeOutput,
  SkippedSession,
} from '@skill-scope/grader';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import type { Upload } from '../src/api.ts';
import { ResultsPage } from './results-page.tsx';

const navigation = vi.hoisted(() => ({ router: { replace: (() => {}) as (url: string) => void } }));

vi.mock('next/navigation', () => ({
  useRouter: () => navigation.router,
  usePathname: () => '/results',
}));

const TZ = process.env.TZ;
const HTML_NAME = '<img src=x onerror=alert(1)>';
const EMPTY_NOTE = 'No Evaluation Results yet. They appear after the first grading run.';
const LOAD_ERROR = 'Could not load the Evaluation Results. Try again.';
const CLAUDE_MD = '/home/user/example/CLAUDE.md';

let replace: Mock<(url: string) => void>;
let fetchMock: Mock<typeof fetch>;

beforeEach(() => {
  process.env.TZ = 'UTC';
  replace = vi.fn<(url: string) => void>();
  navigation.router = { replace };
  fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetchMock);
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
const T1: Rt = { id: 'rt-t1', name: 'twin', createdAt: '2026-11-01T09:00:00.000Z', revoked: false };
const T2: Rt = { id: 'rt-t2', name: 'twin', createdAt: '2026-11-02T09:00:00.000Z', revoked: false };

function skill(name: string): EvaluationResult {
  return {
    target: { kind: 'skill', name },
    reason: `made-up reason for ${name}`,
    invocation: 'used_as_needed',
    execution: 'followed',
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

function graded(sessionId: string, cost: number, results: EvaluationResult[]): GradedSession {
  return {
    status: 'graded',
    sessionId,
    grader: { model: 'sonnet', promptVersion: 'test00000001' },
    usage: [],
    estimatedCostUsd: cost,
    results,
  };
}

function skipped(sessionId: string): SkippedSession {
  return {
    status: 'skipped',
    sessionId,
    reason: 'session_too_long',
    chars: 500_001,
    limit: 400_000,
  };
}

function upload(runtime: Rt | null, uploadedAt: string, output: GradeOutput): Upload {
  return {
    sessionId: output.sessionId,
    runtimeId: runtime?.id ?? null,
    runtimeName: runtime?.name ?? null,
    runtimeRevoked: runtime?.revoked ?? false,
    runtimeCreatedAt: runtime?.createdAt ?? null,
    uploadedAt,
    output,
  };
}

// The answer of GET /api/uploads: newest first, ties by Session id descending.
const UPLOADS: Upload[] = [
  upload(W, '2026-12-10T14:20:00.000Z', skipped('s3')),
  upload(
    W,
    '2026-12-10T14:20:00.000Z',
    graded('s2', 0.47, [skill('example-plugin:grilling'), skill('tdd')]),
  ),
  upload(W, '2026-12-09T10:00:00.000Z', skipped('s6')),
  upload(W, '2026-12-08T10:00:00.000Z', graded('s4', 0.31, [skill('archify')])),
  upload(O, '2026-12-03T11:15:00.000Z', graded('s1', 0.31, [skill('example-plugin:grilling')])),
  upload(null, '2026-12-01T08:00:00.000Z', graded('s5', 0.05, [ruleFile(CLAUDE_MD)])),
  upload(T1, '2026-11-25T10:00:00.000Z', graded('t1', 0.1, [skill('twin-skill')])),
  upload(T2, '2026-11-24T10:00:00.000Z', graded('t2', 0.2, [skill('twin-skill')])),
];

function answer(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as Response;
}

function urlOf(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.pathname : input.url;
}

async function renderWith(uploads: Upload[]): Promise<ReturnType<typeof render>> {
  fetchMock.mockImplementation(() => Promise.resolve(answer(200, { uploads })));
  const view = render(<ResultsPage />);
  await waitFor(() => {
    expect(fetchMock).toHaveBeenCalled();
  });
  await act(async () => {});
  return view;
}

function seen(node: Node): string {
  return (node.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function machines(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('section'));
}

/** The machine's own details: the first details inside its section. */
function machineDetails(section: HTMLElement): HTMLDetailsElement {
  const details = section.querySelector('details');
  expect(details, 'the machine details').not.toBeNull();
  if (details === null) throw new Error('no machine details');
  return details;
}

function summaryOf(details: HTMLDetailsElement): HTMLElement {
  const summary = details.querySelector(':scope > summary');
  expect(summary, 'a summary').not.toBeNull();
  if (!(summary instanceof HTMLElement)) throw new Error('no summary');
  return summary;
}

function headingOf(details: HTMLDetailsElement, tag: 'h2' | 'h3'): HTMLElement {
  const heading = summaryOf(details).querySelector(tag);
  expect(heading, `${tag} in the summary`).not.toBeNull();
  if (!(heading instanceof HTMLElement)) throw new Error(`no ${tag}`);
  return heading;
}

function dayDetails(section: HTMLElement): HTMLDetailsElement[] {
  return Array.from(machineDetails(section).querySelectorAll<HTMLDetailsElement>('details'));
}

function machineNamed(container: HTMLElement, index: number): HTMLElement {
  const section = machines(container)[index];
  expect(section, `machine ${index}`).toBeDefined();
  if (section === undefined) throw new Error(`no machine ${index}`);
  return section;
}

function badges(el: Element): string[] {
  return Array.from(el.querySelectorAll('[data-slot="badge"]')).map(seen);
}

describe('ResultsPage', () => {
  it('RES-01: one GET /api/uploads; one open section per machine in tree order, revoked marked', async () => {
    const { container } = await renderWith(UPLOADS);
    expect(fetchMock.mock.calls.map(([input]) => urlOf(input))).toEqual(['/api/uploads']);
    const sections = machines(container);
    const names = ['work-laptop', 'old-laptop', 'Revoked Runtime', 'twin', 'twin'];
    expect(sections).toHaveLength(names.length);
    sections.forEach((section, i) => {
      // The h2 starts with the name; a badge or "(created …)" may follow it.
      expect(
        seen(headingOf(machineDetails(section), 'h2')).startsWith(names[i] ?? '?'),
        names[i],
      ).toBe(true);
    });
    for (const section of sections) expect(machineDetails(section).open).toBe(true);
    expect(badges(summaryOf(machineDetails(machineNamed(container, 0))))).toEqual([]);
    expect(badges(summaryOf(machineDetails(machineNamed(container, 1))))).toEqual(['revoked']);
  });

  it('RES-02: (created …) follows the name only when two Runtimes share it', async () => {
    const { container } = await renderWith(UPLOADS);
    const [work, old, , twin1, twin2] = machines(container);
    for (const section of [work, old]) {
      if (section === undefined) throw new Error('missing machine');
      expect(seen(summaryOf(machineDetails(section)))).not.toContain('(created');
      expect(summaryOf(machineDetails(section)).querySelector('time')).toBeNull();
    }
    for (const [section, rt] of [
      [twin1, T1],
      [twin2, T2],
    ] as const) {
      if (section === undefined) throw new Error('missing twin');
      const summary = summaryOf(machineDetails(section));
      expect(seen(summary)).toContain('(created');
      expect(summary.querySelector('time')?.getAttribute('datetime')).toBe(rt.createdAt);
    }
  });

  it('RES-03: days as h3, newest first, each open with its own table', async () => {
    const { container } = await renderWith(UPLOADS);
    const days = dayDetails(machineNamed(container, 0));
    expect(days.map((d) => seen(headingOf(d, 'h3')))).toEqual([
      '2026-12-10',
      '2026-12-09',
      '2026-12-08',
    ]);
    for (const day of days) expect(day.open).toBe(true);
    const links = (day: HTMLDetailsElement | undefined) =>
      Array.from(day?.querySelectorAll('a') ?? []).map(seen);
    expect(links(days[0])).toEqual(['example-plugin:grilling', 'tdd']);
    expect(links(days[2])).toEqual(['archify']);
    expect(days[0]?.querySelector('table')).not.toBeNull();
  });

  it('RES-05: with no outputs, no tree and the empty sentence', async () => {
    const empty = await renderWith([]);
    expect(seen(empty.container)).not.toContain('Estimated cost');
    expect(seen(empty.container)).not.toContain('Costs are');
    expect(empty.container.querySelectorAll('section')).toHaveLength(0);
    expect(empty.container.querySelectorAll('details')).toHaveLength(0);
    expect(screen.getByText(EMPTY_NOTE)).toBeDefined();
  });

  it('RES-06: row links carry the machine and the day', async () => {
    const { container } = await renderWith(UPLOADS);
    const [work, old, none] = machines(container);
    const hrefOf = (section: HTMLElement | undefined, name: string) =>
      Array.from(section?.querySelectorAll('a') ?? [])
        .filter((a) => seen(a) === name)
        .map((a) => a.getAttribute('href'));
    expect(hrefOf(work, 'example-plugin:grilling')).toEqual([
      '/skills/example-plugin%3Agrilling?runtime=rt-w&day=2026-12-10',
    ]);
    expect(hrefOf(old, 'example-plugin:grilling')).toEqual([
      '/skills/example-plugin%3Agrilling?runtime=rt-o&day=2026-12-03',
    ]);
    expect(hrefOf(none, CLAUDE_MD)).toEqual([
      '/rule-files?path=%2Fhome%2Fuser%2Fexample%2FCLAUDE.md&runtime=none&day=2026-12-01',
    ]);
  });

  it('RES-07: a machine name holding HTML shows as text', async () => {
    const odd: Rt = { ...W, name: HTML_NAME };
    const { container } = await renderWith([
      upload(odd, '2026-12-10T14:20:00.000Z', graded('h1', 0.1, [skill('made-up-skill')])),
    ]);
    const [section] = machines(container);
    if (section === undefined) throw new Error('no machine');
    expect(seen(headingOf(machineDetails(section), 'h2'))).toBe(HTML_NAME);
    expect(container.querySelector('img')).toBeNull();
  });

  it('RES-08: collapsing a level hides only that level', async () => {
    const { container } = await renderWith(UPLOADS);
    const [work, old] = machines(container);
    if (work === undefined || old === undefined) throw new Error('machines');
    fireEvent.click(summaryOf(machineDetails(work)));
    expect(machineDetails(work).open).toBe(false);
    expect(machineDetails(old).open).toBe(true);
    for (const day of dayDetails(old)) expect(day.open).toBe(true);

    fireEvent.click(summaryOf(machineDetails(work)));
    const days = dayDetails(work);
    const [first, second] = days;
    if (first === undefined || second === undefined) throw new Error('days');
    fireEvent.click(summaryOf(first));
    expect(first.open).toBe(false);
    expect(second.open).toBe(true);
    expect(machineDetails(work).open).toBe(true);
  });

  it('RES-09: a 401 goes to /login; a 500 or a network error shows the load error and no tree', async () => {
    fetchMock.mockResolvedValue(answer(401, { error: { code: 'unauthorized', message: 'x' } }));
    const first = render(<ResultsPage />);
    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith('/login');
    });
    first.unmount();

    for (const failure of [
      () => Promise.resolve(answer(500, { error: { code: 'internal', message: 'x' } })),
      () => Promise.reject(new TypeError('Failed to fetch')),
    ]) {
      fetchMock.mockImplementation(failure);
      const view = render(<ResultsPage />);
      await waitFor(() => {
        expect(screen.getByText(LOAD_ERROR)).toBeDefined();
      });
      expect(view.container.querySelectorAll('section')).toHaveLength(0);
      view.unmount();
    }
  });

  it('RES-10: the page shows no cost although the outputs carry costs', async () => {
    // Filtered out: the outputs carry estimatedCostUsd ($0.47 on work-laptop's 2026-12-10, $0.05
    // on the machine without a Runtime), and none of it shows.
    const { container, unmount } = await renderWith(UPLOADS);
    expect(machines(container)).toHaveLength(5);
    expect(seen(container)).not.toContain('Estimated cost');
    expect(seen(container)).not.toContain('Costs are');
    expect(seen(container)).not.toContain('$');
    unmount();

    const empty = await renderWith([]);
    expect(seen(empty.container)).not.toContain('Estimated cost');
    expect(seen(empty.container)).not.toContain('Costs are');
  });

  it("RES-11: each machine's days sit in one indented container with a left guide line; the machine level is not indented", async () => {
    const { container } = await renderWith(UPLOADS);
    const sections = machines(container);
    expect(sections).toHaveLength(5);
    const indent = ['border-l', 'ml-4', 'pl-2'];
    for (const [i, section] of sections.entries()) {
      const details = machineDetails(section);
      const days = dayDetails(section);
      expect(days.length, `machine ${i} days`).toBeGreaterThan(0);
      const parents = new Set(days.map((day) => day.parentElement));
      expect(parents.size, `machine ${i}: one parent for its days`).toBe(1);
      const [box] = parents;
      if (box === undefined || box === null) throw new Error(`machine ${i}: no days container`);
      expect(box.parentElement, `machine ${i}: the container is a child of its details`).toBe(
        details,
      );
      for (const name of indent) expect(box.classList.contains(name), `${i} ${name}`).toBe(true);
      const tables = Array.from(section.querySelectorAll('table'));
      // A day with only skipped Sessions shows the empty sentence instead of a table.
      expect(tables.length, `machine ${i} tables`).toBeGreaterThan(0);
      for (const table of tables) expect(box.contains(table), `machine ${i} table`).toBe(true);
      // Filtered out: the machine level itself is not indented.
      for (const name of indent) {
        expect(section.classList.contains(name), `section ${i} ${name}`).toBe(false);
        expect(details.classList.contains(name), `details ${i} ${name}`).toBe(false);
      }
      expect(headingOf(details, 'h2').closest('.border-l'), `machine ${i} h2`).toBeNull();
    }
  });
});

describe('ResultsPage controls', () => {
  const CONTROLS = { name: 'Results controls' };

  it('NAV-10: with results, one controls group after the last machine; Collapse all and Expand all act on every details', async () => {
    const { container } = await renderWith(UPLOADS);
    const groups = screen.getAllByRole('group', CONTROLS);
    expect(groups).toHaveLength(1);
    const [group] = groups;
    const last = machines(container).at(-1);
    if (group === undefined || last === undefined) throw new Error('no group or machine');
    expect(last.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(last.contains(group)).toBe(false);

    const all = Array.from(container.querySelectorAll<HTMLDetailsElement>('details'));
    expect(all.length).toBeGreaterThan(machines(container).length);
    fireEvent.click(within(group).getByRole('button', { name: 'Collapse all' }));
    expect(all.map((d) => d.open)).toEqual(all.map(() => false));
    fireEvent.click(within(group).getByRole('button', { name: 'Expand all' }));
    expect(all.map((d) => d.open)).toEqual(all.map(() => true));
  });

  it('NAV-11: no controls group while loading, with no results or after a failed first load', async () => {
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
    const loading = render(<ResultsPage />);
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    expect(document.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
    expect(screen.queryByRole('group', CONTROLS)).toBeNull();
    loading.unmount();

    const empty = await renderWith([]);
    expect(screen.getByText(EMPTY_NOTE)).toBeDefined();
    expect(screen.queryByRole('group', CONTROLS)).toBeNull();
    empty.unmount();

    fetchMock.mockImplementation(() =>
      Promise.resolve(answer(500, { error: { code: 'internal', message: 'x' } })),
    );
    const failed = render(<ResultsPage />);
    await waitFor(() => {
      expect(screen.getByText(LOAD_ERROR)).toBeDefined();
    });
    expect(machines(failed.container)).toHaveLength(0);
    expect(screen.queryByRole('group', CONTROLS)).toBeNull();
  });
});
