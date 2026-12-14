// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { NotUploadedNote } from './not-uploaded-note.tsx';

const NOTE =
  'The text of these results was not uploaded. The detailed report is on the machine that graded them: give this prompt to your coding agent there.';
const PROMPT =
  'The detailed report of this Skill Scope grading is on this machine, in ~/.skill-scope/skill-scope.db. Run `skill-scope report` to print it and show it to me.';
const COPIED = 'Copied.';
const COPY_FAILED =
  'Could not copy. Run skill-scope report on the machine that graded these results.';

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

function show(): HTMLElement {
  return render(<NotUploadedNote />).container;
}

/** What a user sees: whitespace collapsed to one space and trimmed. */
function seen(node: Node): string {
  return (node.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function count(all: string, part: string): number {
  return all.split(part).length - 1;
}

/** The single aria-live="polite" element of the component. */
function live(container: HTMLElement): HTMLElement {
  const found = Array.from(container.querySelectorAll<HTMLElement>('[aria-live="polite"]'));
  expect(found, 'one aria-live="polite" element').toHaveLength(1);
  const [el] = found;
  if (el === undefined) throw new Error('no aria-live="polite" element');
  return el;
}

describe('NotUploadedNote', () => {
  it('NOTE-01: the note paragraph shows the fixed note text exactly once', () => {
    const container = show();
    const paragraphs = Array.from(container.querySelectorAll('p')).filter((p) => seen(p) === NOTE);
    expect(paragraphs).toHaveLength(1);
    expect(count(container.textContent ?? '', NOTE)).toBe(1);
  });

  it('NOTE-02: the preview is one code element holding the full prompt, cut by truncate', () => {
    const container = show();
    const codes = Array.from(container.querySelectorAll('code'));
    expect(codes).toHaveLength(1);
    const [code] = codes;
    if (code === undefined) throw new Error('no code element');
    expect(code.textContent).toBe(PROMPT);
    expect(code.classList.contains('truncate')).toBe(true);
    expect(count(container.textContent ?? '', PROMPT)).toBe(1);
  });

  it('NOTE-03: rendering does not touch the clipboard and the live region starts empty', () => {
    const container = show();
    expect(writeText).not.toHaveBeenCalled();
    expect(live(container).textContent).toBe('');
  });

  it('NOTE-04: Copy prompt writes exactly the prompt and shows Copied.', async () => {
    const container = show();
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(1);
    const button = screen.getByRole('button', { name: 'Copy prompt' });
    expect(buttons[0]).toBe(button);
    expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    fireEvent.click(button);
    await waitFor(() => {
      expect(live(container).textContent).toBe(COPIED);
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(PROMPT);
  });

  it.each([
    ['navigator.clipboard missing', 'missing'],
    ['writeText not a function', 'not-a-function'],
    ['writeText rejects', 'reject'],
  ] as const)('NOTE-05: a failed copy shows the copy-failed line: %s', async (_what, kind) => {
    if (kind === 'missing') setClipboard(undefined);
    else if (kind === 'not-a-function') setClipboard({ writeText: 'not a function' });
    else writeText.mockImplementation(() => Promise.reject(new Error('denied')));
    const container = show();
    fireEvent.click(screen.getByRole('button', { name: 'Copy prompt' }));
    await waitFor(() => {
      expect(live(container).textContent).toBe(COPY_FAILED);
    });
    expect(screen.queryByText(COPIED)).toBeNull();
  });

  it('NOTE-06: the component has no heading', () => {
    const container = show();
    expect(container.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]')).toHaveLength(0);
    expect(screen.queryAllByRole('heading')).toHaveLength(0);
  });
});
