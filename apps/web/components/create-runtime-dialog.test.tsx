// @vitest-environment jsdom
import { inspect } from 'node:util';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import type { Runtime } from '../src/api.ts';
import { INSTALL_COMMAND } from '../src/install-command.ts';
import { CreateRuntimeDialog } from './create-runtime-dialog.tsx';

const navigation = vi.hoisted(() => ({
  router: { replace: (() => {}) as (url: string) => void },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => navigation.router,
}));

const CREATE_URL = '/api/runtimes';
const LOGIN_URL = '/login?next=%2Fruntimes';
const TOKEN = `ssr_${'T0kenPart_-'.repeat(4).slice(0, 43)}`;
const COMMAND = 'skill-scope connect --server http://localhost:3000 --with-token';
const HTML = '<img src=x onerror=alert(1)>';
const ERROR = 'Something went wrong. Try again.';
const ONCE = 'Copy this token now. It is shown only once.';
const PASTE = 'Paste the token when it asks for it.';
const COPIED = 'Copied.';
const COPY_FAILED = 'Could not copy. Select the token and copy it.';
const COMMAND_COPY_FAILED = 'Could not copy. Select the command and copy it.';
const RUNTIME: Runtime = {
  id: '0d1e2f30-4a5b-4c6d-8e7f-9a0b1c2d3e4f',
  name: 'work-laptop',
  online: false,
  createdAt: '2026-12-12T00:00:00.000Z',
  lastUploadAt: null,
};

type Handler = () => Promise<Response>;
type CloseWay = 'Done' | 'Escape' | 'the close button' | 'a click outside';

let replace: Mock<(url: string) => void>;
let onCreated: Mock<() => void>;
let fetchMock: Mock<typeof fetch>;
let createHandler: Handler;
let writeText: Mock<(text: string) => Promise<void>>;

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

const createdAnswer: Handler = () =>
  Promise.resolve(answer(201, { runtime: RUNTIME, token: TOKEN }));

function failing(status: number, code = 'x', message = `answered ${status}`): Handler {
  return () => Promise.resolve(answer(status, { error: { code, message } }));
}

const networkError: Handler = () => Promise.reject(new TypeError('Failed to fetch'));

function deferred(): { handler: Handler; resolve: (response: Response) => void } {
  let resolve: (response: Response) => void = () => {};
  const promise = new Promise<Response>((r) => {
    resolve = r;
  });
  return { handler: () => promise, resolve };
}

function setClipboard(value: unknown): void {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value });
}

beforeEach(() => {
  replace = vi.fn<(url: string) => void>();
  navigation.router = { replace };
  onCreated = vi.fn<() => void>();
  createHandler = createdAnswer;
  fetchMock = vi.fn<typeof fetch>((input, init) => {
    if (init?.method === 'POST' && urlOf(input) === CREATE_URL) return createHandler();
    return Promise.resolve(answer(599, null));
  });
  vi.stubGlobal('fetch', fetchMock);
  writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
  setClipboard({ writeText });
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'clipboard');
});

/** Lets pending promises and effects run. */
async function flush(): Promise<void> {
  await act(async () => {});
}

/** Lets a macrotask run, so Radix registers its outside-pointer listener (it closes on the click after the pointer down). */
async function nextTask(): Promise<void> {
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
}

function renderDialog(): void {
  render(<CreateRuntimeDialog onCreated={onCreated} />);
}

function open(): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: 'Create Runtime' }));
  return screen.getByRole('dialog');
}

function dialog(): HTMLElement {
  return screen.getByRole('dialog');
}

function nameField(): HTMLInputElement {
  return within(dialog()).getByLabelText<HTMLInputElement>('Name');
}

function submit(name: string): void {
  fireEvent.change(nameField(), { target: { value: name } });
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Create' }));
}

function createCalls(): RequestInit[] {
  return fetchMock.mock.calls
    .filter(([input, init]) => init?.method === 'POST' && urlOf(input) === CREATE_URL)
    .map(([, init]) => init ?? {});
}

function sentBody(): unknown {
  const [call] = createCalls();
  if (call === undefined) throw new Error('no create request');
  return JSON.parse(String(call.body));
}

/** The text of an element's own text nodes, not its children's. */
function ownText(el: Element): string {
  return Array.from(el.childNodes)
    .filter((node) => node.nodeType === Node.TEXT_NODE)
    .map((node) => node.textContent ?? '')
    .join('');
}

