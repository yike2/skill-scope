// @vitest-environment jsdom
import type { GradedSession, SkippedSession } from '@skill-scope/grader';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import type { Upload } from '../src/api.ts';
import { HistoryPage } from './history-page.tsx';

const navigation = vi.hoisted(() => ({
  router: { replace: (() => {}) as (url: string) => void },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => navigation.router,
  usePathname: () => '/history',
}));

const UPLOADS_URL = '/api/uploads';
const LOGIN_URL = '/login?next=%2Fhistory';
const HTML = '<img src=x onerror=alert(1)><script>alert(1)</script>';
const NOTE =
  'Each row holds everything uploaded for one Session: its Grader output, shown in full when you open it. Raw Sessions and code are never uploaded.';
const EMPTY_NOTE =
  'No uploads yet. Uploads appear after the first grading run started from the web page.';
const LOAD_ERROR = 'Could not load the Upload history. Try again.';
const REASON_A = 'Reason of upload A.';
const REASON_C = 'Reason of upload C.';
const WORK_TIME = '2026-12-10T14:20:00.000Z';
const REVOKED_TIME = '2026-12-03T11:15:00.000Z';

function graded(sessionId: string, reason: string): GradedSession {
  return {
    status: 'graded',
    sessionId,
    grader: { model: 'sonnet', promptVersion: 'test00000001' },
    usage: [],
    results: [
      {
        target: { kind: 'skill', name: 'example-skill' },
        reason,
        invocation: 'used_as_needed',
        execution: 'followed',
        evidence: [[1]],
      },
    ],
  };
}

function skipped(sessionId: string): SkippedSession {
  return {
    status: 'skipped',
    sessionId,
    reason: 'session_too_long',
    chars: 612480,
    limit: 400000,
  };
}

function upload(
  sessionId: string,
  runtimeName: string | null,
  uploadedAt: string,
  output: Upload['output'],
): Upload {
  return { sessionId, runtimeName, uploadedAt, output };
}

const ID_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const ID_B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const ID_C = 'cccccccc-0000-4000-8000-00000000000c';
const UA = upload(ID_A, 'work-laptop', WORK_TIME, graded(ID_A, REASON_A));
const UB = upload(ID_B, 'work-laptop', WORK_TIME, skipped(ID_B));
const UC = upload(ID_C, null, REVOKED_TIME, graded(ID_C, REASON_C));

const ID_D = 'dddddddd-0000-4000-8000-00000000000d';
const TOTAL =
  'Estimated cost of these Sessions: $0.78. It is the API price of the tokens; with a Claude subscription it is not money charged.';
// Graded at $0.31 and $0.47, skipped, and graded with no estimatedCostUsd (saved before it existed).
const COSTED: [Upload, string][] = [
  [
    upload(ID_A, 'work-laptop', WORK_TIME, { ...graded(ID_A, REASON_A), estimatedCostUsd: 0.31 }),
    '$0.31',
  ],
  [
    upload(ID_C, null, REVOKED_TIME, { ...graded(ID_C, REASON_C), estimatedCostUsd: 0.47 }),
    '$0.47',
  ],
  [UB, '$0.00'],
  [upload(ID_D, 'work-laptop', REVOKED_TIME, graded(ID_D, REASON_A)), '$0.00'],
];

type Handler = () => Promise<Response>;

let replace: Mock<(url: string) => void>;
let fetchMock: Mock<typeof fetch>;
let uploadsHandler: Handler;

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

function deferred(): { handler: Handler; resolve: (response: Response) => void } {
  let resolve: (response: Response) => void = () => {};
  const promise = new Promise<Response>((r) => {
    resolve = r;
  });
  return { handler: () => promise, resolve };
}

function serve(uploads: Upload[]): void {
  uploadsHandler = () => Promise.resolve(answer(200, { uploads }));
}

