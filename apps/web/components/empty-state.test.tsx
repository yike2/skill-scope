// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { InboxIcon } from 'lucide-react';
import { afterEach, describe, expect, it } from 'vitest';
import { EmptyState } from './empty-state.tsx';

const TEXT = 'No uploads yet.';

afterEach(() => {
  cleanup();
});

function renderEmpty(): void {
  render(<EmptyState icon={<InboxIcon aria-hidden />}>{TEXT}</EmptyState>);
}

function emptyElement(): HTMLElement {
  const found = document.querySelector<HTMLElement>('[data-slot="empty"]');
  if (found === null) throw new Error('no [data-slot="empty"] element');
  return found;
}

describe('EmptyState', () => {
  it('EMPTY-01: the text shows in a bordered empty state', () => {
    renderEmpty();
    const shown = screen.getAllByText(TEXT, { exact: true });
    expect(shown).toHaveLength(1);
    const empty = emptyElement();
    expect(empty.contains(shown[0] ?? null)).toBe(true);
    expect(empty.classList.contains('border')).toBe(true);
  });

  it('EMPTY-02: the icon sits in the media tile and stays hidden', () => {
    renderEmpty();
    const media = document.querySelector<HTMLElement>('[data-slot="empty-icon"]');
    expect(media).not.toBeNull();
    const svg = media?.querySelector('svg') ?? null;
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    const text = screen.getByText(TEXT, { exact: true });
    expect(
      media !== null &&
        (media.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
      'the media tile comes before the text',
    ).toBe(true);
    expect(media?.contains(text), 'the text is not inside the media tile').toBe(false);
  });

  it('EMPTY-03: no heading, alert or status', () => {
    renderEmpty();
    for (const role of ['heading', 'alert', 'status']) {
      expect(screen.queryAllByRole(role, { hidden: true }), role).toHaveLength(0);
    }
    expect(document.querySelectorAll('h1, h2, h3, h4, h5, h6')).toHaveLength(0);
  });
});
