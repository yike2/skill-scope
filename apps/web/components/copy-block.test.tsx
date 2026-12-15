// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { CopyBlock } from './copy-block.tsx';

const TEXT = `curl -fsSL "https://example.com/a b"  && echo 'done'`;
const LABEL = 'Copy install command';
const CAPTION = 'Install the CLI';
const COPIED = 'Copied.';
const DEFAULT_FAIL = 'Could not copy. Select the command and copy it.';
const TOKEN_FAIL = 'Could not copy. Select the token and copy it.';
const HTML = '<img src=x onerror=alert(1)>';

let writeText: Mock<(text: string) => Promise<void>>;

function setClipboard(value: unknown): void {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value });
}

beforeEach(() => {
  writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
  setClipboard({ writeText });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'clipboard');
});

function one<T extends Element>(found: T[], what: string): T {
  expect(found, what).toHaveLength(1);
  const [el] = found;
  if (el === undefined) throw new Error(`no ${what}`);
  return el;
}

/** The nearest ancestor of the button that holds a code element: its block. */
function blockOf(button: HTMLElement): HTMLElement {
  let el = button.parentElement;
  while (el !== null && el.querySelector('code') === null) el = el.parentElement;
  if (el === null) throw new Error('no block holding a code element');
  return el;
}

/** The block's single aria-live="polite" element. */
function noteOf(button: HTMLElement): HTMLElement {
  const block = blockOf(button);
  one(Array.from(block.querySelectorAll('code')), 'one code in the block');
  return one(
    Array.from(block.querySelectorAll<HTMLElement>('[aria-live="polite"]')),
    'one aria-live="polite" element in the block',
  );
}

function follows(a: Node, b: Node): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

describe('CopyBlock', () => {
  it('COPY-01: caption, exact text in one code, a button named by copyLabel; no caption without one', () => {
    const { container } = render(<CopyBlock caption={CAPTION} text={TEXT} copyLabel={LABEL} />);
    const caption = screen.getByText(CAPTION, { exact: true });
    const code = one(Array.from(container.querySelectorAll('code')), 'one code element');
    expect(code.textContent).toBe(TEXT);
    expect(follows(caption, code), 'the caption comes before the code').toBe(true);
    const button = one(screen.getAllByRole('button'), 'one button');
    expect(button.textContent?.trim()).toBe(LABEL);
    expect(screen.getByRole('button', { name: LABEL })).toBe(button);
    const icon = button.querySelector('svg');
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    cleanup();

    const bare = render(<CopyBlock text={TEXT} copyLabel={LABEL} />).container;
    const paragraphs = Array.from(bare.querySelectorAll('p'));
    expect(paragraphs, 'only the note is a p').toHaveLength(1);
    expect(paragraphs[0]?.getAttribute('aria-live')).toBe('polite');
    expect(bare.textContent ?? '').not.toContain(CAPTION);
  });

  it('COPY-02: rendering touches no clipboard and the note starts empty', () => {
    render(<CopyBlock caption={CAPTION} text={TEXT} copyLabel={LABEL} />);
    expect(writeText).not.toHaveBeenCalled();
    expect(noteOf(screen.getByRole('button', { name: LABEL })).textContent).toBe('');
  });

  it('COPY-03: a click writes exactly the text once and shows Copied.', async () => {
    render(<CopyBlock caption={CAPTION} text={TEXT} copyLabel={LABEL} />);
    const button = screen.getByRole('button', { name: LABEL });
    fireEvent.click(button);
    await waitFor(() => {
      expect(noteOf(button).textContent).toBe(COPIED);
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(TEXT);
  });

  it.each([
    ['writeText rejects', 'reject'],
    ['no navigator.clipboard', 'missing'],
  ] as const)('COPY-04: a failed copy shows the default fail note: %s', async (_what, kind) => {
    if (kind === 'reject') writeText.mockImplementation(() => Promise.reject(new Error('denied')));
    else setClipboard(undefined);
    render(<CopyBlock text={TEXT} copyLabel={LABEL} />);
    const button = screen.getByRole('button', { name: LABEL });
    fireEvent.click(button);
    await waitFor(() => {
      expect(noteOf(button).textContent).toBe(DEFAULT_FAIL);
    });
    expect(screen.queryByText(COPIED)).toBeNull();
  });

  it('COPY-05: a given failNote replaces the default', async () => {
    writeText.mockImplementation(() => Promise.reject(new Error('denied')));
    render(<CopyBlock text={TEXT} copyLabel="Copy token" failNote={TOKEN_FAIL} />);
    const button = screen.getByRole('button', { name: 'Copy token' });
    fireEvent.click(button);
    await waitFor(() => {
      expect(noteOf(button).textContent).toBe(TOKEN_FAIL);
    });
    expect(screen.queryByText(DEFAULT_FAIL)).toBeNull();
  });

  it('COPY-06: two blocks keep their own notes', async () => {
    render(
      <>
        <CopyBlock text="skill-scope grade --model sonnet" copyLabel="Copy grade command" />
        <CopyBlock text="skill-scope report" copyLabel="Copy report command" />
      </>,
    );
    const first = screen.getByRole('button', { name: 'Copy grade command' });
    const second = screen.getByRole('button', { name: 'Copy report command' });
    expect(blockOf(first)).not.toBe(blockOf(second));
    fireEvent.click(first);
    await waitFor(() => {
      expect(noteOf(first).textContent).toBe(COPIED);
    });
    expect(noteOf(second).textContent).toBe('');
    writeText.mockImplementation(() => Promise.reject(new Error('denied')));
    fireEvent.click(second);
    await waitFor(() => {
      expect(noteOf(second).textContent).toBe(DEFAULT_FAIL);
    });
    expect(noteOf(first).textContent).toBe(COPIED);
  });

  it('COPY-07: HTML in text and caption stays text', async () => {
    const { container } = render(<CopyBlock caption={HTML} text={HTML} copyLabel={LABEL} />);
    expect(container.querySelector('img')).toBeNull();
    const code = one(Array.from(container.querySelectorAll('code')), 'one code element');
    expect(code.textContent).toBe(HTML);
    expect(screen.getByText(HTML, { exact: true, selector: ':not(code)' })).toBeDefined();
    const button = screen.getByRole('button', { name: LABEL });
    fireEvent.click(button);
    await waitFor(() => {
      expect(noteOf(button).textContent).toBe(COPIED);
    });
    expect(writeText).toHaveBeenCalledWith(HTML);
  });

  it('COPY-08: the command breaks to fit and selects in one click', () => {
    const { container } = render(<CopyBlock text={TEXT} copyLabel={LABEL} />);
    const code = one(Array.from(container.querySelectorAll('code')), 'one code element');
    expect(code.classList.contains('wrap-anywhere'), 'wrap-anywhere').toBe(true);
    expect(code.classList.contains('select-all'), 'select-all').toBe(true);
    expect(code.classList.contains('break-all'), 'no break-all').toBe(false);
  });
});
