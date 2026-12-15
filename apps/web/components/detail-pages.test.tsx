// @vitest-environment jsdom
import type { EvaluationResult, GradedSession } from '@skill-scope/grader';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import RuleFilesPage from '../app/(signed-in)/rule-files/page.tsx';
import SkillPage from '../app/(signed-in)/skills/[name]/page.tsx';
import SubagentPage from '../app/(signed-in)/subagents/[name]/page.tsx';
import type { Upload } from '../src/api.ts';

// The detail pages read GET /api/uploads and pick a machine and day from ?runtime&day (#126).

const navigation = vi.hoisted(() => ({
  router: { replace: (() => {}) as (url: string) => void },
  params: {} as Record<string, string>,
  search: '',
}));

vi.mock('next/navigation', () => ({
  useRouter: () => navigation.router,
  usePathname: () => '/skills/x',
  useParams: () => navigation.params,
  useSearchParams: () => new URLSearchParams(navigation.search),
}));

const TZ = process.env.TZ;
const GRILLING = 'example-plugin:grilling';
const CLAUDE_MD = '/home/user/example/CLAUDE.md';
const NOT_FOUND = 'No Evaluation Result for this Skill.';
const LOAD_ERROR = 'Could not load the Evaluation Results. Try again.';

let replace: Mock<(url: string) => void>;
let fetchMock: Mock<typeof fetch>;

