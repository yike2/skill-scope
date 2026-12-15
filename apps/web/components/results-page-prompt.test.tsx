// @vitest-environment jsdom
import type {
  EvaluationResult,
  GradedSession,
  InstructionResult,
  SkillResult,
} from '@skill-scope/grader';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
const CLAUDE_MD = '/home/user/example/CLAUDE.md';
const COPIED = 'Copied.';

let current: Upload[];
let writeText: Mock<(text: string) => Promise<void>>;

beforeEach(() => {
  process.env.TZ = 'UTC';
  navigation.router = { replace: vi.fn<(url: string) => void>() };
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>((input, init) => {
      if (urlOf(input) === '/api/uploads' && (init?.method ?? 'GET') === 'GET') {
        return Promise.resolve(answer(200, { uploads: current }));
      }
      return Promise.resolve(answer(404, { error: { code: 'not_found', message: 'Not found' } }));
    }),
  );
  writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'clipboard');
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
const H: Rt = {
  id: 'rt-h',
  name: 'home-pc',
  createdAt: '2026-12-02T09:00:00.000Z',
  revoked: false,
};
const L: Rt = {
  id: 'rt-l',
  name: 'lab-box',
  createdAt: '2026-12-03T09:00:00.000Z',
  revoked: false,
};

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

function badSkill(name: string): SkillResult {
  return skill(name, {
    execution: 'not_followed',
    quote: `Made-up quote of ${name}.`,
    reason: `Made-up reason for ${name}.`,
    cause: `Made-up cause for ${name}.`,
    suggestion: { change: `Made-up change for ${name}.`, reason: `Made-up why for ${name}.` },
  });
}

function ruleFile(path: string, instruction: InstructionResult): EvaluationResult {
  return {
    target: { kind: 'rule_file', path, contentHash: 'made-up-hash' },
    reason: 'made-up reason',
    instructions: [instruction],
  };
}

const VIOLATED: InstructionResult = {
  quote: 'Made-up instruction.',
  reason: 'Made-up reason for the instruction.',
  adherence: 'violated',
  evidence: [[1]],
};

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

