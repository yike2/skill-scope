// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import type { GradingRequest, Runtime } from '../src/api.ts';
import { LATEST_RELEASE_URL } from '../src/install-command.ts';
import { RuntimesPage } from './runtimes-page.tsx';

const navigation = vi.hoisted(() => ({
  router: { replace: (() => {}) as (url: string) => void },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => navigation.router,
  usePathname: () => '/runtimes',
}));

const RUNTIMES_URL = '/api/runtimes';
const REQUESTS_URL = '/api/grading-requests';
const LOGIN_URL = '/login?next=%2Fruntimes';
const HTML = '<img src=x onerror=alert(1)>';
const LOAD_ERROR = 'Could not load the Runtimes. Try again.';
const REVOKE_ERROR = 'Could not revoke the Runtime. Try again.';
const REVOKE_DESCRIPTION =
  'Its token stops working, and a grading run waiting or running on it fails. Evaluation Results it uploaded are kept.';
const NO_RUNTIMES = 'No Runtimes yet. Create one to connect a machine.';
const NO_REQUESTS = 'No grading requests yet.';
const TOKEN = `ssr_${'a'.repeat(43)}`;
const DAEMON = 'skill-scope daemon';
const RECONNECT_DESCRIPTION =
  'Run this on that machine. The daemon connects with the token saved when the machine was connected.';
const LOST_TOKEN =
  "If that machine was connected as another Runtime since, or no longer has this Runtime's token in ~/.skill-scope/config.json, create a new Runtime and revoke this one: its token cannot be shown again.";

const WORK: Runtime = {
  id: 'rt-1',
  name: 'work-laptop',
  online: true,
  createdAt: '2026-12-05T09:00:00.000Z',
  lastUploadAt: '2026-12-10T14:20:00.000Z',
};
const HOME: Runtime = {
  id: 'rt-2',
  name: 'home-desktop',
  online: false,
  createdAt: '2026-12-02T18:30:00.000Z',
  lastUploadAt: null,
};

const NEW_RUNTIME: Runtime = {
  id: 'rt-new',
  name: 'new-laptop',
  online: false,
  createdAt: '2026-12-12T00:00:00.000Z',
  lastUploadAt: null,
};
const OLD_RUNTIME: Runtime = { ...NEW_RUNTIME, id: 'rt-old', name: 'old-laptop' };

function gradingRequest(
  id: string,
  status: GradingRequest['status'],
  runtimeId: string | null,
  extra: Partial<GradingRequest> = {},
): GradingRequest {
  return {
    id,
    runtimeId,
    status,
    options: { model: 'sonnet', days: 7, skipChangedWithinMinutes: 30, limit: 20 },
    createdAt: '2026-12-11T10:00:00.000Z',
    finishedAt: null,
    ...extra,
  };
}

const WAITING = gradingRequest('gr-1', 'waiting', HOME.id);
const RUNNING = gradingRequest('gr-2', 'running', HOME.id, {
  options: { model: 'opus', days: 3, skipChangedWithinMinutes: 0, limit: 5 },
  createdAt: '2026-12-11T09:55:00.000Z',
});
const DONE = gradingRequest('gr-3', 'done', WORK.id, {
  createdAt: '2026-12-10T14:00:00.000Z',
  finishedAt: '2026-12-10T14:20:00.000Z',
  counts: { graded: 12, skipped: 3, failed: 1, uploaded: 15, estimatedCostUsd: 1.84 },
});
const FAILED = gradingRequest('gr-4', 'failed', WORK.id, {
  options: { model: 'haiku', days: 7, skipChangedWithinMinutes: 30, limit: 5 },
  createdAt: '2026-12-09T08:00:00.000Z',
  finishedAt: '2026-12-09T08:00:05.000Z',
  error: 'Another grading run is using this database',
});
const CLOSED = [DONE, FAILED];

type Handler = () => Promise<Response>;

let replace: Mock<(url: string) => void>;
let fetchMock: Mock<typeof fetch>;
let runtimesHandler: Handler;
let requestsHandler: Handler;
let routes: Record<string, Handler>;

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

function failing(status: number): Handler {
  return () =>
    Promise.resolve(answer(status, { error: { code: 'x', message: `answered ${status}` } }));
}

const networkError: Handler = () => Promise.reject(new TypeError('Failed to fetch'));

function deferred(): { handler: Handler; resolve: (response: Response) => void } {
  let resolve: (response: Response) => void = () => {};
  const promise = new Promise<Response>((r) => {
    resolve = r;
  });
  return { handler: () => promise, resolve };
}

/** What the two GETs answer from now on. */
function serve(runtimes: Runtime[], requests: GradingRequest[]): void {
  runtimesHandler = () => Promise.resolve(answer(200, { runtimes }));
  requestsHandler = () => Promise.resolve(answer(200, { requests }));
}

beforeEach(() => {
  replace = vi.fn<(url: string) => void>();
  navigation.router = { replace };
  serve([WORK, HOME], [WAITING, RUNNING, DONE, FAILED]);
  routes = {};
  fetchMock = vi.fn<typeof fetch>((input, init) => {
    const key = `${init?.method ?? 'GET'} ${urlOf(input)}`;
    if (key === `GET ${RUNTIMES_URL}`) return runtimesHandler();
    if (key === `GET ${REQUESTS_URL}`) return requestsHandler();
    const handler = routes[key];
    return handler === undefined ? Promise.resolve(answer(599, null)) : handler();
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'clipboard');
});

// --- Helpers ---

/** Fakes only the interval, so fetch promises, React and Radix still run. */
function fakeInterval(): void {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
}

/** Lets pending promises, effects and one real macrotask run, twice. */
async function settle(): Promise<void> {
  for (let i = 0; i < 2; i++) {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  }
}

async function advance(ms: number): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(ms));
  await settle();
}

function gets(url: string): number {
  return fetchMock.mock.calls.filter(
    ([input, init]) => (init?.method ?? 'GET') === 'GET' && urlOf(input) === url,
  ).length;
}

function expectGets(count: number): void {
  expect(gets(RUNTIMES_URL), 'GET /api/runtimes').toBe(count);
  expect(gets(REQUESTS_URL), 'GET /api/grading-requests').toBe(count);
}

