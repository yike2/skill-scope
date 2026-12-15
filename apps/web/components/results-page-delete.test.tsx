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
const GRILLING = 'example-plugin:grilling';
const CLAUDE_MD = '/home/user/example/CLAUDE.md';

let fetchMock: Mock<typeof fetch>;
let current: Upload[];

beforeEach(() => {
  process.env.TZ = 'UTC';
  navigation.router = { replace: vi.fn<(url: string) => void>() };
  fetchMock = vi.fn<typeof fetch>((input, init) => {
    const url = urlOf(input);
    if (url === '/api/uploads' && (init?.method ?? 'GET') === 'GET') {
      return Promise.resolve(answer(200, { uploads: current }));
    }
    if (url === '/api/outputs' && init?.method === 'DELETE')
      return Promise.resolve(answer(204, null));
    return Promise.resolve(answer(404, { error: { code: 'not_found', message: 'Not found' } }));
  });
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

function skill(name: string): EvaluationResult {
  return {
    target: { kind: 'skill', name },
    reason: 'made-up reason',
    invocation: 'used_as_needed',
    execution: 'followed',
    evidence: [[1]],
  };
}

function subagent(name: string): EvaluationResult {
  return {
    target: { kind: 'subagent', name },
    reason: 'made-up reason',
    invocation: 'used_as_needed',
    execution: 'done_well',
    evidence: [[2]],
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

const U3 = upload(W, '2026-12-10T14:20:00.000Z', skipped('s3'));
const U2 = upload(
  W,
  '2026-12-10T14:20:00.000Z',
  graded('s2', 0.47, [skill(GRILLING), subagent('Explore')]),
);
const U4 = upload(
  W,
  '2026-12-08T10:00:00.000Z',
  graded('s4', 0.31, [skill('archify'), ruleFile(CLAUDE_MD)]),
);
const U5 = upload(null, '2026-12-01T08:00:00.000Z', graded('s5', 0.05, [ruleFile(CLAUDE_MD)]));
const ALL = [U3, U2, U4, U5];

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

function seen(node: Node): string {
  return (node.textContent ?? '').replace(/\s+/g, ' ').trim();
}

async function renderPage(): Promise<HTMLElement> {
  const { container } = render(<ResultsPage />);
  await waitFor(() => {
    expect(container.querySelectorAll('section').length).toBeGreaterThan(0);
  });
  return container;
}

function deletes(): unknown[] {
  return fetchMock.mock.calls
    .filter(([input, init]) => urlOf(input) === '/api/outputs' && init?.method === 'DELETE')
    .map(([, init]) => JSON.parse(String(init?.body)) as unknown);
}

function uploadsGets(): number {
  return fetchMock.mock.calls.filter(
    ([input, init]) => urlOf(input) === '/api/uploads' && (init?.method ?? 'GET') === 'GET',
  ).length;
}

/** Clicks the button, then the dialog's Delete; answers the dialog's title. */
async function confirm(button: HTMLElement): Promise<string> {
  fireEvent.click(button);
  const dialog = screen.getByRole('alertdialog');
  const title = seen(within(dialog).getByRole('heading'));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await act(async () => {});
  return title;
}

/** A button name matcher with the same whitespace normalisation as `seen`. */
function named(expected: string): (name: string) => boolean {
  const want = seen(document.createTextNode(expected));
  return (name) => seen(document.createTextNode(name)) === want;
}

function sorted(body: unknown): unknown {
  const { sessionIds, ...rest } = body as { sessionIds: string[] };
  return { sessionIds: [...sessionIds].sort(), ...rest };
}

describe('ResultsPage deletes', () => {
  it('RES-D-01: one Delete button per machine, day and object row, with their dialog titles', async () => {
    current = ALL;
    const container = await renderPage();
    for (const name of [
      'Delete all results of work-laptop',
      'Delete all results of Revoked Runtime',
      'Delete results of work-laptop on 2026-12-10',
      'Delete results of work-laptop on 2026-12-08',
      'Delete results of Revoked Runtime on 2026-12-01',
      `Delete results of Skill ${GRILLING} on 2026-12-10`,
      'Delete results of Subagent Explore on 2026-12-10',
      'Delete results of Skill archify on 2026-12-08',
      `Delete results of Rule File ${CLAUDE_MD} on 2026-12-08`,
      `Delete results of Rule File ${CLAUDE_MD} on 2026-12-01`,
    ]) {
      expect(screen.getAllByRole('button', { name }), name).toHaveLength(1);
    }
    // 2 machines, 3 days and 5 object rows.
    expect(screen.getAllByRole('button', { name: /^Delete / })).toHaveLength(10);

    const [work, none] = Array.from(container.querySelectorAll('section'));
    if (work === undefined || none === undefined) throw new Error('machines');
    const titleOf = (button: HTMLElement) => {
      fireEvent.click(button);
      const dialog = screen.getByRole('alertdialog');
      const title = seen(within(dialog).getByRole('heading'));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      return title;
    };
    expect(
      titleOf(within(work).getByRole('button', { name: 'Delete all results of work-laptop' })),
    ).toBe('Delete all results of work-laptop?');
    expect(
      titleOf(within(none).getByRole('button', { name: 'Delete all results of Revoked Runtime' })),
    ).toBe('Delete all results of Revoked Runtime?');
    expect(
      titleOf(
        within(work).getByRole('button', { name: 'Delete results of work-laptop on 2026-12-10' }),
      ),
    ).toBe('Delete the results of work-laptop on 2026-12-10?');
    expect(
      titleOf(
        screen.getByRole('button', { name: `Delete results of Skill ${GRILLING} on 2026-12-10` }),
      ),
    ).toBe(`Delete the results of Skill ${GRILLING} from work-laptop on 2026-12-10?`);
    // No Delete button sits in a summary, so a click never toggles a level.
    for (const button of screen.getAllByRole('button', { name: /^Delete / })) {
      expect(
        button.closest('summary'),
        button.getAttribute('aria-label') ?? seen(button),
      ).toBeNull();
    }
    // Opening and cancelling a machine's dialog leaves the machine and its days open.
    titleOf(within(work).getByRole('button', { name: 'Delete all results of work-laptop' }));
    for (const details of Array.from(work.querySelectorAll('details'))) {
      expect(details.open).toBe(true);
    }
    expect(deletes()).toEqual([]);
  });

  it('RES-D-02: the machine, day and row buttons send their Session ids and target', async () => {
    current = ALL;
    const container = await renderPage();
    const [work] = Array.from(container.querySelectorAll('section'));
    if (work === undefined) throw new Error('machines');
    await confirm(within(work).getByRole('button', { name: 'Delete all results of work-laptop' }));
    await confirm(
      within(work).getByRole('button', { name: 'Delete results of work-laptop on 2026-12-08' }),
    );
    await confirm(
      screen.getByRole('button', { name: `Delete results of Skill ${GRILLING} on 2026-12-10` }),
    );
    await confirm(
      screen.getByRole('button', { name: 'Delete results of Subagent Explore on 2026-12-10' }),
    );
    await confirm(
      screen.getByRole('button', {
        name: `Delete results of Rule File ${CLAUDE_MD} on 2026-12-01`,
      }),
    );
    expect(deletes().map(sorted)).toEqual([
      { sessionIds: ['s2', 's3', 's4'] },
      { sessionIds: ['s4'] },
      { sessionIds: ['s2', 's3'], target: { kind: 'skill', name: GRILLING } },
      { sessionIds: ['s2', 's3'], target: { kind: 'subagent', name: 'Explore' } },
      { sessionIds: ['s5'], target: { kind: 'rule_file', path: CLAUDE_MD } },
    ]);
  });

  it('RES-D-03: after a delete the answer is read again; empty days and machines go', async () => {
    current = ALL;
    const container = await renderPage();
    expect(uploadsGets()).toBe(1);
    const [work] = Array.from(container.querySelectorAll('section'));
    if (work === undefined) throw new Error('machines');
    current = [U4, U5];
    await confirm(
      within(work).getByRole('button', { name: 'Delete results of work-laptop on 2026-12-10' }),
    );
    await waitFor(() => {
      expect(uploadsGets()).toBe(2);
    });
    await waitFor(() => {
      expect(Array.from(container.querySelectorAll('h3')).map(seen)).toEqual([
        '2026-12-08',
        '2026-12-01',
      ]);
    });

    current = [U4];
    const none = Array.from(container.querySelectorAll('section'))[1];
    if (none === undefined) throw new Error('the machine without a Runtime');
    await confirm(
      within(none).getByRole('button', { name: 'Delete all results of Revoked Runtime' }),
    );
    await waitFor(() => {
      expect(container.querySelectorAll('section')).toHaveLength(1);
    });
    expect(seen(container)).not.toContain('Revoked Runtime');
  });

  it('RES-D-04: the row button sits outside the row link and opens the dialog', async () => {
    current = ALL;
    await renderPage();
    const button = screen.getByRole('button', {
      name: `Delete results of Skill ${GRILLING} on 2026-12-10`,
    });
    expect(button.closest('a')).toBeNull();
    const row = button.closest('tr');
    expect(row && within(row).getByRole('link', { name: GRILLING })).toBeTruthy();
    fireEvent.click(button);
    expect(screen.getByRole('alertdialog')).toBeDefined();
  });

  it('RES-D-05: when two Runtimes share a name, the machine and day buttons and titles add the created time', async () => {
    const t1 = { id: 'rt-t1', name: 'twin', createdAt: '2026-11-01T09:00:00.000Z', revoked: false };
    const t2 = { id: 'rt-t2', name: 'twin', createdAt: '2026-11-02T09:00:00.000Z', revoked: false };
    current = [
      upload(t1, '2026-11-25T10:00:00.000Z', graded('t1', 0.1, [skill('twin-skill')])),
      upload(t2, '2026-11-24T10:00:00.000Z', graded('t2', 0.2, [skill('twin-skill')])),
      U2,
    ];
    const container = await renderPage();
    // The same whitespace normalisation as the heading's text (toLocaleString may use U+202F).
    const textNode = (text: string) => document.createTextNode(text);
    const created = (iso: string) =>
      new Date(iso).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' });
    const titleOf = (button: HTMLElement) => {
      fireEvent.click(button);
      const dialog = screen.getByRole('alertdialog');
      const title = seen(within(dialog).getByRole('heading'));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      return title;
    };
    const [work, first, second] = Array.from(container.querySelectorAll('section'));
    if (work === undefined || first === undefined || second === undefined) {
      throw new Error('machines');
    }
    expect(
      titleOf(
        within(first).getByRole('button', {
          name: named(`Delete all results of twin (created ${created(t1.createdAt)})`),
        }),
      ),
    ).toBe(seen(textNode(`Delete all results of twin (created ${created(t1.createdAt)})?`)));
    expect(
      titleOf(
        within(second).getByRole('button', {
          name: named(`Delete results of twin (created ${created(t2.createdAt)}) on 2026-11-24`),
        }),
      ),
    ).toBe(
      seen(
        textNode(`Delete the results of twin (created ${created(t2.createdAt)}) on 2026-11-24?`),
      ),
    );
    // Filtered out: a name held by one Runtime gets no created time.
    expect(
      titleOf(within(work).getByRole('button', { name: 'Delete all results of work-laptop' })),
    ).toBe('Delete all results of work-laptop?');
  });

  it('RES-D-06: when the reload after a delete fails, the load error shows above the tree', async () => {
    current = ALL;
    const container = await renderPage();
    const [work] = Array.from(container.querySelectorAll('section'));
    if (work === undefined) throw new Error('machines');
    fetchMock.mockImplementation((input, init) => {
      if (urlOf(input) === '/api/outputs' && init?.method === 'DELETE') {
        return Promise.resolve(answer(204, null));
      }
      return Promise.resolve(answer(500, { error: { code: 'internal', message: 'x' } }));
    });
    await confirm(
      within(work).getByRole('button', { name: 'Delete results of work-laptop on 2026-12-08' }),
    );
    await waitFor(() => {
      expect(screen.getByText('Could not load the Evaluation Results. Try again.')).toBeDefined();
    });
    const error = screen.getByText('Could not load the Evaluation Results. Try again.');
    const firstSection = container.querySelector('section');
    expect(firstSection).not.toBeNull();
    // Above the tree: the line comes before the first machine.
    expect(
      error.compareDocumentPosition(firstSection as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });

  it('RES-D-07: machine and day Delete buttons are icon-only, titled by what they delete', async () => {
    current = ALL;
    const container = await renderPage();
    const [work, none] = Array.from(container.querySelectorAll('section'));
    if (work === undefined || none === undefined) throw new Error('machines');
    const levels: [HTMLElement, string, string | null][] = [
      [work, 'Delete all results of work-laptop', null],
      [none, 'Delete all results of Revoked Runtime', null],
      [work, 'Delete results of work-laptop on 2026-12-10', '2026-12-10'],
      [work, 'Delete results of work-laptop on 2026-12-08', '2026-12-08'],
      [none, 'Delete results of Revoked Runtime on 2026-12-01', '2026-12-01'],
    ];
    for (const [section, name, day] of levels) {
      const button = within(section).getByRole('button', { name });
      expect(seen(button), name).toBe('');
      const icons = Array.from(button.querySelectorAll('svg'));
      expect(icons, name).toHaveLength(1);
      expect(icons[0]?.getAttribute('aria-hidden'), name).toBe('true');
      expect(button.getAttribute('title'), name).toBe(button.getAttribute('aria-label'));
      expect(button.getAttribute('title'), name).toBe(name);
      // Inside its level's details, outside its summary.
      const machineDetails = section.querySelector('details');
      const days = Array.from(machineDetails?.querySelectorAll('details') ?? []);
      const level =
        day === null ? machineDetails : days.find((d) => seen(d.querySelector('h3') ?? d) === day);
      expect(button.closest('details'), name).toBe(level);
      expect(button.closest('summary'), name).toBeNull();
      // The machine's button is not inside the days container.
      if (day === null) expect(days[0]?.parentElement?.contains(button), name).toBe(false);
    }
    for (const name of [
      `Delete results of Skill ${GRILLING} on 2026-12-10`,
      'Delete results of Subagent Explore on 2026-12-10',
      'Delete results of Skill archify on 2026-12-08',
      `Delete results of Rule File ${CLAUDE_MD} on 2026-12-08`,
      `Delete results of Rule File ${CLAUDE_MD} on 2026-12-01`,
    ]) {
      const button = screen.getByRole('button', { name });
      expect(button.getAttribute('title'), name).toBe(button.getAttribute('aria-label'));
    }
  });

  it('RES-D-08: the same day on two machines gives two differently named day buttons', async () => {
    const t1 = { id: 'rt-t1', name: 'twin', createdAt: '2026-11-01T09:00:00.000Z', revoked: false };
    const t2 = { id: 'rt-t2', name: 'twin', createdAt: '2026-11-02T09:00:00.000Z', revoked: false };
    current = [
      upload(t1, '2026-11-25T10:00:00.000Z', graded('t1', 0.1, [skill('twin-skill')])),
      upload(t2, '2026-11-25T09:00:00.000Z', graded('t2', 0.2, [skill('twin-skill')])),
    ];
    await renderPage();
    const created = (iso: string) =>
      new Date(iso).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' });
    for (const rt of [t1, t2]) {
      const name = `Delete results of twin (created ${created(rt.createdAt)}) on 2026-11-25`;
      expect(screen.getAllByRole('button', { name: named(name) }), name).toHaveLength(1);
    }
    // Filtered out: no day button is named without the created time.
    expect(
      screen.queryAllByRole('button', { name: 'Delete results of twin on 2026-11-25' }),
    ).toHaveLength(0);
  });
});