function upload(runtime: Rt | null, uploadedAt: string, output: GradedSession): Upload {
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

const A1 = upload(
  W,
  '2026-12-10T14:00:00.000Z',
  graded('sess-0001', [badSkill('tdd'), skill('archify')]),
);
const A2 = upload(
  W,
  '2026-12-10T15:00:00.000Z',
  graded('sess-0002', [ruleFile(CLAUDE_MD, VIOLATED)]),
);
const A3 = upload(W, '2026-12-09T10:00:00.000Z', graded('sess-0003', [badSkill('tdd')]));
const H5 = upload(
  H,
  '2026-12-08T10:00:00.000Z',
  graded('sess-0005', [
    skill('home-good'),
    skill('home-failed', {
      invocation: 'cannot_judge',
      execution: undefined,
      cannotJudgeCause: 'grader_failed',
      failure: 'made-up failure',
    }),
    {
      target: { kind: 'subagent', name: 'home-cj' },
      reason: 'made-up reason',
      invocation: 'cannot_judge',
      evidence: [[2]],
      cannotJudgeCause: 'insufficient_evidence',
    },
  ]),
);
const N6 = upload(null, '2026-12-01T08:00:00.000Z', graded('sess-0006', [badSkill('orphan')]));
const ALL = [A1, A2, A3, H5, N6];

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

/** Whitespace collapsed to one space and trimmed (toLocaleString may use U+202F). */
function norm(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** An accessible-name matcher that ignores whitespace differences. */
function named(expected: string): (name: string) => boolean {
  return (name) => norm(name) === norm(expected);
}

async function renderPage(): Promise<HTMLElement> {
  const { container } = render(<ResultsPage />);
  await waitFor(() => {
    expect(container.querySelectorAll('section').length).toBeGreaterThan(0);
  });
  return container;
}

function sections(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll('section'));
}

function one(name: string, inside: HTMLElement = document.body): HTMLElement {
  const found = within(inside).queryAllByRole('button', { name: named(name) });
  expect(found, name).toHaveLength(1);
  const [button] = found;
  if (button === undefined) throw new Error(`no button ${name}`);
  return button;
}

/** The nearest ancestor of the button that holds a button with this name. */
function lineOf(button: HTMLElement, deleteName: string): HTMLElement {
  let el = button.parentElement;
  while (el !== null && within(el).queryAllByRole('button', { name: deleteName }).length === 0) {
    el = el.parentElement;
  }
  if (el === null) throw new Error(`no ${deleteName} near the button`);
  return el;
}

function isBefore(a: Node, b: Node): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

/** The object row whose link has this name, inside this element. */
function rowOf(linkName: string, inside: HTMLElement): HTMLElement {
  const rows = within(inside)
    .getAllByRole('row')
    .filter((row) => within(row).queryByRole('link', { name: linkName }) !== null);
  expect(rows, `one row ${linkName}`).toHaveLength(1);
  const [row] = rows;
  if (row === undefined) throw new Error(`no row ${linkName}`);
  return row;
}

/** The day block (the details) whose h3 reads this day, inside this element. */
function dayOf(day: string, inside: HTMLElement): HTMLElement {
  const h3 = Array.from(inside.querySelectorAll('h3')).find(
    (h) => norm(h.textContent ?? '') === day,
  );
  const details = h3?.closest('details');
  if (details === null || details === undefined) throw new Error(`no day ${day}`);
  return details;
}

/** Clicks the button and answers what it wrote to the clipboard. */
async function copy(button: HTMLElement): Promise<string> {
  const before = writeText.mock.calls.length;
  fireEvent.click(button);
  await waitFor(() => {
    expect(writeText.mock.calls.length).toBe(before + 1);
  });
  return writeText.mock.calls.at(-1)?.[0] ?? '';
}

interface Obj {
  kind: string;
  name?: string;
  path?: string;
  problems: { occurrences: { sessionId: string }[] }[];
}

function objectsOf(prompt: string): Obj[] {
  const start = prompt.indexOf('```json\n');
  const end = prompt.lastIndexOf('\n```');
  expect(start, 'the JSON block').toBeGreaterThanOrEqual(0);
  return JSON.parse(prompt.slice(start + '```json\n'.length, end)) as Obj[];
}

function sessionsOf(obj: Obj | undefined): string[] {
  return obj?.problems.flatMap((p) => p.occurrences.map((o) => o.sessionId)) ?? [];
}

const ROW_BUTTON = /^Copy a prompt to fix (Skill|Subagent|Rule File) /;

describe('ResultsPage Copy prompt', () => {
  it('RES-P-01: one button per machine and per day with problems, in its line before Delete', async () => {
    current = ALL;
    const container = await renderPage();
    const [work] = sections(container);
    if (work === undefined) throw new Error('machines');

    const machine = one('Copy prompt for work-laptop', work);
    expect(machine.closest('summary')).toBeNull();
    const machineLine = lineOf(machine, 'Delete all results of work-laptop');
    expect(machineLine.querySelector('summary')).toBeNull();
    const machineDelete = within(machineLine).getAllByRole('button', {
      name: 'Delete all results of work-laptop',
    });
    expect(machineDelete).toHaveLength(1);
    expect(isBefore(machine, machineDelete[0] as HTMLElement)).toBe(true);

    for (const day of ['2026-12-10', '2026-12-09']) {
      const button = one(`Copy prompt for work-laptop on ${day}`, dayOf(day, work));
      expect(button.closest('summary')).toBeNull();
      const line = lineOf(button, `Delete results of work-laptop on ${day}`);
      expect(line.querySelector('summary')).toBeNull();
      const deletes = within(line).getAllByRole('button', {
        name: `Delete results of work-laptop on ${day}`,
      });
      expect(deletes).toHaveLength(1);
      expect(isBefore(button, deletes[0] as HTMLElement)).toBe(true);
    }
  });

  it('RES-P-02: one icon-only row button on each row with problems, in its Prompt cell, outside the link', async () => {
    current = ALL;
    const container = await renderPage();
    const [work, , none] = sections(container);
    if (work === undefined || none === undefined) throw new Error('machines');
    const cases: [string, string, HTMLElement][] = [
      [
        'Copy a prompt to fix Skill tdd with your agent (from work-laptop on 2026-12-10)',
        'tdd',
        dayOf('2026-12-10', work),
      ],
      [
        `Copy a prompt to fix Rule File ${CLAUDE_MD} with your agent (from work-laptop on 2026-12-10)`,
        CLAUDE_MD,
        dayOf('2026-12-10', work),
      ],
      [
        'Copy a prompt to fix Skill tdd with your agent (from work-laptop on 2026-12-09)',
        'tdd',
        dayOf('2026-12-09', work),
      ],
      [
        'Copy a prompt to fix Skill orphan with your agent (from Revoked Runtime on 2026-12-01)',
        'orphan',
        none,
      ],
    ];
    for (const [name, link, inside] of cases) {
      const button = one(name);
      expect(norm(button.textContent ?? ''), name).toBe('');
      expect(button.closest('a'), name).toBeNull();
      const row = rowOf(link, inside);
      expect(row.contains(button), name).toBe(true);
      expect(row.children, name).toHaveLength(5);
      expect(row.children[3]?.contains(button), name).toBe(true);
      expect(within(row).getByRole('link', { name: link })).toBeTruthy();
    }
    expect(screen.getAllByRole('button', { name: ROW_BUTTON })).toHaveLength(cases.length);
  });

  it('RES-P-03: no button for a machine, day or row without problems', async () => {
    current = ALL;
    const container = await renderPage();
    const [work, home] = sections(container);
    if (work === undefined || home === undefined) throw new Error('machines');
    // The page has Copy prompt buttons, just none for these.
    one('Copy prompt for work-laptop', work);
    expect(within(home).queryAllByRole('button', { name: /^Copy prompt/ })).toHaveLength(0);
    expect(screen.queryAllByRole('button', { name: /^Copy prompt.*home-pc/ })).toHaveLength(0);
    const archify = rowOf('archify', dayOf('2026-12-10', work));
    expect(archify.children).toHaveLength(5);
    expect(archify.children[3]?.children).toHaveLength(0);
    expect(within(archify).queryAllByRole('button', { name: /^Copy prompt/ })).toHaveLength(0);
  });

  it("RES-P-04: a day's button copies that day's prompt and shows Copied.", async () => {
    current = ALL;
    const container = await renderPage();
    const [work] = sections(container);
    if (work === undefined) throw new Error('machines');
    const button = one('Copy prompt for work-laptop on 2026-12-10', work);
    const prompt = await copy(button);
    expect(prompt).toContain('the machine named "work-laptop"');
    expect(prompt).toContain('sess-0001');
    expect(prompt).toContain('sess-0002');
    expect(prompt).not.toContain('sess-0003');
    expect(prompt).not.toContain('archify');
    await waitFor(() => {
      expect(button.parentElement?.querySelector('[aria-live="polite"]')?.textContent).toBe(COPIED);
    });
  });

  it("RES-P-05: a machine's button copies its days, the same Skill once, newer day first", async () => {
    current = ALL;
    const container = await renderPage();
    const [work] = sections(container);
    if (work === undefined) throw new Error('machines');
    const objects = objectsOf(await copy(one('Copy prompt for work-laptop', work)));
    expect(objects.map((o) => `${o.kind} ${o.name ?? o.path ?? ''}`)).toEqual([
      'Skill tdd',
      `Rule File ${CLAUDE_MD}`,
    ]);
    expect(sessionsOf(objects[0])).toEqual(['sess-0001', 'sess-0003']);
    expect(sessionsOf(objects[1])).toEqual(['sess-0002']);
  });

  it("RES-P-06: a row's button copies only that object on that day", async () => {
    current = ALL;
    await renderPage();
    const prompt = await copy(
      one('Copy a prompt to fix Skill tdd with your agent (from work-laptop on 2026-12-10)'),
    );
    const objects = objectsOf(prompt);
    expect(objects.map((o) => o.name ?? o.path)).toEqual(['tdd']);
    expect(sessionsOf(objects[0])).toEqual(['sess-0001']);
    expect(prompt).not.toContain(CLAUDE_MD);
    expect(prompt).not.toContain('sess-0003');
  });

  it('RES-P-07: the machine with no Runtime is "Revoked Runtime" and its prompt names the uploading machine', async () => {
    current = ALL;
    const container = await renderPage();
    const none = sections(container)[2];
    if (none === undefined) throw new Error('machines');
    const prompt = await copy(one('Copy prompt for Revoked Runtime', none));
    expect(prompt).toContain('the machine that uploaded these results');
    expect(prompt).not.toMatch(/revoked/i);
  });

  it('RES-P-08: on a name clash the names add the created time, the prompt only the name', async () => {
    const t1: Rt = {
      id: 'rt-t1',
      name: 'work-laptop',
      createdAt: '2026-11-01T09:00:00.000Z',
      revoked: false,
    };
    const t2: Rt = {
      id: 'rt-t2',
      name: 'work-laptop',
      createdAt: '2026-11-02T09:00:00.000Z',
      revoked: false,
    };
    current = [
      upload(t1, '2026-11-25T10:00:00.000Z', graded('sess-0011', [badSkill('twin-skill')])),
      upload(t2, '2026-11-24T10:00:00.000Z', graded('sess-0012', [badSkill('twin-skill')])),
    ];
    const container = await renderPage();
    const created = (iso: string) =>
      new Date(iso).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' });
    const [first, second] = sections(container);
    if (first === undefined || second === undefined) throw new Error('machines');
    const firstName = `work-laptop (created ${created(t1.createdAt)})`;
    const secondName = `work-laptop (created ${created(t2.createdAt)})`;
    const machine = one(`Copy prompt for ${firstName}`, first);
    one(`Copy prompt for ${firstName} on 2026-11-25`, first);
    one(
      `Copy a prompt to fix Skill twin-skill with your agent (from ${firstName} on 2026-11-25)`,
      first,
    );
    one(`Copy prompt for ${secondName}`, second);
    one(`Copy prompt for ${secondName} on 2026-11-24`, second);
    one(
      `Copy a prompt to fix Skill twin-skill with your agent (from ${secondName} on 2026-11-24)`,
      second,
    );

    const prompt = await copy(machine);
    expect(prompt).toContain('the machine named "work-laptop":');
    expect(prompt).not.toContain('created');
    expect(prompt).toContain('sess-0011');
    expect(prompt).not.toContain('sess-0012');
  });

  it('RES-P-09: the same object on two machines gives two row buttons, each with its own prompt', async () => {
    current = [
      upload(W, '2026-12-10T14:00:00.000Z', graded('sess-0001', [badSkill('tdd')])),
      upload(L, '2026-12-10T13:00:00.000Z', graded('sess-0004', [badSkill('tdd')])),
    ];
    await renderPage();
    const work = one(
      'Copy a prompt to fix Skill tdd with your agent (from work-laptop on 2026-12-10)',
    );
    const lab = one('Copy a prompt to fix Skill tdd with your agent (from lab-box on 2026-12-10)');
    expect(work).not.toBe(lab);

    const workPrompt = await copy(work);
    expect(workPrompt).toContain('the machine named "work-laptop"');
    expect(workPrompt).toContain('sess-0001');
    expect(workPrompt).not.toContain('sess-0004');

    const labPrompt = await copy(lab);
    expect(labPrompt).toContain('the machine named "lab-box"');
    expect(labPrompt).toContain('sess-0004');
    expect(labPrompt).not.toContain('sess-0001');
  });
});