function calls(method: string): string[] {
  return fetchMock.mock.calls
    .filter(([, init]) => init?.method === method)
    .map(([input]) => urlOf(input));
}

async function renderPage(): Promise<ReturnType<typeof render>> {
  const rendered = render(<RuntimesPage />);
  await settle();
  return rendered;
}

function hasButton(row: Element, name: string): boolean {
  return Array.from(row.querySelectorAll('button')).some((b) => b.textContent?.trim() === name);
}

/** Table rows with data cells; by DOM, so a modal dialog's aria-hidden does not hide them. */
function dataRows(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('tr')).filter(
    (row) => row.querySelector('td') !== null,
  );
}

function runtimeRows(): HTMLElement[] {
  return dataRows().filter((row) => hasButton(row, 'Revoke'));
}

function requestRows(): HTMLElement[] {
  return dataRows().filter((row) => !hasButton(row, 'Revoke'));
}

function runtimeNames(): string[] {
  return runtimeRows().map((row) => {
    const found = [WORK, HOME, NEW_RUNTIME, OLD_RUNTIME].find(
      (r) => within(row).queryAllByText(r.name, { exact: true }).length > 0,
    );
    return found?.name ?? row.textContent ?? '';
  });
}

function runtimeRow(name: string): HTMLElement {
  const found = runtimeRows().filter(
    (row) => within(row).queryAllByText(name, { exact: true }).length > 0,
  );
  expect(found, `one Runtime row named ${name}`).toHaveLength(1);
  const [row] = found;
  if (row === undefined) throw new Error(`no Runtime row named ${name}`);
  return row;
}

function requestRow(index: number): HTMLElement {
  const row = requestRows()[index];
  if (row === undefined) throw new Error(`no request row ${index}`);
  return row;
}

function times(row: HTMLElement): (string | null)[] {
  return Array.from(row.querySelectorAll('time')).map((t) => t.getAttribute('dateTime'));
}

/** The cell of a request row under the header with this text. */
function cellUnder(row: HTMLElement, header: string): HTMLElement {
  const headers = Array.from(row.closest('table')?.querySelectorAll('th') ?? []).map(
    (th) => th.textContent,
  );
  const cell = row.querySelectorAll<HTMLElement>('td')[headers.indexOf(header)];
  if (cell === undefined) throw new Error(`no ${header} cell`);
  return cell;
}

/** The Cost cell: the last cell of a request row. */
function costCell(row: HTMLElement): HTMLElement {
  const cells = row.querySelectorAll<HTMLElement>('td');
  const cell = cells[cells.length - 1];
  if (cell === undefined) throw new Error('no cells');
  return cell;
}

/** The dash for no cost: hidden from screen readers, which hear "No cost" instead. */
function expectNoCost(cell: HTMLElement): void {
  expect(within(cell).getByText('No cost', { exact: true }).className).toContain('sr-only');
  const dash = within(cell).getByText('—', { exact: true });
  expect(dash.getAttribute('aria-hidden')).toBe('true');
  expect(dash.className).toContain('text-faint');
  expect(cell.textContent ?? '').not.toContain('$');
}

function startButton(row: HTMLElement): HTMLButtonElement {
  return within(row).getByRole<HTMLButtonElement>('button', { name: 'Start grading' });
}

function openRevoke(name: string): HTMLElement {
  fireEvent.click(within(runtimeRow(name)).getByRole('button', { name: 'Revoke' }));
  return screen.getByRole('alertdialog');
}

function confirmButton(): HTMLButtonElement {
  return within(screen.getByRole('alertdialog')).getByRole<HTMLButtonElement>('button', {
    name: 'Revoke',
  });
}

function reconnectButtons(row: HTMLElement): HTMLElement[] {
  return Array.from(row.querySelectorAll<HTMLElement>('button')).filter(
    (b) => b.textContent?.trim() === 'Reconnect',
  );
}

/** Clicks Reconnect in the row of this name and answers the dialog it opens. */
function openReconnect(name: string): HTMLElement {
  const [button, ...rest] = reconnectButtons(runtimeRow(name));
  expect(rest, `one Reconnect in the ${name} row`).toHaveLength(0);
  if (button === undefined) throw new Error(`no Reconnect in the ${name} row`);
  fireEvent.click(button);
  return screen.getByRole('dialog');
}

/** The nearest ancestor of the button that holds a code element: its block. */
function blockOf(button: HTMLElement): HTMLElement {
  let el = button.parentElement;
  while (el !== null && el.querySelector('code') === null) el = el.parentElement;
  if (el === null) throw new Error('no block holding a code element');
  return el;
}

/** The one aria-live="polite" element in the button's block. */
function copyNoteOf(button: HTMLElement): HTMLElement {
  const found = Array.from(blockOf(button).querySelectorAll<HTMLElement>('[aria-live="polite"]'));
  expect(found, 'one aria-live="polite" element in the block').toHaveLength(1);
  const [el] = found;
  if (el === undefined) throw new Error('no note in the block');
  return el;
}

function liveRegions(scope: HTMLElement): HTMLElement[] {
  return Array.from(scope.querySelectorAll<HTMLElement>('[aria-live="polite"]'));
}

async function closeWithDone(dialog: HTMLElement): Promise<void> {
  fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).toBeNull();
  });
}