beforeEach(() => {
  replace = vi.fn<(url: string) => void>();
  navigation.router = { replace };
  serve([UA, UB, UC]);
  fetchMock = vi.fn<typeof fetch>((input, init) => {
    const key = `${init?.method ?? 'GET'} ${urlOf(input)}`;
    if (key === `GET ${UPLOADS_URL}`) return uploadsHandler();
    return Promise.resolve(answer(599, null));
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// --- Helpers ---

/** Lets pending promises, effects and one real macrotask run, twice. */
async function settle(): Promise<void> {
  for (let i = 0; i < 2; i++) {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  }
}

/** One macrotask, so Radix has attached its outside-click listener. */
async function nextTask(): Promise<void> {
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
}

async function renderPage(): Promise<void> {
  render(<HistoryPage />);
  await waitFor(() => {
    expect(fetchMock).toHaveBeenCalled();
  });
  await settle();
}

/** The table's body rows; by DOM, so a modal dialog's aria-hidden does not hide them. */
function bodyRows(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('table tbody tr'));
}

function rowOf(sessionId: string): HTMLElement {
  const found = bodyRows().filter((row) =>
    Array.from(row.querySelectorAll('button')).some((b) => b.textContent?.trim() === sessionId),
  );
  expect(found, `one row of ${sessionId}`).toHaveLength(1);
  const [row] = found;
  if (row === undefined) throw new Error(`no row of ${sessionId}`);
  return row;
}

/** The row's only button, named by the Session id. */
function rowButton(sessionId: string): HTMLButtonElement {
  const buttons = Array.from(rowOf(sessionId).querySelectorAll('button'));
  expect(buttons, `one button in the row of ${sessionId}`).toHaveLength(1);
  const [button] = buttons;
  if (button === undefined) throw new Error(`no button in the row of ${sessionId}`);
  return button;
}

function times(row: HTMLElement): (string | null)[] {
  return Array.from(row.querySelectorAll('time')).map((t) => t.getAttribute('dateTime'));
}

function dialog(): HTMLElement {
  return screen.getByRole('dialog');
}

function description(shown: HTMLElement): HTMLElement {
  const id = shown.getAttribute('aria-describedby');
  if (id === null) throw new Error('the dialog has no description');
  const found = document.getElementById(id);
  if (found === null) throw new Error('no description element');
  return found;
}

function open(sessionId: string): HTMLElement {
  fireEvent.click(rowButton(sessionId));
  return dialog();
}

function expectNoTable(): void {
  expect(screen.queryAllByRole('table')).toHaveLength(0);
  expect(document.querySelectorAll('table')).toHaveLength(0);
}

function expectHeading(): void {
  expect(screen.getByRole('heading', { level: 1, name: 'Upload history' })).toBeDefined();
}

/** The skeleton's placeholders (shadcn Skeleton), hidden ones included. */
function placeholders(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-slot="skeleton"]'));
}

/** Placeholders show, each inside an aria-hidden skeleton, and there is no status role. */
function expectSkeleton(): void {
  const shown = placeholders();
  expect(shown.length, 'placeholders').toBeGreaterThan(0);
  for (const placeholder of shown) {
    expect(
      placeholder.closest('[aria-hidden="true"]'),
      'inside an aria-hidden skeleton',
    ).not.toBeNull();
  }
  expect(screen.queryAllByRole('status', { hidden: true })).toHaveLength(0);
}

function count(text: string, part: string): number {
  return text.split(part).length - 1;
}

describe('HistoryPage', () => {
  it('HIST-01: one GET /api/uploads on mount and only the skeleton shows before it answers', async () => {
    const pending = deferred();
    uploadsHandler = pending.handler;
    render(<HistoryPage />);
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryAllByRole('heading')).toHaveLength(0);
    expectNoTable();
    expect(screen.queryByText(EMPTY_NOTE)).toBeNull();
    expect(screen.queryAllByRole('alert')).toHaveLength(0);
    expectSkeleton();
    pending.resolve(answer(200, { uploads: [UA] }));
    await settle();
    expectHeading();
    expect(placeholders()).toHaveLength(0);
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(urlOf(fetchMock.mock.calls[0]?.[0] ?? '')).toBe(UPLOADS_URL);
    expect(fetchMock.mock.calls[0]?.[1]?.method ?? 'GET').toBe('GET');
  });

  it('HIST-02: the heading and the note that raw Sessions and code are never uploaded', async () => {
    await renderPage();
    expectHeading();
    expect(screen.getByText(NOTE)).toBeDefined();
  });

  it('HIST-03: rows in the answered order with Session id, status, Runtime and upload time', async () => {
    serve([UC, UA, UB]);
    await renderPage();
    const rows = bodyRows();
    expect(rows).toHaveLength(3);
    const expected: [Upload, string][] = [
      [UC, 'graded'],
      [UA, 'graded'],
      [UB, 'skipped'],
    ];
    expected.forEach(([item, status], index) => {
      const row = rows[index];
      if (row === undefined) throw new Error(`no row ${index}`);
      expect(within(row).getByRole('button', { name: item.sessionId })).toBeDefined();
      expect(within(row).getAllByText(status, { exact: true }), item.sessionId).toHaveLength(1);
      if (item.runtimeName !== null) {
        expect(within(row).getAllByText(item.runtimeName, { exact: true })).toHaveLength(1);
      }
      expect(times(row)).toEqual([item.uploadedAt]);
    });
  });

  it('HIST-04: a revoked Runtime shows as Revoked Runtime', async () => {
    await renderPage();
    const revoked = rowOf(ID_C);
    expect(within(revoked).getAllByText('Revoked Runtime', { exact: true })).toHaveLength(1);
    expect(revoked.textContent ?? '').not.toContain('null');
    for (const id of [ID_A, ID_B]) {
      expect(rowOf(id).textContent ?? '', id).not.toContain('Revoked Runtime');
    }
  });

  it('HIST-05: no uploads shows the empty note and no table', async () => {
    serve([]);
    await renderPage();
    expectHeading();
    expect(screen.getByText(EMPTY_NOTE)).toBeDefined();
    expectNoTable();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('HIST-06: a 401 goes to the login page with next=/history', async () => {
    uploadsHandler = () =>
      Promise.resolve(answer(401, { error: { code: 'unauthorized', message: 'Not logged in' } }));
    await renderPage();
    expect(replace).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith(LOGIN_URL);
    expect(screen.queryAllByRole('alert')).toHaveLength(0);
    expectNoTable();
  });

  it.each<[string, Handler]>([
    [
      'a 500',
      () => Promise.resolve(answer(500, { error: { code: 'x', message: 'answered 500' } })),
    ],
    ['a network error', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('HIST-07: %s shows the load error and no table', async (_name, handler) => {
    uploadsHandler = handler;
    await renderPage();
    expectHeading();
    expect(screen.getByRole('alert').textContent).toBe(LOAD_ERROR);
    expectNoTable();
    expect(replace).not.toHaveBeenCalled();
  });

  it('HIST-08: a Session id and a Runtime name holding HTML show as text', async () => {
    serve([upload(HTML, HTML, WORK_TIME, graded(HTML, REASON_A))]);
    await renderPage();
    const row = rowOf(HTML);
    expect(count(row.textContent ?? '', HTML)).toBe(2);
    expect(within(row).getByRole('button', { name: HTML })).toBeDefined();
    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('script')).toBeNull();
  });

  it('HIST-09: a 200-character Session id and a 100-character Runtime name sit in break-all elements', async () => {
    const longId = 's'.repeat(200);
    const longName = 'r'.repeat(100);
    serve([upload(longId, longName, WORK_TIME, graded(longId, REASON_A))]);
    await renderPage();
    const row = rowOf(longId);
    for (const value of [longId, longName]) {
      const [shown] = within(row).getAllByText(value, { exact: true });
      if (shown === undefined) throw new Error(`${value.length} characters not shown`);
      expect(shown.closest('.break-all'), `${value.length} characters`).not.toBeNull();
    }
  });

  it("HIST-10: a row opens a panel with that upload's title, description and output only", async () => {
    await renderPage();
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(rowButton(ID_A));
    const shown = screen.getByRole('dialog', {
      name: (name) => name.includes('Session') && name.includes(ID_A),
    });
    const about = description(shown);
    expect(about.textContent ?? '').toContain('Uploaded from work-laptop on');
    expect(times(about)).toEqual([WORK_TIME]);
    expect(within(shown).getByText(REASON_A)).toBeDefined();
    expect(shown.textContent ?? '').not.toContain(REASON_C);
  });

  it('HIST-11: the panel of a revoked Runtime names it as revoked', async () => {
    await renderPage();
    const about = description(open(ID_C));
    expect(about.textContent ?? '').toContain('Uploaded from a revoked Runtime on');
    expect(about.textContent ?? '').not.toContain('Uploaded from null');
  });

  it('HIST-12: row targets are buttons; Escape closes the panel and focus returns to the row', async () => {
    await renderPage();
    for (const id of [ID_A, ID_B, ID_C]) {
      const button = rowButton(id);
      expect(button.tagName, id).toBe('BUTTON');
      expect(button.getAttribute('type'), id).toBe('button');
    }
    const button = rowButton(ID_A);
    fireEvent.keyDown(open(ID_A), { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement).toBe(button);
    });
  });

  it('HIST-13: the close button and a click on the overlay close the panel', async () => {
    await renderPage();
    fireEvent.click(within(open(ID_A)).getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    open(ID_A);
    await nextTask();
    const overlay = document.querySelector<HTMLElement>('[data-slot="sheet-overlay"]');
    if (overlay === null) throw new Error('no overlay');
    fireEvent.pointerDown(overlay);
    fireEvent.click(overlay);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('HIST-14: the total estimated cost of the uploads, with the note that it is an estimate', async () => {
    serve(COSTED.map(([item]) => item));
    await renderPage();
    const total = Array.from(document.querySelectorAll('p')).filter((p) => p.textContent === TOTAL);
    expect(total).toHaveLength(1);
    const [paragraph] = total;
    if (paragraph === undefined) throw new Error('no total paragraph');
    const amount = within(paragraph).getByText('$0.78', { exact: true });
    expect(amount.closest('.tabular-nums')).not.toBeNull();
  });

  it('HIST-15: each row shows its estimated cost in a right-aligned column', async () => {
    serve(COSTED.map(([item]) => item));
    await renderPage();
    const header = screen.getByRole('columnheader', { name: 'Estimated cost' });
    expect(header.className).toContain('text-right');
    for (const [item, amount] of COSTED) {
      const row = rowOf(item.sessionId);
      const shown = within(row).getByText(amount, { exact: true });
      expect(shown.closest('.tabular-nums'), item.sessionId).not.toBeNull();
      const aligned = shown.closest('.text-right');
      expect(aligned !== null && row.contains(aligned), item.sessionId).toBe(true);
      const label = within(row).getByText('Estimated cost', { exact: true });
      expect(label.className, item.sessionId).toContain('md:hidden');
    }
  });

  it('HIST-16: no total in the empty or the failed state', async () => {
    serve([]);
    await renderPage();
    expect(screen.getByText(EMPTY_NOTE)).toBeDefined();
    expect(document.body.textContent ?? '').not.toContain('Estimated cost of these Sessions');
    cleanup();

    uploadsHandler = () =>
      Promise.resolve(answer(500, { error: { code: 'x', message: 'answered 500' } }));
    await renderPage();
    expect(screen.getByRole('alert').textContent).toBe(LOAD_ERROR);
    expect(document.body.textContent ?? '').not.toContain('Estimated cost of these Sessions');
  });

  it('HIST-17: a failed first load replaces the skeleton with the load error', async () => {
    const pending = deferred();
    uploadsHandler = pending.handler;
    render(<HistoryPage />);
    await settle();
    expectSkeleton();
    pending.resolve(answer(500, { error: { code: 'x', message: 'answered 500' } }));
    await settle();
    expect(placeholders()).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).toBe(LOAD_ERROR);
    expectNoTable();
  });
});
