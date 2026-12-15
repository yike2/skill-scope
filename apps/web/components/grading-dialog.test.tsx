// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import type { GradingRequest, Runtime } from '../src/api.ts';
import { GradingDialog } from './grading-dialog.tsx';

const navigation = vi.hoisted(() => ({
  router: { replace: (() => {}) as (url: string) => void },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => navigation.router,
}));

const ONLINE: Runtime = {
  id: 'rt/1',
  name: 'work-laptop',
  online: true,
  createdAt: '2026-12-05T09:00:00.000Z',
  lastUploadAt: '2026-12-10T14:20:00.000Z',
};
const START_URL = '/api/runtimes/rt%2F1/grading-requests';
const LOGIN_URL = '/login?next=%2Fruntimes';
const HTML = '<img src=x onerror=alert(1)>';
const ERROR = 'Something went wrong. Try again.';
const OFFLINE_MESSAGE = 'This Runtime is offline. Start its daemon, then try again.';
const IN_PROGRESS_MESSAGE =
  'This Runtime already has a grading run waiting or running. Wait for it to finish.';
const SKIP_LABEL = 'Skip Sessions changed within (minutes)';

type Handler = () => Promise<Response>;

let replace: Mock<(url: string) => void>;
let onStarted: Mock<() => void>;
let fetchMock: Mock<typeof fetch>;
let startHandler: Handler;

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

function failing(status: number, code = 'x', message = `answered ${status}`): Handler {
  return () => Promise.resolve(answer(status, { error: { code, message } }));
}

const networkError: Handler = () => Promise.reject(new TypeError('Failed to fetch'));

function started(): Handler {
  const request: GradingRequest = {
    id: 'gr-new',
    runtimeId: ONLINE.id,
    status: 'waiting',
    options: { model: 'sonnet', days: 7, skipChangedWithinMinutes: 30, limit: 20 },
    createdAt: '2026-12-12T00:00:00.000Z',
    finishedAt: null,
  };
  return () => Promise.resolve(answer(202, { request }));
}

function deferred(): { handler: Handler; resolve: (response: Response) => void } {
  let resolve: (response: Response) => void = () => {};
  const promise = new Promise<Response>((r) => {
    resolve = r;
  });
  return { handler: () => promise, resolve };
}