/** The one code element whose text is exactly `text`, which must not be empty. */
function oneCode(text: string, what: string): HTMLElement {
  expect(text, `${what} is not empty`).not.toBe('');
  const found = Array.from(document.querySelectorAll<HTMLElement>('code')).filter(
    (el) => el.textContent === text,
  );
  expect(found, `${what} in one code element`).toHaveLength(1);
  const [el] = found;
  if (el === undefined) throw new Error(`no ${what} element`);
  return el;
}

/** The nearest ancestor of the button that holds a code element: its block. */
function blockOf(button: HTMLElement): HTMLElement {
  let el = button.parentElement;
  while (el !== null && el.querySelector('code') === null) el = el.parentElement;
  if (el === null) throw new Error('no block holding a code element');
  return el;
}

/** The one code element in the button's block. */
function codeOf(button: HTMLElement): HTMLElement {
  const found = Array.from(blockOf(button).querySelectorAll<HTMLElement>('code'));
  expect(found, 'one code in the block').toHaveLength(1);
  const [el] = found;
  if (el === undefined) throw new Error('no code in the block');
  return el;
}

/** The one aria-live="polite" element in the button's block, which holds one code. */
function noteOf(button: HTMLElement): HTMLElement {
  codeOf(button);
  const found = Array.from(blockOf(button).querySelectorAll<HTMLElement>('[aria-live="polite"]'));
  expect(found, 'one aria-live="polite" element in the block').toHaveLength(1);
  const [el] = found;
  if (el === undefined) throw new Error('no note in the block');
  return el;
}

function follows(a: Node, b: Node): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

async function createdStep(): Promise<void> {
  renderDialog();
  open();
  submit('work-laptop');
  await within(dialog()).findByText(TOKEN);
}

async function closeBy(way: CloseWay): Promise<void> {
  if (way === 'Done') {
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Done' }));
  } else if (way === 'Escape') {
    fireEvent.keyDown(dialog(), { key: 'Escape' });
  } else if (way === 'the close button') {
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }));
  } else {
    await nextTask();
    fireEvent.pointerDown(document.body);
    fireEvent.click(document.body);
  }
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).toBeNull();
  });
}