function stubClipboard(): Mock<(text: string) => Promise<void>> {
  const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  return writeText;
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

describe('RuntimesPage', () => {
  it('RTPAGE-01: both lists load on mount and only the skeleton shows before they answer', async () => {
    fakeInterval();
    const runtimes = deferred();
    const requests = deferred();
    runtimesHandler = runtimes.handler;
    requestsHandler = requests.handler;
    render(<RuntimesPage />);
    await settle();
    expectGets(1);
    expect(screen.queryAllByRole('heading')).toHaveLength(0);
    expect(screen.queryAllByRole('table')).toHaveLength(0);
    expectSkeleton();
    runtimes.resolve(answer(200, { runtimes: [WORK, HOME] }));
    requests.resolve(answer(200, { requests: CLOSED }));
    await settle();
    expect(screen.getByRole('heading', { level: 1, name: 'Runtimes' })).toBeDefined();
    expect(screen.getByRole('heading', { level: 2, name: 'Runtimes' })).toBeDefined();
    expect(screen.getByRole('heading', { level: 2, name: 'Grading requests' })).toBeDefined();
    expect(placeholders()).toHaveLength(0);
    expectGets(1);
  });

  it('RTPAGE-02: Runtime rows in the order answered with name, badge and times', async () => {
    serve([HOME, WORK], CLOSED);
    await renderPage();
    expect(runtimeNames()).toEqual(['home-desktop', 'work-laptop']);
    const work = runtimeRow('work-laptop');
    expect(within(work).getByText('online', { exact: true })).toBeDefined();
    expect(times(work)).toEqual([WORK.createdAt, WORK.lastUploadAt]);
    const home = runtimeRow('home-desktop');
    expect(within(home).getByText('offline', { exact: true })).toBeDefined();
    expect(times(home)).toEqual([HOME.createdAt]);
    expect(within(home).getByText('Never', { exact: true })).toBeDefined();
    expect(within(work).queryByText('Never', { exact: true })).toBeNull();
  });

  it('RTPAGE-03: Start grading is enabled only on the online row; each row has Revoke', async () => {
    serve([WORK, HOME], CLOSED);
    await renderPage();
    expect(startButton(runtimeRow('work-laptop')).disabled).toBe(false);
    expect(startButton(runtimeRow('home-desktop')).disabled).toBe(true);
    for (const name of ['work-laptop', 'home-desktop']) {
      expect(within(runtimeRow(name)).getAllByRole('button', { name: 'Revoke' })).toHaveLength(1);
    }
  });

  it('RTPAGE-04: a name and an error holding HTML show as text; a model holding HTML is not shown', async () => {
    const htmlRuntime = { ...WORK, name: HTML };
    serve(
      [htmlRuntime],
      [
        gradingRequest('gr-html-1', 'failed', WORK.id, { error: HTML }),
        gradingRequest('gr-html-2', 'done', WORK.id, {
          options: { model: '<b>model</b>', days: 7, skipChangedWithinMinutes: 30, limit: 20 },
          counts: { graded: 1, skipped: 0, failed: 0, uploaded: 1, estimatedCostUsd: 0.5 },
        }),
      ],
    );
    await renderPage();
    expect(runtimeRow(HTML)).toBeDefined();
    expect(requestRow(0).textContent ?? '').toContain(HTML);
    expect(requestRow(1).textContent ?? '').toContain(HTML);
    expect(requestRow(1).querySelector('b')).toBeNull();
    expect(requestRow(1).textContent ?? '').not.toContain('model');
    expect(document.querySelector('img')).toBeNull();
  });

  it('RTPAGE-05: a 100-character name with no spaces sits in a break-all element', async () => {
    const long = 'a'.repeat(100);
    serve([{ ...WORK, name: long }], CLOSED);
    await renderPage();
    const [shown] = within(runtimeRow(long)).getAllByText(long, { exact: true });
    if (shown === undefined) throw new Error('name not shown');
    expect(shown.closest('.break-all')).not.toBeNull();
  });

  it('RTPAGE-06: request rows show status, result and the Runtime name, and no options', async () => {
    serve([WORK, HOME], [WAITING, RUNNING, DONE, FAILED]);
    await renderPage();
    expect(requestRows()).toHaveLength(4);
    const [waiting, running, done, failed] = [0, 1, 2, 3].map(requestRow) as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];
    expect(within(waiting).getByText('waiting', { exact: true })).toBeDefined();
    expect(within(running).getByText('running', { exact: true })).toBeDefined();
    expect(within(done).getByText('done', { exact: true })).toBeDefined();
    expect(within(failed).getByText('failed', { exact: true })).toBeDefined();
    expect(done.textContent ?? '').toContain('12 graded, 3 skipped, 1 failed, 15 uploaded');
    expect(failed.textContent ?? '').toContain('Another grading run is using this database');
    expect(within(waiting).getByText('None yet')).toBeDefined();
    expect(within(running).getByText('None yet')).toBeDefined();
    for (const row of requestRows()) {
      for (const option of ['skip changed within', ' days', 'limit ', 'sonnet', 'opus']) {
        expect(row.textContent ?? '', option).not.toContain(option);
      }
    }
    expect(waiting.textContent ?? '').toContain('home-desktop');
    expect(done.textContent ?? '').toContain('work-laptop');
    expect(done.textContent ?? '').not.toContain('home-desktop');
  });

  it('RTPAGE-07: a revoked or unknown Runtime shows as Revoked Runtime', async () => {
    serve(
      [WORK],
      [
        gradingRequest('gr-null', 'failed', null, { error: 'Runtime revoked' }),
        gradingRequest('gr-gone', 'done', 'rt-gone', {
          counts: { graded: 1, skipped: 0, failed: 0, uploaded: 1, estimatedCostUsd: 0.5 },
        }),
      ],
    );
    await renderPage();
    expect(requestRows()).toHaveLength(2);
    for (const row of requestRows()) {
      expect(row.textContent ?? '').toContain('Revoked Runtime');
      expect(row.textContent ?? '').not.toContain('work-laptop');
    }
  });

  it('RTPAGE-08: empty lists show both empty-state lines and the create button', async () => {
    serve([], []);
    await renderPage();
    expect(screen.getByText(NO_RUNTIMES)).toBeDefined();
    expect(screen.getByText(NO_REQUESTS)).toBeDefined();
    expect(dataRows()).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Create Runtime' })).toBeDefined();
  });

  it.each([
    ['empty lists', [], []],
    ['only done and failed requests', [WORK, HOME], CLOSED],
    ['one waiting request', [WORK, HOME], [WAITING, DONE]],
    ['one running request', [WORK, HOME], [RUNNING, DONE]],
  ] as [string, Runtime[], GradingRequest[]][])(
    'RTPAGE-09: with %s it polls every 3 s',
    async (_what, runtimes, requests) => {
      fakeInterval();
      serve(runtimes, requests);
      await renderPage();
      expectGets(1);
      await advance(2999);
      expectGets(1);
      await advance(1);
      expectGets(2);
      await advance(3000);
      expectGets(3);
    },
  );

  it('RTPAGE-12: unmounting stops polling', async () => {
    fakeInterval();
    serve([WORK, HOME], [WAITING]);
    const { unmount } = await renderPage();
    unmount();
    await advance(10_000);
    expectGets(1);
  });

  it.each([
    ['a 500', failing(500)],
    ['a network error', networkError],
  ])('RTPAGE-13: a failed poll keeps the lists and keeps polling: %s', async (_what, failure) => {
    fakeInterval();
    serve([WORK, HOME], [WAITING, DONE]);
    await renderPage();
    runtimesHandler = failure;
    await advance(3000);
    expectGets(2);
    expect(screen.getByRole('alert').textContent).toBe(LOAD_ERROR);
    expect(runtimeNames()).toEqual(['work-laptop', 'home-desktop']);
    expect(requestRows()).toHaveLength(2);
    serve([WORK, HOME], [WAITING, DONE]);
    await advance(3000);
    expectGets(3);
  });

  it('RTPAGE-14: an older answer arriving after a newer one is dropped', async () => {
    fakeInterval();
    routes['POST /api/runtimes'] = () =>
      Promise.resolve(answer(201, { runtime: NEW_RUNTIME, token: TOKEN }));
    serve([WORK], [WAITING]);
    await renderPage();
    const heldRuntimes = deferred();
    const heldRequests = deferred();
    runtimesHandler = heldRuntimes.handler;
    requestsHandler = heldRequests.handler;
    await advance(3000);
    expectGets(2);
    serve([NEW_RUNTIME, WORK], [WAITING]);
    fireEvent.click(screen.getByRole('button', { name: 'Create Runtime' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'new-laptop' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await settle();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Done' }));
    await settle();
    expectGets(3);
    expect(runtimeNames()).toEqual(['new-laptop', 'work-laptop']);
    heldRuntimes.resolve(answer(200, { runtimes: [OLD_RUNTIME] }));
    heldRequests.resolve(answer(200, { requests: [WAITING] }));
    await settle();
    expect(runtimeNames()).toEqual(['new-laptop', 'work-laptop']);
    expect(screen.queryAllByText('old-laptop')).toHaveLength(0);
  });

  it('RTPAGE-15: an open grading dialog keeps its input across a poll', async () => {
    fakeInterval();
    serve([WORK, HOME], [WAITING]);
    await renderPage();
    fireEvent.click(startButton(runtimeRow('work-laptop')));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Model'), { target: { value: 'other' } });
    fireEvent.change(within(dialog).getByLabelText('Model name'), {
      target: { value: 'claude-sonnet-4-5' },
    });
    await advance(3000);
    expectGets(2);
    const still = screen.getByRole('dialog');
    expect(within(still).getByLabelText<HTMLInputElement>('Model name').value).toBe(
      'claude-sonnet-4-5',
    );
  });

  it.each([
    ['/api/runtimes', 'runtimes'],
    ['/api/grading-requests', 'requests'],
  ] as const)('RTPAGE-16: a 401 from %s on the first load goes to login', async (_url, which) => {
    if (which === 'runtimes') runtimesHandler = failing(401);
    else requestsHandler = failing(401);
    await renderPage();
    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith(LOGIN_URL);
    });
  });

  it('RTPAGE-17: a 401 on a poll goes to login', async () => {
    fakeInterval();
    serve([WORK, HOME], [WAITING]);
    await renderPage();
    expect(replace).not.toHaveBeenCalled();
    requestsHandler = failing(401);
    await advance(3000);
    expect(replace).toHaveBeenCalledWith(LOGIN_URL);
  });

  it.each([
    ['/api/runtimes answers 500', 'runtimes'],
    ['/api/grading-requests answers 500', 'requests'],
    ['fetch rejects', 'network'],
  ] as const)(
    'RTPAGE-18: a failed first load shows the alert and no table: %s',
    async (_what, kind) => {
      if (kind === 'runtimes') runtimesHandler = failing(500);
      if (kind === 'requests') requestsHandler = failing(500);
      if (kind === 'network') {
        runtimesHandler = networkError;
        requestsHandler = networkError;
      }
      await renderPage();
      expect(screen.getByRole('alert').textContent).toBe(LOAD_ERROR);
      expect(screen.queryAllByRole('table')).toHaveLength(0);
      expect(screen.queryByText(NO_RUNTIMES)).toBeNull();
      expect(replace).not.toHaveBeenCalled();
    },
  );

  it('RTPAGE-19: Revoke asks first, names the Runtime as text, and Cancel sends nothing', async () => {
    for (const name of ['work-laptop', HTML]) {
      serve([{ ...WORK, name }, HOME], CLOSED);
      await renderPage();
      const confirm = openRevoke(name);
      expect(within(confirm).getByRole('heading', { name: `Revoke ${name}?` })).toBeDefined();
      expect(within(confirm).getByText(REVOKE_DESCRIPTION)).toBeDefined();
      expect(document.querySelector('img')).toBeNull();
      fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).toBeNull();
      });
      expect(calls('DELETE')).toEqual([]);
      cleanup();
    }
  });

  it('RTPAGE-33: Cancel gives focus back to the Revoke button', async () => {
    serve([WORK, HOME], CLOSED);
    await renderPage();
    const trigger = within(runtimeRow('work-laptop')).getByRole('button', { name: 'Revoke' });
    trigger.focus();
    const confirm = openRevoke('work-laptop');
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(document.activeElement).toBe(trigger);
  });

  it('RTPAGE-20: confirming sends the DELETE, waits with the button disabled, then 204 closes and reloads', async () => {
    fakeInterval();
    const slashed = { ...WORK, id: 'rt/9', name: 'slash-laptop' };
    const pending = deferred();
    routes['DELETE /api/runtimes/rt%2F9'] = pending.handler;
    serve([slashed, HOME], CLOSED);
    await renderPage();
    openRevoke('slash-laptop');
    fireEvent.click(confirmButton());
    await settle();
    expect(calls('DELETE')).toEqual(['/api/runtimes/rt%2F9']);
    expect(screen.queryByRole('alertdialog')).not.toBeNull();
    expect(confirmButton().disabled).toBe(true);
    serve([HOME], CLOSED);
    pending.resolve(answer(204, null));
    await settle();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expectGets(2);
    expect(runtimeNames()).toEqual(['home-desktop']);
  });

  it('RTPAGE-21: a 404 to the revoke also closes and reloads', async () => {
    fakeInterval();
    routes['DELETE /api/runtimes/rt-1'] = failing(404);
    serve([WORK, HOME], CLOSED);
    await renderPage();
    openRevoke('work-laptop');
    fireEvent.click(confirmButton());
    await settle();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expectGets(2);
  });

  it.each([
    ['a 500', failing(500)],
    ['a network error', networkError],
  ])(
    'RTPAGE-22: a failed revoke keeps the dialog open with a message: %s',
    async (_what, failure) => {
      fakeInterval();
      routes['DELETE /api/runtimes/rt-1'] = failure;
      serve([WORK, HOME], CLOSED);
      await renderPage();
      openRevoke('work-laptop');
      fireEvent.click(confirmButton());
      await settle();
      const confirm = screen.getByRole('alertdialog');
      expect(within(confirm).getByRole('alert').textContent).toBe(REVOKE_ERROR);
      expectGets(1);
    },
  );

  it('RTPAGE-23: a 401 to the revoke goes to login', async () => {
    routes['DELETE /api/runtimes/rt-1'] = failing(401);
    serve([WORK, HOME], CLOSED);
    await renderPage();
    openRevoke('work-laptop');
    fireEvent.click(confirmButton());
    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith(LOGIN_URL);
    });
  });

  it('RTPAGE-24: after a start, both lists reload once and the new request shows', async () => {
    fakeInterval();
    const started = gradingRequest('gr-new', 'waiting', WORK.id, {
      options: { model: 'sonnet', days: 2, skipChangedWithinMinutes: 30, limit: 20 },
      createdAt: '2026-12-12T00:00:00.000Z',
    });
    routes['POST /api/runtimes/rt-1/grading-requests'] = () =>
      Promise.resolve(answer(202, { request: started }));
    serve([WORK, HOME], CLOSED);
    await renderPage();
    fireEvent.click(startButton(runtimeRow('work-laptop')));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Model'), { target: { value: 'sonnet' } });
    serve([WORK, HOME], [started, ...CLOSED]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start' }));
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expectGets(2);
    expect(requestRows()).toHaveLength(3);
    expect(within(requestRow(0)).getByText('waiting', { exact: true })).toBeDefined();
    expect(requestRow(0).textContent ?? '').toContain('work-laptop');
    expect(times(requestRow(0))).toEqual([started.createdAt]);
  });

  it('RTPAGE-25: after a create, both lists reload once and the new Runtime shows', async () => {
    fakeInterval();
    routes['POST /api/runtimes'] = () =>
      Promise.resolve(answer(201, { runtime: NEW_RUNTIME, token: TOKEN }));
    serve([WORK, HOME], CLOSED);
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Create Runtime' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'new-laptop' } });
    serve([NEW_RUNTIME, WORK, HOME], CLOSED);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await settle();
    expect(within(screen.getByRole('dialog')).getByText(TOKEN)).toBeDefined();
    expectGets(2);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Done' }));
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(runtimeNames()).toEqual(['new-laptop', 'work-laptop', 'home-desktop']);
    expectGets(2);
  });

  it('RTPAGE-26: a done request shows its counts in Result and its estimated cost in Cost', async () => {
    serve([WORK, HOME], [WAITING, RUNNING, DONE, FAILED]);
    await renderPage();
    const result = within(cellUnder(requestRow(2), 'Result')).getByText(
      '12 graded, 3 skipped, 1 failed, 15 uploaded',
      { exact: true },
    );
    expect(result.className).toContain('tabular-nums');
    const cost = within(costCell(requestRow(2))).getByText('$1.84', { exact: true });
    expect(cost.className).toContain('tabular-nums');
  });

  it('RTPAGE-27: a done request without an estimated cost shows its counts and no cost', async () => {
    const doneWithoutCost = gradingRequest('gr-5', 'done', WORK.id, {
      createdAt: '2026-12-10T14:00:00.000Z',
      finishedAt: '2026-12-10T14:20:00.000Z',
      counts: { graded: 1, skipped: 0, failed: 0, uploaded: 1 },
    });
    serve([WORK, HOME], [WAITING, RUNNING, doneWithoutCost, FAILED]);
    await renderPage();
    expect(requestRows()).toHaveLength(4);
    const result = within(requestRow(2)).getByText('1 graded, 0 skipped, 0 failed, 1 uploaded', {
      exact: true,
    });
    expect(result.className).toContain('tabular-nums');
    expect(document.body.textContent).not.toContain('estimated cost');
    expectNoCost(costCell(requestRow(2)));
    expect(requestRow(2).textContent ?? '').not.toContain('$');
    expect(
      within(requestRow(3)).getByText('Another grading run is using this database', {
        exact: true,
      }),
    ).toBeTruthy();
  });

  it('RTPAGE-28: with no open request, a poll shows a Runtime coming online, a new one and a revoked one gone; a later poll shows it offline again', async () => {
    fakeInterval();
    serve([WORK, HOME, OLD_RUNTIME], CLOSED);
    await renderPage();
    expect(within(runtimeRow('home-desktop')).getByText('offline', { exact: true })).toBeDefined();
    expect(startButton(runtimeRow('home-desktop')).disabled).toBe(true);
    serve([NEW_RUNTIME, WORK, { ...HOME, online: true }], CLOSED);
    await advance(3000);
    expect(within(runtimeRow('home-desktop')).getByText('online', { exact: true })).toBeDefined();
    expect(startButton(runtimeRow('home-desktop')).disabled).toBe(false);
    expect(runtimeNames()).toEqual(['new-laptop', 'work-laptop', 'home-desktop']);
    expect(screen.queryAllByText('old-laptop')).toHaveLength(0);
    expect(requestRows()).toHaveLength(2);
    serve([NEW_RUNTIME, WORK, HOME], CLOSED);
    await advance(3000);
    expect(within(runtimeRow('home-desktop')).getByText('offline', { exact: true })).toBeDefined();
    expect(startButton(runtimeRow('home-desktop')).disabled).toBe(true);
  });

  it('RTPAGE-29: a failed first load is tried again at the next tick', async () => {
    fakeInterval();
    requestsHandler = failing(500);
    await renderPage();
    expect(screen.getByRole('alert').textContent).toBe(LOAD_ERROR);
    expect(screen.queryAllByRole('table')).toHaveLength(0);
    serve([WORK, HOME], CLOSED);
    await advance(2999);
    expectGets(1);
    await advance(1);
    expectGets(2);
    expect(runtimeNames()).toEqual(['work-laptop', 'home-desktop']);
    expect(requestRows()).toHaveLength(2);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(replace).not.toHaveBeenCalled();
  });

  it('RTPAGE-30: a tick while the last poll is in flight sends no GET', async () => {
    fakeInterval();
    let runtimes = deferred();
    let requests = deferred();
    runtimesHandler = runtimes.handler;
    requestsHandler = requests.handler;
    await renderPage();
    expectGets(1);
    await advance(3000);
    await advance(3000);
    expectGets(1);
    runtimes.resolve(answer(200, { runtimes: [WORK, HOME] }));
    requests.resolve(answer(200, { requests: CLOSED }));
    await settle();
    expect(runtimeNames()).toEqual(['work-laptop', 'home-desktop']);
    expect(requestRows()).toHaveLength(2);
    runtimes = deferred();
    requests = deferred();
    runtimesHandler = runtimes.handler;
    requestsHandler = requests.handler;
    await advance(3000);
    expectGets(2);
    await advance(3000);
    expectGets(2);
    runtimes.resolve(answer(200, { runtimes: [WORK, HOME] }));
    requests.resolve(answer(200, { requests: CLOSED }));
    await settle();
    await advance(3000);
    expectGets(3);
  });

  it('RTPAGE-31: under React Strict Mode the first load shows and one timer polls', async () => {
    fakeInterval();
    serve([WORK, HOME], CLOSED);
    render(
      <StrictMode>
        <RuntimesPage />
      </StrictMode>,
    );
    await settle();
    expect(runtimeNames()).toEqual(['work-laptop', 'home-desktop']);
    expect(requestRows()).toHaveLength(2);
    const n = gets(RUNTIMES_URL);
    expect(gets(REQUESTS_URL)).toBe(n);
    await advance(3000);
    expectGets(n + 1);
  });

  it('RTPAGE-32: a failed first load replaces the skeleton with the alert, and a later poll does not bring it back', async () => {
    fakeInterval();
    let runtimes = deferred();
    let requests = deferred();
    runtimesHandler = runtimes.handler;
    requestsHandler = requests.handler;
    render(<RuntimesPage />);
    await settle();
    expectSkeleton();
    runtimes.resolve(answer(500, { error: { code: 'x', message: 'answered 500' } }));
    requests.resolve(answer(200, { requests: CLOSED }));
    await settle();
    expect(placeholders()).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).toBe(LOAD_ERROR);
    expect(screen.queryAllByRole('table')).toHaveLength(0);
    runtimes = deferred();
    requests = deferred();
    runtimesHandler = runtimes.handler;
    requestsHandler = requests.handler;
    await advance(3000);
    expectGets(2);
    expect(placeholders()).toHaveLength(0);
  });

  it('RTPAGE-33: Reconnect shows on offline rows only, first in the action row', async () => {
    serve([WORK, HOME, NEW_RUNTIME], CLOSED);
    await renderPage();
    expect(reconnectButtons(runtimeRow('work-laptop'))).toHaveLength(0);
    for (const name of ['home-desktop', 'new-laptop']) {
      expect(reconnectButtons(runtimeRow(name)), name).toHaveLength(1);
    }
    expect(screen.getAllByRole('button', { name: 'Reconnect' })).toHaveLength(2);
    const row = runtimeRow('home-desktop');
    const actions = ['Reconnect', 'Start grading', 'Revoke'].map((name) =>
      within(row).getByRole('button', { name }),
    );
    expect(Array.from(row.querySelectorAll('button')).map((b) => b.textContent?.trim())).toEqual([
      'Reconnect',
      'Start grading',
      'Revoke',
    ]);
    const wrapper = actions[0]?.parentElement;
    expect(wrapper, 'the actions wrapper').toBeDefined();
    for (const button of actions) expect(button.parentElement).toBe(wrapper);
  });

  it('RTPAGE-34: the dialog names the Runtime as text, shows the daemon command and sends nothing', async () => {
    fakeInterval();
    const writeText = stubClipboard();
    serve([WORK, { ...HOME, name: HTML }], CLOSED);
    await renderPage();
    const dialog = openReconnect(HTML);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(within(dialog).getByRole('heading').textContent).toBe(`Reconnect ${HTML}`);
    expect(document.querySelector('img')).toBeNull();
    expect(within(dialog).getByText(RECONNECT_DESCRIPTION, { exact: true })).toBeDefined();
    const codes = Array.from(dialog.querySelectorAll('code'));
    expect(codes.map((c) => c.textContent)).toEqual([DAEMON]);
    const copy = within(dialog).getByRole('button', { name: 'Copy daemon command' });
    expect(blockOf(copy).querySelector('code')?.textContent).toBe(DAEMON);
    fireEvent.click(copy);
    await waitFor(() => {
      expect(copyNoteOf(copy).textContent).toBe('Copied.');
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(DAEMON);
    expect(within(dialog).getByText(LOST_TOKEN, { exact: true })).toBeDefined();
    expect(dialog.textContent ?? '').not.toContain('ssr_');
    expect(dialog.textContent ?? '').not.toContain(TOKEN);
    await closeWithDone(dialog);
    expect(calls('POST')).toEqual([]);
    expect(calls('DELETE')).toEqual([]);
    expectGets(1);
  });

  it('RTPAGE-35: a poll turning the Runtime online keeps the dialog open and says so, an offline poll clears it; the trigger is gone after close', async () => {
    fakeInterval();
    stubClipboard();
    serve([WORK, HOME], CLOSED);
    await renderPage();
    const dialog = openReconnect('home-desktop');
    const regions = liveRegions(dialog);
    expect(regions, 'the copy note and the online note').toHaveLength(2);
    for (const region of regions) expect(region.textContent).toBe('');
    expect(dialog.textContent ?? '').not.toContain('is online.');
    serve([WORK, { ...HOME, online: true }], CLOSED);
    await advance(3000);
    expectGets(2);
    const still = screen.getByRole('dialog');
    const online = within(still).getByText('home-desktop is online.', { exact: true });
    expect(online.closest('[aria-live="polite"]'), 'inside a live region').not.toBeNull();
    const copy = within(still).getByRole('button', { name: 'Copy daemon command' });
    expect(copyNoteOf(copy).textContent).toBe('');
    expect(blockOf(copy).contains(online), 'not the copy note').toBe(false);
    serve([WORK, HOME], CLOSED);
    await advance(3000);
    expectGets(3);
    const offline = screen.getByRole('dialog');
    const cleared = liveRegions(offline);
    expect(cleared, 'the copy note and the online note').toHaveLength(2);
    for (const region of cleared) expect(region.textContent).toBe('');
    expect(offline.textContent ?? '').not.toContain('is online.');
    serve([WORK, { ...HOME, online: true }], CLOSED);
    await advance(3000);
    expectGets(4);
    const again = screen.getByRole('dialog');
    expect(within(again).getByText('home-desktop is online.', { exact: true })).toBeDefined();
    await closeWithDone(again);
    const row = runtimeRow('home-desktop');
    expect(reconnectButtons(row)).toHaveLength(0);
    expect(startButton(row).disabled).toBe(false);
  });

  it('RTPAGE-36: a poll that keeps the Runtime offline leaves the note empty', async () => {
    fakeInterval();
    serve([WORK, HOME], CLOSED);
    await renderPage();
    openReconnect('home-desktop');
    await advance(3000);
    expectGets(2);
    const still = screen.getByRole('dialog');
    const regions = liveRegions(still);
    expect(regions, 'the copy note and the online note').toHaveLength(2);
    for (const region of regions) expect(region.textContent).toBe('');
    expect(still.textContent ?? '').not.toContain('is online.');
    expect(within(still).getByRole('heading').textContent).toBe('Reconnect home-desktop');
  });

  it('RTPAGE-37: with the dialog closed, Reconnect follows the polls', async () => {
    fakeInterval();
    serve([WORK, HOME], CLOSED);
    await renderPage();
    expect(reconnectButtons(runtimeRow('home-desktop'))).toHaveLength(1);
    serve([WORK, { ...HOME, online: true }], CLOSED);
    await advance(3000);
    expect(reconnectButtons(runtimeRow('home-desktop'))).toHaveLength(0);
    expect(screen.queryByRole('dialog')).toBeNull();
    serve([WORK, HOME], CLOSED);
    await advance(3000);
    expect(reconnectButtons(runtimeRow('home-desktop'))).toHaveLength(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // --- The default model and the update hint ---

  const HINT = 'If this keeps failing, update the CLI on that machine to the latest release.';

  /** Elements whose own text, with their descendants, is exactly the hint. */
  function hintsIn(scope: HTMLElement): HTMLElement[] {
    return Array.from(scope.querySelectorAll<HTMLElement>('*')).filter(
      (el) =>
        el.textContent === HINT && Array.from(el.children).every((c) => c.textContent !== HINT),
    );
  }

  function releaseLinks(scope: ParentNode): HTMLAnchorElement[] {
    return Array.from(scope.querySelectorAll<HTMLAnchorElement>('a')).filter(
      (a) => a.textContent === 'the latest release',
    );
  }

  it.each(['Invalid grading options', 'Runtime disconnected'])(
    'RTPAGE-39: a failed request (%s) shows its error, then the update hint linking to the latest release',
    async (error) => {
      serve([WORK], [gradingRequest('gr-failed', 'failed', WORK.id, { error })]);
      await renderPage();
      const row = requestRow(0);
      const shown = within(row).getByText(error, { exact: true });
      const [hint, ...more] = hintsIn(row);
      expect(more).toHaveLength(0);
      if (hint === undefined) throw new Error('no update hint');
      expect(hint.className).toContain('text-muted-foreground');
      expect(shown.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
      const [link, ...otherLinks] = releaseLinks(hint);
      expect(otherLinks).toHaveLength(0);
      if (link === undefined) throw new Error('no link to the latest release');
      expect(link.getAttribute('href')).toBe(LATEST_RELEASE_URL);
      expect(link.getAttribute('href')).not.toBe('');
      expect(link.getAttribute('rel')).toBe('noreferrer');
      expect(link.hasAttribute('target')).toBe(false);
    },
  );

  it('RTPAGE-40: only failed requests show the hint; waiting, running and done do not', async () => {
    serve([WORK, HOME], [WAITING, RUNNING, DONE, FAILED]);
    await renderPage();
    const [waiting, running, done, failed] = [0, 1, 2, 3].map(requestRow) as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];
    expect(hintsIn(failed)).toHaveLength(1);
    for (const row of [waiting, running, done]) {
      expect(hintsIn(row)).toHaveLength(0);
      expect(row.textContent ?? '').not.toContain('If this keeps failing');
    }
    expect(releaseLinks(document)).toHaveLength(1);
  });

  it('RTPAGE-41: an error holding HTML stays text, followed by the hint', async () => {
    serve([WORK], [gradingRequest('gr-html', 'failed', WORK.id, { error: HTML })]);
    await renderPage();
    const row = requestRow(0);
    expect(within(row).getByText(HTML, { exact: true })).toBeDefined();
    expect(hintsIn(row)).toHaveLength(1);
    expect(document.querySelector('img')).toBeNull();
  });
  it('RTPAGE-42: a running request with progress shows a Grading progress bar and 1 of 2 Sessions', async () => {
    const running = { ...RUNNING, progress: { done: 1, total: 2 } };
    serve([WORK, HOME], [WAITING, running, DONE]);
    await renderPage();
    const row = requestRow(1);
    const bar = within(row).getByRole('progressbar', { name: 'Grading progress' });
    expect(bar.getAttribute('aria-valuenow')).toBe('1');
    expect(bar.getAttribute('aria-valuemax')).toBe('2');
    const text = within(row).getByText('1 of 2 Sessions', { exact: true });
    expect(text.className).toContain('tabular-nums');
    expect(within(row).queryByText('None yet')).toBeNull();
  });

  it('RTPAGE-43: progress of 0 of 1 is singular', async () => {
    serve([WORK, HOME], [{ ...RUNNING, progress: { done: 0, total: 1 } }]);
    await renderPage();
    const row = requestRow(0);
    const bar = within(row).getByRole('progressbar', { name: 'Grading progress' });
    expect(bar.getAttribute('aria-valuenow')).toBe('0');
    expect(bar.getAttribute('aria-valuemax')).toBe('1');
    expect(within(row).getByText('0 of 1 Session', { exact: true })).toBeDefined();
  });

  it('RTPAGE-44: a poll moves the bar, and a poll to done replaces it with the counts', async () => {
    fakeInterval();
    serve([WORK, HOME], [{ ...RUNNING, progress: { done: 1, total: 2 } }]);
    await renderPage();
    expect(within(requestRow(0)).getByText('1 of 2 Sessions', { exact: true })).toBeDefined();

    serve([WORK, HOME], [{ ...RUNNING, progress: { done: 2, total: 2 } }]);
    await advance(3000);
    const bar = within(requestRow(0)).getByRole('progressbar', { name: 'Grading progress' });
    expect(bar.getAttribute('aria-valuenow')).toBe('2');
    expect(within(requestRow(0)).getByText('2 of 2 Sessions', { exact: true })).toBeDefined();

    const done = gradingRequest(RUNNING.id, 'done', HOME.id, {
      options: RUNNING.options,
      createdAt: RUNNING.createdAt,
      finishedAt: '2026-12-11T10:05:00.000Z',
      counts: { graded: 2, skipped: 0, failed: 0, uploaded: 2 },
    });
    serve([WORK, HOME], [done]);
    await advance(3000);
    expect(
      within(requestRow(0)).getByText('2 graded, 0 skipped, 0 failed, 2 uploaded', {
        exact: true,
      }),
    ).toBeDefined();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(document.body.textContent).not.toContain('of 2 Sessions');
  });

  it('RTPAGE-45: only a running request with progress shows the bar', async () => {
    const progress = { done: 1, total: 2 };
    serve(
      [WORK, HOME],
      [
        { ...RUNNING, progress },
        gradingRequest('gr-6', 'running', WORK.id),
        { ...WAITING, progress },
        { ...DONE, progress },
        { ...FAILED, progress },
      ],
    );
    await renderPage();
    const bars = screen.getAllByRole('progressbar');
    expect(bars).toHaveLength(1);
    expect(requestRow(0).contains(bars[0] ?? null)).toBe(true);
    expect(within(requestRow(1)).getByText('None yet')).toBeDefined();
    for (const index of [1, 2, 3, 4]) {
      expect(requestRow(index).textContent ?? '').not.toContain('of 2 Session');
    }
  });

  it('RTPAGE-46: long counts wrap instead of overflowing', async () => {
    serve([WORK, HOME], [{ ...RUNNING, progress: { done: 123456789012, total: 999999999999 } }]);
    await renderPage();
    const text = within(requestRow(0)).getByText('123456789012 of 999999999999 Sessions', {
      exact: true,
    });
    for (const name of ['min-w-0', 'break-words', 'tabular-nums']) {
      expect(text.classList.contains(name), name).toBe(true);
    }
    expect(text.closest('.flex-wrap')).not.toBeNull();
  });

  it('RTPAGE-47: the request header is Started, Runtime, Status, Result, Cost; no row shows options, also without a model', async () => {
    const noModel = gradingRequest('gr-default', 'waiting', HOME.id, {
      options: { days: 7, skipChangedWithinMinutes: 30, limit: 20 },
    });
    serve([WORK, HOME], [noModel]);
    await renderPage();
    const table = requestRow(0).closest('table');
    if (table === null) throw new Error('no request table');
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((th) => th.textContent),
    ).toEqual(['Started', 'Runtime', 'Status', 'Result', 'Cost']);
    // Filtered out: a request without a model shows no options and no default.
    for (const option of ['default', '7 days', 'skip changed within', 'limit 20']) {
      expect(requestRow(0).textContent ?? '', option).not.toContain(option);
    }
  });

  it('RTPAGE-48: a done request with a cost shows it in the Cost cell; a cost of 0 shows $0.00', async () => {
    const free = gradingRequest('gr-free', 'done', WORK.id, {
      finishedAt: '2026-12-11T10:05:00.000Z',
      counts: { graded: 1, skipped: 0, failed: 0, uploaded: 1, estimatedCostUsd: 0 },
    });
    serve([WORK, HOME], [DONE, free]);
    await renderPage();
    for (const [index, cost] of [
      [0, '$1.84'],
      [1, '$0.00'],
    ] as const) {
      const row = requestRow(index);
      const shown = within(costCell(row)).getByText(cost, { exact: true });
      expect(shown.className, cost).toContain('tabular-nums');
      const result = cellUnder(row, 'Result').textContent ?? '';
      expect(result, cost).not.toContain('$');
      expect(result, cost).not.toContain('estimated cost');
    }
  });

  it('RTPAGE-49: every request without a cost shows the dash with No cost', async () => {
    const requests = [
      WAITING,
      RUNNING,
      { ...RUNNING, id: 'gr-progress', progress: { done: 1, total: 2 } },
      FAILED,
      gradingRequest('gr-no-cost', 'done', WORK.id, {
        counts: { graded: 1, skipped: 0, failed: 0, uploaded: 1 },
      }),
      gradingRequest('gr-no-counts', 'done', WORK.id),
      // Filtered out: a failed request carrying a cost still has none to show.
      gradingRequest('gr-failed-cost', 'failed', WORK.id, {
        error: 'Runtime disconnected',
        counts: { graded: 1, skipped: 0, failed: 0, uploaded: 0, estimatedCostUsd: 0.5 },
      }),
    ];
    serve([WORK, HOME], requests);
    await renderPage();
    expect(requestRows()).toHaveLength(requests.length);
    for (const row of requestRows()) {
      expectNoCost(costCell(row));
      expect(row.textContent ?? '').not.toContain('$0.50');
    }
    expect(within(requestRow(0)).getByText('None yet')).toBeDefined();
    expect(within(requestRow(0)).getByText('No cost')).toBeDefined();
  });

  it('RTPAGE-50: each Cost cell has the mobile label Cost and is right-aligned from md', async () => {
    serve([WORK, HOME], [WAITING, DONE]);
    await renderPage();
    const table = requestRow(0).closest('table');
    if (table === null) throw new Error('no request table');
    const header = within(table).getByRole('columnheader', { name: 'Cost' });
    expect(header.className).toContain('md:text-right');
    for (const row of requestRows()) {
      const cell = costCell(row);
      expect(within(cell).getByText('Cost').className).toContain('md:hidden');
      expect(cell.className).toContain('md:text-right');
    }
  });
});
