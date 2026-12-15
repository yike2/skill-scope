// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { ResultsNav } from './results-nav.tsx';

const REDUCED = '(prefers-reduced-motion: reduce)';
const NAMES = ['Expand all', 'Collapse all', 'Scroll to top', 'Scroll to bottom'];
const HEIGHT = 4321;

let scrollTo: Mock<(options: ScrollToOptions) => void>;
let reduced: boolean;

function matchMediaStub(query: string): MediaQueryList {
  return {
    matches: reduced && query === REDUCED,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  } as MediaQueryList;
}

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  reduced = false;
  scrollTo = vi.fn<(options: ScrollToOptions) => void>();
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn(matchMediaStub),
  });
  vi.stubGlobal('scrollTo', scrollTo);
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  Object.defineProperty(document.documentElement, 'scrollHeight', {
    configurable: true,
    value: HEIGHT,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document.documentElement, 'scrollHeight');
});

// --- Fixture: two made-up machines with two days each, plus one details outside the parent ---

interface Tree {
  machines: HTMLDetailsElement[];
  days: HTMLDetailsElement[][];
  outside: HTMLDetailsElement;
}

function renderTree(): Tree {
  const { container } = render(
    <>
      <details open data-testid="outside">
        <summary>outside</summary>
      </details>
      <div>
        {['machine-a', 'machine-b'].map((machine) => (
          <details open key={machine} data-testid={machine}>
            <summary>{machine}</summary>
            {['2026-12-10', '2026-12-09'].map((day) => (
              <details open key={day} data-testid={`${machine}-${day}`}>
                <summary>{day}</summary>
              </details>
            ))}
          </details>
        ))}
        <ResultsNav />
      </div>
    </>,
  );
  const byId = (id: string): HTMLDetailsElement => {
    const el = container.querySelector(`[data-testid="${id}"]`);
    if (!(el instanceof HTMLDetailsElement)) throw new Error(`no ${id}`);
    return el;
  };
  return {
    machines: [byId('machine-a'), byId('machine-b')],
    days: [
      [byId('machine-a-2026-12-10'), byId('machine-a-2026-12-09')],
      [byId('machine-b-2026-12-10'), byId('machine-b-2026-12-09')],
    ],
    outside: byId('outside'),
  };
}

function inside(tree: Tree): HTMLDetailsElement[] {
  return [...tree.machines, ...tree.days.flat()];
}

function openStates(tree: Tree): boolean[] {
  return inside(tree).map((d) => d.open);
}

function summaryOf(details: HTMLDetailsElement): HTMLElement {
  const summary = details.querySelector(':scope > summary');
  if (!(summary instanceof HTMLElement)) throw new Error('no summary');
  return summary;
}

function at<T>(items: T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`no item ${index}`);
  return item;
}

function click(name: string): void {
  fireEvent.click(screen.getByRole('button', { name }));
}

describe('ResultsNav', () => {
  it('NAV-01: a group named Results controls holds the four buttons in order, reachable by keyboard', () => {
    renderTree();
    const group = screen.getByRole('group', { name: 'Results controls' });
    const buttons = within(group).getAllByRole('button');
    expect(buttons).toHaveLength(NAMES.length);
    NAMES.forEach((name, i) => {
      expect(within(group).getByRole('button', { name })).toBe(buttons[i]);
    });
    for (const button of buttons) {
      expect(button.getAttribute('type')).toBe('button');
      expect(button.hasAttribute('tabindex')).toBe(false);
      expect((button as HTMLButtonElement).disabled).toBe(false);
      const icons = button.querySelectorAll('svg');
      expect(icons.length).toBeGreaterThan(0);
      for (const icon of icons) expect(icon.getAttribute('aria-hidden')).toBe('true');
    }
  });

  it('NAV-02: Collapse all closes every details in the parent and none outside it', () => {
    const tree = renderTree();
    click('Collapse all');
    expect(openStates(tree)).toEqual(inside(tree).map(() => false));
    expect(tree.outside.open).toBe(true);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('NAV-03: Expand all opens every details in the parent, also one closed by hand, and none outside it', () => {
    const tree = renderTree();
    tree.outside.open = false;
    const day = at(at(tree.days, 1), 0);
    fireEvent.click(summaryOf(day));
    expect(day.open).toBe(false);
    click('Expand all');
    expect(openStates(tree)).toEqual(inside(tree).map(() => true));

    click('Collapse all');
    tree.outside.open = false;
    click('Expand all');
    expect(openStates(tree)).toEqual(inside(tree).map(() => true));
    expect(tree.outside.open).toBe(false);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('NAV-04: opening and closing by hand still works after Collapse all and Expand all', () => {
    const tree = renderTree();
    const [a, b] = tree.machines;
    const [aDays, bDays] = tree.days;
    if (a === undefined || b === undefined || aDays === undefined || bDays === undefined) {
      throw new Error('fixture');
    }
    click('Collapse all');
    fireEvent.click(summaryOf(a));
    expect(a.open).toBe(true);
    expect(aDays.map((d) => d.open)).toEqual([false, false]);
    expect(b.open).toBe(false);
    expect(bDays.map((d) => d.open)).toEqual([false, false]);

    fireEvent.click(summaryOf(at(aDays, 0)));
    expect(aDays.map((d) => d.open)).toEqual([true, false]);
    expect(b.open).toBe(false);

    click('Expand all');
    fireEvent.click(summaryOf(at(bDays, 1)));
    expect(at(bDays, 1).open).toBe(false);
    expect([a.open, b.open, ...aDays.map((d) => d.open), at(bDays, 0).open]).toEqual([
      true,
      true,
      true,
      true,
      true,
    ]);
  });

  it('NAV-05: Scroll to top and Scroll to bottom scroll smoothly and change no details', () => {
    const tree = renderTree();
    click('Scroll to top');
    expect(scrollTo.mock.calls).toEqual([[{ top: 0, behavior: 'smooth' }]]);
    scrollTo.mockClear();
    click('Scroll to bottom');
    expect(scrollTo.mock.calls).toEqual([[{ top: HEIGHT, behavior: 'smooth' }]]);
    expect(openStates(tree)).toEqual(inside(tree).map(() => true));
    expect(tree.outside.open).toBe(true);
  });

  it('NAV-06: with reduced motion both scroll instantly; the setting is read on each click', () => {
    reduced = true;
    renderTree();
    click('Scroll to top');
    click('Scroll to bottom');
    expect(scrollTo.mock.calls).toEqual([
      [{ top: 0, behavior: 'auto' }],
      [{ top: HEIGHT, behavior: 'auto' }],
    ]);
    scrollTo.mockClear();
    reduced = false;
    click('Scroll to top');
    expect(scrollTo.mock.calls).toEqual([[{ top: 0, behavior: 'smooth' }]]);
  });

  it('NAV-07: focusing each button shows a tooltip with its name', async () => {
    renderTree();
    expect(screen.queryByRole('tooltip')).toBeNull();
    for (const name of NAMES) {
      const button = screen.getByRole('button', { name });
      act(() => {
        button.focus();
      });
      expect(await screen.findByRole('tooltip', { name })).toBeDefined();
      act(() => {
        button.blur();
      });
    }
  });
});