beforeEach(() => {
  process.env.TZ = 'UTC';
  replace = vi.fn<(url: string) => void>();
  navigation.router = { replace };
  navigation.params = {};
  navigation.search = '';
  fetchMock = vi.fn<typeof fetch>((input) =>
    Promise.resolve(
      urlOf(input) === '/api/uploads'
        ? answer(200, { uploads: UPLOADS })
        : answer(404, { error: { code: 'not_found', message: 'Not found' } }),
    ),
  );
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

const SKILL: EvaluationResult = {
  target: { kind: 'skill', name: GRILLING },
  reason: 'made-up reason',
  invocation: 'used_as_needed',
  execution: 'followed',
  evidence: [[1]],
};
const SUBAGENT: EvaluationResult = {
  target: { kind: 'subagent', name: 'Explore' },
  reason: 'made-up reason',
  invocation: 'used_as_needed',
  execution: 'done_well',
  evidence: [[2]],
};
const RULE_FILE: EvaluationResult = {
  target: { kind: 'rule_file', path: CLAUDE_MD, contentHash: 'made-up-hash' },
  reason: 'made-up reason',
  instructions: [
    { quote: 'Made-up instruction.', reason: 'made-up', adherence: 'followed', evidence: [[1]] },
  ],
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

const UPLOADS: Upload[] = [
  upload(W, '2026-12-10T14:20:00.000Z', graded('s2', [SKILL, SUBAGENT, RULE_FILE])),
  upload(W, '2026-12-08T10:00:00.000Z', graded('s4', [SKILL])),
  upload(O, '2026-12-03T11:15:00.000Z', graded('s1', [SKILL, SUBAGENT, RULE_FILE])),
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

function seen(node: Node): string {
  return (node.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** The dd after the dt with this exact text, in the properties panel; undefined when absent. */
function property(container: HTMLElement, term: string): HTMLElement | undefined {
  const dt = Array.from(container.querySelectorAll('aside dt')).find((d) => seen(d) === term);
  const dd = dt?.nextElementSibling;
  return dd instanceof HTMLElement ? dd : undefined;
}

async function shown(page: ReactNode): Promise<HTMLElement> {
  const { container } = render(page);
  await waitFor(() => {
    expect(
      container.querySelector('aside') ?? screen.queryByText(/^No Evaluation Result for this/),
    ).not.toBeNull();
  });
  return container;
}

function openSkill(search: string): Promise<HTMLElement> {
  navigation.params = { name: encodeURIComponent(GRILLING) };
  navigation.search = search;
  return shown(<SkillPage />);
}

describe('detail pages per machine and day', () => {
  it('PAGE-01: ?runtime&day shows only that day, read from GET /api/uploads, with Runtime and Day', async () => {
    const container = await openSkill('runtime=rt-w&day=2026-12-10');
    expect(fetchMock.mock.calls.map(([input]) => urlOf(input))).toEqual(['/api/uploads']);
    expect(seen(property(container, 'Sessions') ?? document.body)).toBe('1');
    expect(seen(property(container, 'Runtime') ?? document.body)).toContain('work-laptop');
    expect(seen(property(container, 'Day') ?? document.body)).toBe('2026-12-10');
  });

  it('PAGE-02: no parameters shows all outputs and All Runtimes, no Day', async () => {
    const container = await openSkill('');
    expect(seen(property(container, 'Sessions') ?? document.body)).toBe('3');
    expect(seen(property(container, 'Runtime') ?? document.body)).toBe('All Runtimes');
    expect(property(container, 'Day')).toBeUndefined();
  });

  it.each([
    ['an unknown runtime id', 'runtime=rt-unknown&day=2026-12-10'],
    ['a day the machine has no outputs on', 'runtime=rt-w&day=2026-12-09'],
    ['a day of another machine', 'runtime=rt-w&day=2026-12-03'],
    ['none with no machine without a Runtime', 'runtime=none&day=2026-12-10'],
    ['only runtime', 'runtime=rt-w'],
    ['only day', 'day=2026-12-10'],
  ])('PAGE-03: not found for %s', async (_what, search) => {
    const container = await openSkill(search);
    expect(screen.getByText(NOT_FOUND)).toBeDefined();
    expect(container.querySelector('aside')).toBeNull();
    expect(fetchMock.mock.calls.map(([input]) => urlOf(input))).toEqual(['/api/uploads']);
  });

  it('PAGE-04: the Subagent and Rule File pages show the day of a revoked machine', async () => {
    navigation.params = { name: 'Explore' };
    navigation.search = 'runtime=rt-o&day=2026-12-03';
    const subagent = await shown(<SubagentPage />);
    expect(seen(property(subagent, 'Sessions') ?? document.body)).toBe('1');
    const runtime = property(subagent, 'Runtime');
    expect(seen(runtime ?? document.body)).toContain('old-laptop');
    expect(Array.from(runtime?.querySelectorAll('[data-slot="badge"]') ?? []).map(seen)).toEqual([
      'revoked',
    ]);
    cleanup();

    navigation.params = {};
    navigation.search = `path=${encodeURIComponent(CLAUDE_MD)}&runtime=rt-o&day=2026-12-03`;
    const ruleFile = await shown(<RuleFilesPage />);
    expect(seen(property(ruleFile, 'Sessions') ?? document.body)).toBe('1');
    expect(seen(property(ruleFile, 'Day') ?? document.body)).toBe('2026-12-03');
  });

  it('PAGE-05: a 401 goes to /login; a 500 shows the load error', async () => {
    navigation.params = { name: encodeURIComponent(GRILLING) };
    fetchMock.mockImplementation((input) =>
      Promise.resolve(
        urlOf(input) === '/api/uploads'
          ? answer(401, { error: { code: 'unauthorized', message: 'Not logged in' } })
          : answer(404, { error: { code: 'not_found', message: 'Not found' } }),
      ),
    );
    const first = render(<SkillPage />);
    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith('/login');
    });
    first.unmount();

    fetchMock.mockImplementation((input) =>
      Promise.resolve(
        urlOf(input) === '/api/uploads'
          ? answer(500, { error: { code: 'internal', message: 'Internal error' } })
          : answer(404, { error: { code: 'not_found', message: 'Not found' } }),
      ),
    );
    render(<SkillPage />);
    await waitFor(() => {
      expect(screen.getByText(LOAD_ERROR)).toBeDefined();
    });
  });
});
