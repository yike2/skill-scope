// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { PageSkeleton } from './page-skeleton.tsx';

afterEach(() => {
  cleanup();
});

/** The render container and its root element; asserts there is a root. */
function renderSkeleton(): { container: HTMLElement; root: HTMLElement } {
  const { container } = render(<PageSkeleton />);
  const root = container.firstElementChild;
  expect(root, 'a rendered root element').not.toBeNull();
  if (!(root instanceof HTMLElement)) throw new Error('no rendered root element');
  return { container, root };
}

describe('PageSkeleton', () => {
  it('SKEL-01: hidden from screen readers and made of placeholders', () => {
    const { root } = renderSkeleton();
    expect(root.getAttribute('aria-hidden')).toBe('true');
    const placeholders = Array.from(document.querySelectorAll('[data-slot="skeleton"]'));
    expect(placeholders.length).toBeGreaterThan(1);
    for (const placeholder of placeholders) {
      expect(root.contains(placeholder)).toBe(true);
    }
  });

  it('SKEL-02: no content, roles or tables', () => {
    const { container } = renderSkeleton();
    for (const role of ['heading', 'table', 'row', 'cell', 'alert', 'status']) {
      expect(screen.queryAllByRole(role, { hidden: true }), role).toHaveLength(0);
    }
    expect(document.querySelectorAll('table, tr, code, h1, h2, h3, h4, h5, h6')).toHaveLength(0);
    expect((container.textContent ?? '').trim()).toBe('');
  });
});