beforeEach(() => {
  replace = vi.fn<(url: string) => void>();
  navigation.router = { replace };
  onStarted = vi.fn<() => void>();
  startHandler = started();
  fetchMock = vi.fn<typeof fetch>((input, init) => {
    if (init?.method === 'POST' && urlOf(input) === START_URL) return startHandler();
    return Promise.resolve(answer(599, null));
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Lets pending promises and effects run. */
async function flush(): Promise<void> {
  await act(async () => {});
}

function renderDialog(runtime: Runtime = ONLINE): void {
  render(<GradingDialog runtime={runtime} onStarted={onStarted} />);
}

function trigger(): HTMLButtonElement {
  return screen.getByRole('button', { name: 'Start grading' });
}

function open(): HTMLElement {
  fireEvent.click(trigger());
  return screen.getByRole('dialog');
}

function dialog(): HTMLElement {
  return screen.getByRole('dialog');
}

function modelSelect(): HTMLSelectElement {
  return within(dialog()).getByLabelText<HTMLSelectElement>('Model');
}

function input(label: string): HTMLInputElement {
  return within(dialog()).getByLabelText<HTMLInputElement>(label);
}

function setValue(el: HTMLElement, value: string): void {
  fireEvent.change(el, { target: { value } });
}

function chooseOther(name: string): void {
  setValue(modelSelect(), 'other');
  setValue(input('Model name'), name);
}

function submit(): void {
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Start' }));
}

function startCalls(): RequestInit[] {
  return fetchMock.mock.calls
    .filter(([input, init]) => init?.method === 'POST' && urlOf(input) === START_URL)
    .map(([, init]) => init ?? {});
}

function sentBody(): unknown {
  const [call] = startCalls();
  if (call === undefined) throw new Error('no start request');
  return JSON.parse(String(call.body));
}

function alertText(): string {
  return within(dialog()).getByRole('alert').textContent ?? '';
}

async function expectClosed(): Promise<void> {
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).toBeNull();
  });
}

describe('GradingDialog', () => {
  it('GDLG-01: for an offline Runtime the trigger is disabled and opens nothing', async () => {
    renderDialog({ ...ONLINE, online: false });
    expect(trigger().disabled).toBe(true);
    fireEvent.click(trigger());
    await flush();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('GDLG-02: opening shows the name as text, the default model chosen and the limits prefilled', () => {
    renderDialog({ ...ONLINE, name: HTML });
    const shown = open();
    expect(within(shown).getByRole('heading', { name: 'Start grading' })).toBeDefined();
    expect(shown.textContent ?? '').toContain(HTML);
    expect(document.querySelector('img')).toBeNull();
    const select = modelSelect();
    expect(select.value).toBe('default');
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      'Default: haiku, then sonnet',
      'sonnet',
      'opus',
      'haiku',
      'Other',
    ]);
    expect(input('Days').value).toBe('7');
    expect(input(SKIP_LABEL).value).toBe('30');
    expect(input('Limit').value).toBe('20');
    expect(within(shown).getAllByText('At least 1')).toHaveLength(2);
    expect(within(shown).getAllByText('At least 0')).toHaveLength(1);
    expect(within(shown).queryByLabelText('Model name')).toBeNull();
  });

  it('GDLG-17: Start on the preselected default posts the three limits as numbers and no model', async () => {
    renderDialog();
    open();
    submit();
    await flush();
    expect(within(dialog()).queryByRole('alert')).toBeNull();
    expect(startCalls()).toHaveLength(1);
    expect(sentBody()).toStrictEqual({ days: 7, skipChangedWithinMinutes: 30, limit: 20 });
  });

  it('GDLG-18: choosing haiku posts model haiku with the limits', async () => {
    renderDialog();
    open();
    setValue(modelSelect(), 'haiku');
    submit();
    await flush();
    expect(sentBody()).toStrictEqual({
      model: 'haiku',
      days: 7,
      skipChangedWithinMinutes: 30,
      limit: 20,
    });
  });

  it('GDLG-19: the default with changed limits posts those limits and no model', async () => {
    renderDialog();
    open();
    setValue(input('Days'), '3');
    setValue(input(SKIP_LABEL), '0');
    setValue(input('Limit'), '5');
    submit();
    await flush();
    expect(sentBody()).toStrictEqual({ days: 3, skipChangedWithinMinutes: 0, limit: 5 });
  });

  it('GDLG-20: Other, then back to the default, posts no model and hides the Model name field', async () => {
    renderDialog();
    open();
    chooseOther('claude-sonnet-4-5');
    setValue(modelSelect(), 'default');
    expect(within(dialog()).queryByLabelText('Model name')).toBeNull();
    submit();
    await flush();
    expect(sentBody()).toStrictEqual({ days: 7, skipChangedWithinMinutes: 30, limit: 20 });
  });

  it('GDLG-04: Other shows the Model name field; another choice hides it', () => {
    renderDialog();
    open();
    setValue(modelSelect(), 'other');
    expect(input('Model name')).toBeDefined();
    setValue(modelSelect(), 'sonnet');
    expect(within(dialog()).queryByLabelText('Model name')).toBeNull();
  });

  it.each(['', '-x', 'a b', '$(rm)'])(
    'GDLG-05: the Other name %j shows an alert naming model and sends nothing',
    async (name) => {
      renderDialog();
      open();
      chooseOther(name);
      submit();
      await flush();
      expect(alertText()).toContain('model');
      expect(startCalls()).toHaveLength(0);
    },
  );

  it('GDLG-06: the Other name is posted trimmed', async () => {
    renderDialog();
    open();
    chooseOther('  claude-sonnet-4-5  ');
    submit();
    await flush();
    expect(sentBody()).toEqual({
      model: 'claude-sonnet-4-5',
      days: 7,
      skipChangedWithinMinutes: 30,
      limit: 20,
    });
  });

  it.each([
    ['Days', '0', 'days'],
    ['Days', '-1', 'days'],
    ['Days', '1.5', 'days'],
    ['Days', '1e3', 'days'],
    ['Days', '', 'days'],
    ['Days', 'abc', 'days'],
    ['Days', ' 7', 'days'],
    ['Days', '0x10', 'days'],
    ['Days', '9007199254740993', 'days'],
    [SKIP_LABEL, '-1', 'skipChangedWithinMinutes'],
    ['Limit', '0', 'limit'],
  ])('GDLG-07: %s %j shows an alert naming %s and sends nothing', async (label, value, field) => {
    renderDialog();
    open();
    setValue(modelSelect(), 'sonnet');
    setValue(input(label), value);
    submit();
    await flush();
    expect(alertText()).toContain(field);
    expect(startCalls()).toHaveLength(0);
  });

  it('GDLG-08: Skip 0 is accepted and posted as the number 0', async () => {
    renderDialog();
    open();
    setValue(modelSelect(), 'sonnet');
    setValue(input(SKIP_LABEL), '0');
    submit();
    await flush();
    expect(sentBody()).toEqual({
      model: 'sonnet',
      days: 7,
      skipChangedWithinMinutes: 0,
      limit: 20,
    });
  });

  it('GDLG-09: a valid submit posts exactly the four options as numbers; Start is disabled while pending', async () => {
    const pending = deferred();
    startHandler = pending.handler;
    renderDialog();
    open();
    setValue(modelSelect(), 'sonnet');
    submit();
    await flush();
    expect(startCalls()).toHaveLength(1);
    const body = sentBody();
    expect(body).toStrictEqual({
      model: 'sonnet',
      days: 7,
      skipChangedWithinMinutes: 30,
      limit: 20,
    });
    const sent = body as Record<string, unknown>;
    for (const key of ['days', 'skipChangedWithinMinutes', 'limit']) {
      expect(typeof sent[key], key).toBe('number');
    }
    expect(
      within(dialog()).getByRole<HTMLButtonElement>('button', { name: 'Start' }).disabled,
    ).toBe(true);
    pending.resolve(answer(202, { request: null }));
    await flush();
  });

  it('GDLG-10: 202 closes the dialog and calls onStarted once', async () => {
    renderDialog();
    open();
    setValue(modelSelect(), 'sonnet');
    submit();
    await expectClosed();
    expect(onStarted).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['runtime_offline', OFFLINE_MESSAGE],
    ['run_in_progress', IN_PROGRESS_MESSAGE],
  ])('GDLG-11: a 409 %s shows its message and keeps the dialog open', async (code, message) => {
    startHandler = failing(409, code, 'from the server');
    renderDialog();
    open();
    setValue(modelSelect(), 'sonnet');
    submit();
    await flush();
    expect(alertText()).toBe(message);
    expect(screen.queryByRole('dialog')).not.toBeNull();
    expect(onStarted).not.toHaveBeenCalled();
  });

  it('GDLG-12: a 400 shows the answer’s message as text and keeps the dialog open', async () => {
    for (const message of ['The days must be at least 1', HTML]) {
      startHandler = failing(400, 'bad_request', message);
      renderDialog();
      open();
      setValue(modelSelect(), 'sonnet');
      submit();
      await flush();
      expect(alertText()).toBe(message);
      expect(document.querySelector('img')).toBeNull();
      expect(screen.queryByRole('dialog')).not.toBeNull();
      expect(onStarted).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it('GDLG-13: a 404 closes the dialog with no message and calls onStarted once', async () => {
    startHandler = failing(404, 'not_found', 'Not found');
    renderDialog();
    open();
    setValue(modelSelect(), 'sonnet');
    submit();
    await expectClosed();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(onStarted).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a 500', failing(500)],
    ['a network error', networkError],
  ])('GDLG-14: %s shows the generic error and keeps the dialog open', async (_what, handler) => {
    startHandler = handler;
    renderDialog();
    open();
    setValue(modelSelect(), 'sonnet');
    submit();
    await flush();
    expect(alertText()).toBe(ERROR);
    expect(screen.queryByRole('dialog')).not.toBeNull();
    expect(onStarted).not.toHaveBeenCalled();
  });

  it('GDLG-15: a 401 goes to the login page and does not call onStarted', async () => {
    startHandler = failing(401, 'unauthorized', 'Not logged in');
    renderDialog();
    open();
    setValue(modelSelect(), 'sonnet');
    submit();
    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith(LOGIN_URL);
    });
    expect(onStarted).not.toHaveBeenCalled();
  });

  it('GDLG-16: closing and reopening resets the form and the message', async () => {
    renderDialog();
    open();
    chooseOther('-x');
    setValue(input('Days'), '3');
    submit();
    await flush();
    expect(alertText()).toContain('model');
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    await expectClosed();
    open();
    expect(modelSelect().value).toBe('default');
    expect(input('Days').value).toBe('7');
    expect(input(SKIP_LABEL).value).toBe('30');
    expect(input('Limit').value).toBe('20');
    expect(within(dialog()).queryByLabelText('Model name')).toBeNull();
    expect(within(dialog()).queryByRole('alert')).toBeNull();
  });
});
