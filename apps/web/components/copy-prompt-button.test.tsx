// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { CopyPromptButton } from './copy-prompt-button.tsx';

const LABEL = 'Copy prompt to fix Skill tdd from work-laptop on 2026-12-10';
const CARD = {
  variant: 'card',
  explanation:
    'Paste this prompt into the coding agent on work-laptop and it will update this Skill for you.',
  text: 'Copy prompt to fix this Skill',
} as const;
const COPIED = 'Copied.';
const FAIL = 'Could not copy. Run skill-scope report on that machine.';
// Made-up, multi-line, with backticks: written to the clipboard unchanged; only the card shows its
// first lines.
const PROMPT =
  'PROMPT-SENTINEL line one.\n\n```json\n[\n  {\n    "quote": "\\u0060x\\u0060 and `y`"\n  }\n]\n```\n';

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
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'clipboard');
});

/** What a user sees: whitespace collapsed to one space and trimmed. */
function seen(node: Node): string {
  return (node.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** The single aria-live="polite" element inside this element. */
function live(container: HTMLElement): HTMLElement {
  const found = Array.from(container.querySelectorAll<HTMLElement>('[aria-live="polite"]'));
  expect(found, 'one aria-live="polite" element').toHaveLength(1);
  const [el] = found;
  if (el === undefined) throw new Error('no aria-live="polite" element');
  return el;
}

describe('CopyPromptButton', () => {
  it('COPYP-01: the icon-only button builds the prompt only on a click, once per click', async () => {
    const getPrompt = vi.fn(() => PROMPT);
    const { container } = render(
      <CopyPromptButton variant="icon" label={LABEL} getPrompt={getPrompt} />,
    );
    expect(getPrompt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: LABEL }));
    await waitFor(() => {
      expect(live(container).textContent).toBe(COPIED);
    });
    expect(getPrompt).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(PROMPT);
  });

  it('COPYP-02: the card button is named by the label and shows its text and the explanation', () => {
    render(<CopyPromptButton {...CARD} label={LABEL} getPrompt={() => PROMPT} />);
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(1);
    const button = screen.getByRole('button', { name: LABEL });
    expect(buttons[0]).toBe(button);
    expect(seen(button)).toBe(CARD.text);
    expect(screen.getByText(CARD.explanation)).toBeDefined();
    const icon = button.querySelector('svg');
    expect(icon).not.toBeNull();
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
  });

  it('COPYP-03: the icon-only button is named by the label and has no visible text', () => {
    const label = 'Copy a prompt to fix Skill tdd with your agent (from work-laptop on 2026-12-10)';
    render(<CopyPromptButton label={label} getPrompt={() => PROMPT} variant="icon" />);
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(1);
    const button = screen.getByRole('button', { name: label });
    expect(buttons[0]).toBe(button);
    expect(seen(button)).toBe('');
    expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('COPYP-04: rendering does not use the clipboard and the note starts empty', () => {
    const { container } = render(
      <CopyPromptButton {...CARD} label={LABEL} getPrompt={() => PROMPT} />,
    );
    expect(screen.getByRole('button', { name: LABEL })).toBeDefined();
    expect(writeText).not.toHaveBeenCalled();
    expect(live(container).textContent).toBe('');
  });

  it('COPYP-05: a click writes exactly the prompt once and shows Copied.', async () => {
    const { container } = render(
      <CopyPromptButton {...CARD} label={LABEL} getPrompt={() => PROMPT} />,
    );
    fireEvent.click(screen.getByRole('button', { name: LABEL }));
    await waitFor(() => {
      expect(live(container).textContent).toBe(COPIED);
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(PROMPT);
  });

  it.each([
    ['navigator.clipboard missing', 'missing'],
    ['writeText rejects', 'reject'],
  ] as const)('COPYP-06: a failed copy shows the fail note: %s', async (_what, kind) => {
    if (kind === 'missing') setClipboard(undefined);
    else writeText.mockImplementation(() => Promise.reject(new Error('denied')));
    const { container } = render(
      <CopyPromptButton variant="icon" label={LABEL} getPrompt={() => PROMPT} />,
    );
    fireEvent.click(screen.getByRole('button', { name: LABEL }));
    await waitFor(() => {
      expect(live(container).textContent).toBe(FAIL);
    });
    expect(screen.queryByText(COPIED)).toBeNull();
    expect(container.textContent).not.toContain('PROMPT-SENTINEL');
  });

  it('COPYP-07: two buttons keep their own notes', async () => {
    const other = 'OTHER-SENTINEL prompt.\n';
    render(
      <>
        <div data-testid="a">
          <CopyPromptButton {...CARD} label="Copy prompt for a" getPrompt={() => PROMPT} />
        </div>
        <div data-testid="b">
          <CopyPromptButton {...CARD} label="Copy prompt for b" getPrompt={() => other} />
        </div>
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copy prompt for b' }));
    await waitFor(() => {
      expect(live(screen.getByTestId('b')).textContent).toBe(COPIED);
    });
    expect(live(screen.getByTestId('a')).textContent).toBe('');
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(other);
    expect(within(screen.getByTestId('a')).getByRole('button')).toBeDefined();
  });

  it('COPYP-08: the icon-only button renders the prompt nowhere in the DOM', async () => {
    const { container } = render(
      <CopyPromptButton variant="icon" label={LABEL} getPrompt={() => PROMPT} />,
    );
    expect(screen.getByRole('button', { name: LABEL })).toBeDefined();
    expect(container.innerHTML).not.toContain('PROMPT-SENTINEL');
    fireEvent.click(screen.getByRole('button', { name: LABEL }));
    await waitFor(() => {
      expect(live(container).textContent).toBe(COPIED);
    });
    expect(container.innerHTML).not.toContain('PROMPT-SENTINEL');
  });
  it('COPYP-09: the icon-only note goes 4 s after the last click; the card note stays', async () => {
    vi.useFakeTimers();
    try {
      const { container } = render(
        <>
          <div data-testid="icon">
            <CopyPromptButton
              label="Copy prompt for icon"
              getPrompt={() => PROMPT}
              variant="icon"
            />
          </div>
          <div data-testid="text">
            <CopyPromptButton {...CARD} label="Copy prompt for text" getPrompt={() => PROMPT} />
          </div>
        </>,
      );
      const icon = screen.getByTestId('icon');
      const text = screen.getByTestId('text');
      fireEvent.click(screen.getByRole('button', { name: 'Copy prompt for icon' }));
      fireEvent.click(screen.getByRole('button', { name: 'Copy prompt for text' }));
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(live(icon).textContent).toBe(COPIED);
      await act(() => vi.advanceTimersByTimeAsync(3000));
      // A second click restarts the 4 s.
      fireEvent.click(screen.getByRole('button', { name: 'Copy prompt for icon' }));
      await act(() => vi.advanceTimersByTimeAsync(3900));
      expect(live(icon).textContent).toBe(COPIED);
      await act(() => vi.advanceTimersByTimeAsync(200));
      expect(live(icon).textContent).toBe('');
      expect(live(text).textContent).toBe(COPIED);
      expect(container).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('COPYP-10: the card previews the first lines of the prompt as plain text and copies all of it', async () => {
    const prompt = 'Line one <b>bold</b>.\n\nLine three.\n\nLINE-FIVE-SENTINEL\n```json\n[]\n```\n';
    const { container } = render(
      <CopyPromptButton {...CARD} label={LABEL} getPrompt={() => prompt} />,
    );
    const pre = container.querySelector('pre');
    expect(pre?.textContent).toBe('Line one <b>bold</b>.\n\nLine three.\n');
    expect(container.querySelector('b')).toBeNull();
    expect(container.textContent).not.toContain('LINE-FIVE-SENTINEL');
    fireEvent.click(screen.getByRole('button', { name: LABEL }));
    await waitFor(() => {
      expect(live(container).textContent).toBe(COPIED);
    });
    expect(writeText).toHaveBeenCalledWith(prompt);
  });

  it('COPYP-11: a prompt shorter than the preview shows whole', () => {
    const { container } = render(
      <CopyPromptButton {...CARD} label={LABEL} getPrompt={() => 'Only line.'} />,
    );
    expect(container.querySelector('pre')?.textContent).toBe('Only line.');
  });

  it('COPYP-12: the card builds the prompt once on render, not again when its note changes', async () => {
    const getPrompt = vi.fn(() => PROMPT);
    const { container } = render(
      <CopyPromptButton {...CARD} label={LABEL} getPrompt={getPrompt} />,
    );
    expect(getPrompt).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: LABEL }));
    await waitFor(() => {
      expect(live(container).textContent).toBe(COPIED);
    });
    // One more call for the click; none for the note's re-render.
    expect(getPrompt).toHaveBeenCalledTimes(2);
  });

  it('COPYP-13: the icon-only button shows its label in a tooltip on focus, with no title', async () => {
    // Radix measures the tooltip; jsdom has no ResizeObserver.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    );
    render(<CopyPromptButton variant="icon" label={LABEL} getPrompt={() => PROMPT} />);
    const button = screen.getByRole('button', { name: LABEL });
    expect(button.getAttribute('title')).toBeNull();
    expect(screen.queryByRole('tooltip')).toBeNull();
    act(() => {
      button.focus();
    });
    expect(await screen.findByRole('tooltip', { name: LABEL })).toBeDefined();
  });
});