describe('CreateRuntimeDialog', () => {
  it('CRDLG-01: the trigger opens the form with an empty Name and its hint', () => {
    renderDialog();
    const shown = open();
    expect(within(shown).getByRole('heading', { name: 'Create Runtime' })).toBeDefined();
    expect(nameField().value).toBe('');
    expect(within(shown).getByText('1 to 100 characters, such as work-laptop.')).toBeDefined();
  });

  it('CRDLG-02: Create posts the name as typed; Create is disabled while pending', async () => {
    const pending = deferred();
    createHandler = pending.handler;
    renderDialog();
    open();
    submit('  work-laptop  ');
    await flush();
    expect(createCalls()).toHaveLength(1);
    expect(sentBody()).toStrictEqual({ name: '  work-laptop  ' });
    expect(
      within(dialog()).getByRole<HTMLButtonElement>('button', { name: 'Create' }).disabled,
    ).toBe(true);
    pending.resolve(answer(201, { runtime: RUNTIME, token: TOKEN }));
    await flush();
  });

  it('CRDLG-03: after 201 the token, the install and connect commands and the notes show; onCreated is called once', async () => {
    await createdStep();
    expect(onCreated).toHaveBeenCalledTimes(1);
    const shown = dialog();
    expect(within(shown).getByText(ONCE)).toBeDefined();
    expect(within(shown).getByText(PASTE)).toBeDefined();
    const token = oneCode(TOKEN, 'the token');
    const install = oneCode(INSTALL_COMMAND, 'the install command');
    const connect = oneCode(COMMAND, 'the connect command');
    expect(new Set([token, install, connect]).size).toBe(3);
  });

  it('CRDLG-04: the token is shown apart from both commands', async () => {
    await createdStep();
    for (const [text, what] of [
      [INSTALL_COMMAND, 'the install command'],
      [COMMAND, 'the connect command'],
    ] as const) {
      expect(oneCode(text, what).textContent ?? '').not.toContain(TOKEN);
    }
    const holders = Array.from(document.body.querySelectorAll('*')).filter((el) =>
      ownText(el).includes(TOKEN),
    );
    expect(holders).toHaveLength(1);
  });

  it('CRDLG-05: Copy token writes the token to the clipboard and shows Copied.', async () => {
    await createdStep();
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Copy token' }));
    expect(await within(dialog()).findByText(COPIED)).toBeDefined();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(TOKEN);
  });

  it.each([
    ['writeText rejects', 'reject'],
    ['no navigator.clipboard', 'missing'],
  ] as const)('CRDLG-06: a failed copy shows the fallback text: %s', async (_what, kind) => {
    if (kind === 'reject') {
      writeText.mockImplementation(() => Promise.reject(new Error('denied')));
    } else {
      setClipboard(undefined);
    }
    await createdStep();
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Copy token' }));
    expect(await within(dialog()).findByText(COPY_FAILED)).toBeDefined();
    expect(within(dialog()).queryByText(COPIED)).toBeNull();
  });

  it('CRDLG-07: while the create is pending the dialog cannot be closed', async () => {
    const pending = deferred();
    createHandler = pending.handler;
    renderDialog();
    open();
    submit('work-laptop');
    await flush();
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    await flush();
    expect(screen.queryByRole('dialog')).not.toBeNull();
    const close = within(dialog()).getByRole<HTMLButtonElement>('button', { name: 'Close' });
    expect(close.disabled).toBe(true);
    fireEvent.click(close);
    await flush();
    expect(screen.queryByRole('dialog')).not.toBeNull();
    await nextTask();
    fireEvent.pointerDown(document.body);
    fireEvent.click(document.body);
    await flush();
    expect(screen.queryByRole('dialog')).not.toBeNull();
    pending.resolve(answer(201, { runtime: RUNTIME, token: TOKEN }));
    expect(await within(dialog()).findByText(TOKEN)).toBeDefined();
  });

  it.each<CloseWay>(['Done', 'Escape', 'the close button', 'a click outside'])(
    'CRDLG-08: closing clears the token: %s',
    async (way) => {
      await createdStep();
      await closeBy(way);
      expect(document.body.textContent ?? '').not.toContain(TOKEN);
      open();
      expect(nameField().value).toBe('');
      expect(document.body.textContent ?? '').not.toContain(TOKEN);
      expect(within(dialog()).queryByRole('button', { name: 'Copy token' })).toBeNull();
    },
  );

  it('CRDLG-09: a 400 shows the answer’s message as text and stays on the form', async () => {
    for (const [name, message] of [
      ['', 'The name must be 1 to 100 characters after trimming'],
      ['work-laptop', HTML],
    ] as const) {
      fetchMock.mockClear();
      createHandler = failing(400, 'bad_request', message);
      renderDialog();
      open();
      submit(name);
      await flush();
      expect(sentBody()).toStrictEqual({ name });
      expect(within(dialog()).getByRole('alert').textContent).toBe(message);
      expect(document.querySelector('img')).toBeNull();
      expect(nameField()).toBeDefined();
      expect(onCreated).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it.each([
    ['a 500', failing(500)],
    ['a network error', networkError],
  ])('CRDLG-10: %s shows the generic error and stays on the form', async (_what, handler) => {
    createHandler = handler;
    renderDialog();
    open();
    submit('work-laptop');
    await flush();
    expect(within(dialog()).getByRole('alert').textContent).toBe(ERROR);
    expect(nameField()).toBeDefined();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('CRDLG-11: a 401 goes to the login page and does not call onCreated', async () => {
    createHandler = failing(401, 'unauthorized', 'Not logged in');
    renderDialog();
    open();
    submit('work-laptop');
    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith(LOGIN_URL);
    });
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('CRDLG-12: the token is never written to storage, the URL or the console', async () => {
    const methods = ['log', 'info', 'warn', 'error', 'debug'] as const;
    const spies = methods.map((method) => vi.spyOn(console, method));
    await createdStep();
    await closeBy('Done');
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(window.location.href).not.toContain(TOKEN);
    for (const spy of spies) {
      const printed = spy.mock.calls.flat().map((arg) => inspect(arg, { depth: null }));
      for (const text of printed) expect(text).not.toContain(TOKEN);
    }
  });

  it('CRDLG-13: Install the CLI with its command comes before Connect the machine with its command', async () => {
    await createdStep();
    const shown = dialog();
    const installLabel = within(shown).getByText('Install the CLI', { exact: true });
    const install = oneCode(INSTALL_COMMAND, 'the install command');
    const connectLabel = within(shown).getByText('Connect the machine', { exact: true });
    const connect = oneCode(COMMAND, 'the connect command');
    expect(follows(installLabel, install), 'install command after its label').toBe(true);
    expect(follows(install, connectLabel), 'Connect the machine after the install command').toBe(
      true,
    );
    expect(follows(connectLabel, connect), 'connect command after its label').toBe(true);
  });

  it('CRDLG-14: after create no pnpm text, and the copy buttons are Copy token, Copy install command, Copy connect command in that order', async () => {
    await createdStep();
    const shown = dialog();
    for (const el of [shown, ...Array.from(shown.querySelectorAll('*'))]) {
      expect(ownText(el)).not.toMatch(/^\s*pnpm skill-scope/);
    }
    expect(shown.textContent ?? '').not.toContain('pnpm');
    const copyButtons = within(shown)
      .queryAllByRole('button', { name: /copy/i })
      .map((button) => button.textContent);
    expect(copyButtons).toEqual(['Copy token', 'Copy install command', 'Copy connect command']);
  });

  it('CRDLG-15: Copy install command and Copy connect command write their exact text, never the token, each note in its own block', async () => {
    await createdStep();
    const shown = dialog();
    const tokenButton = within(shown).getByRole('button', { name: 'Copy token' });
    const installButton = within(shown).getByRole('button', { name: 'Copy install command' });
    const connectButton = within(shown).getByRole('button', { name: 'Copy connect command' });
    expect(codeOf(tokenButton).textContent).toBe(TOKEN);
    expect(codeOf(installButton).textContent).toBe(INSTALL_COMMAND);
    expect(codeOf(connectButton).textContent).toBe(COMMAND);

    fireEvent.click(installButton);
    await waitFor(() => {
      expect(noteOf(installButton).textContent).toBe(COPIED);
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenLastCalledWith(INSTALL_COMMAND);
    expect(noteOf(tokenButton).textContent).toBe('');
    expect(noteOf(connectButton).textContent).toBe('');
    expect(within(shown).getAllByText(COPIED)).toHaveLength(1);

    fireEvent.click(connectButton);
    await waitFor(() => {
      expect(noteOf(connectButton).textContent).toBe(COPIED);
    });
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(writeText).toHaveBeenLastCalledWith(COMMAND);
    expect(noteOf(tokenButton).textContent).toBe('');
    for (const [text] of writeText.mock.calls) expect(text).not.toContain(TOKEN);
  });

  it('CRDLG-16: a failed command copy shows the command fail note; the token keeps its own', async () => {
    writeText.mockImplementation(() => Promise.reject(new Error('denied')));
    await createdStep();
    const shown = dialog();
    const tokenButton = within(shown).getByRole('button', { name: 'Copy token' });
    const installButton = within(shown).getByRole('button', { name: 'Copy install command' });
    fireEvent.click(tokenButton);
    await waitFor(() => {
      expect(noteOf(tokenButton).textContent).toBe(COPY_FAILED);
    });
    fireEvent.click(installButton);
    await waitFor(() => {
      expect(noteOf(installButton).textContent).toBe(COMMAND_COPY_FAILED);
    });
    expect(noteOf(tokenButton).textContent).toBe(COPY_FAILED);
    expect(within(shown).queryByText(COPIED)).toBeNull();
  });

  it('CRDLG-17: a note does not survive closing the dialog', async () => {
    await createdStep();
    const installButton = within(dialog()).getByRole('button', { name: 'Copy install command' });
    fireEvent.click(installButton);
    await waitFor(() => {
      expect(noteOf(installButton).textContent).toBe(COPIED);
    });
    await closeBy('Done');
    open();
    submit('work-laptop');
    await within(dialog()).findByText(TOKEN);
    const shown = dialog();
    expect(within(shown).queryByText(COPIED)).toBeNull();
    const notes = Array.from(shown.querySelectorAll('[aria-live="polite"]'));
    expect(notes.length, 'one note per copy button').toBe(3);
    for (const note of notes) expect(note.textContent).toBe('');
  });
});
