// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from './theme-provider.tsx';
import { ThemeSwitch } from './theme-switch.tsx';

const CHOICES = ['System', 'Light', 'Dark'] as const;
type Choice = (typeof CHOICES)[number];

/** jsdom has no matchMedia: answer prefers-color-scheme with the test's system scheme. */
function stubSystemScheme(scheme: 'light' | 'dark'): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn(
      (query: string) =>
        ({
          matches: query.includes('prefers-color-scheme: dark') && scheme === 'dark',
          media: query,
          onchange: null,
          addListener: () => {},
          removeListener: () => {},
          addEventListener: () => {},
          removeEventListener: () => {},
          dispatchEvent: () => false,
        }) as MediaQueryList,
    ),
  });
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.className = '';
});

function renderSwitch(): void {
  render(
    <ThemeProvider>
      <ThemeSwitch />
    </ThemeProvider>,
  );
}

function radio(name: Choice): HTMLElement {
  return screen.getByRole('radio', { name });
}

/** Waits until exactly this choice is selected. */
async function expectSelected(choice: Choice): Promise<void> {
  await waitFor(() => {
    for (const name of CHOICES) {
      expect(radio(name).getAttribute('aria-checked'), name).toBe(
        name === choice ? 'true' : 'false',
      );
    }
  });
}

function isDark(): boolean {
  return document.documentElement.classList.contains('dark');
}

describe('ThemeSwitch', () => {
  it('THEME-01: with no saved choice and a light system, System is selected and the page is light', async () => {
    stubSystemScheme('light');
    renderSwitch();
    await expectSelected('System');
    expect(isDark()).toBe(false);
  });

  it('THEME-02: with no saved choice and a dark system, System is selected and the page is dark', async () => {
    stubSystemScheme('dark');
    renderSwitch();
    await expectSelected('System');
    await waitFor(() => {
      expect(isDark()).toBe(true);
    });
  });

  it('THEME-03: choosing Dark on a light system makes the page dark and saves it', async () => {
    stubSystemScheme('light');
    renderSwitch();
    await expectSelected('System');
    fireEvent.click(radio('Dark'));
    await expectSelected('Dark');
    await waitFor(() => {
      expect(isDark()).toBe(true);
    });
    expect(localStorage.getItem('theme')).toBe('dark');
  });

  it('THEME-04: choosing Light on a dark system makes the page light and saves it', async () => {
    stubSystemScheme('dark');
    renderSwitch();
    await expectSelected('System');
    await waitFor(() => {
      expect(isDark()).toBe(true);
    });
    fireEvent.click(radio('Light'));
    await expectSelected('Light');
    await waitFor(() => {
      expect(isDark()).toBe(false);
    });
    expect(localStorage.getItem('theme')).toBe('light');
  });

  it('THEME-05: choosing System after Light follows the system again', async () => {
    stubSystemScheme('dark');
    renderSwitch();
    await expectSelected('System');
    fireEvent.click(radio('Light'));
    await expectSelected('Light');
    fireEvent.click(radio('System'));
    await expectSelected('System');
    await waitFor(() => {
      expect(isDark()).toBe(true);
    });
    expect(localStorage.getItem('theme')).toBe('system');
  });

  it('THEME-06: a saved light choice wins over a dark system', async () => {
    localStorage.setItem('theme', 'light');
    stubSystemScheme('dark');
    renderSwitch();
    await expectSelected('Light');
    expect(isDark()).toBe(false);
  });

  it('THEME-07: a saved dark choice wins over a light system', async () => {
    localStorage.setItem('theme', 'dark');
    stubSystemScheme('light');
    renderSwitch();
    await expectSelected('Dark');
    await waitFor(() => {
      expect(isDark()).toBe(true);
    });
  });

  it('THEME-08: clicking the selected choice keeps it selected', async () => {
    stubSystemScheme('light');
    renderSwitch();
    await expectSelected('System');
    fireEvent.click(radio('System'));
    await expectSelected('System');
    expect([null, 'system']).toContain(localStorage.getItem('theme'));
    fireEvent.click(radio('Dark'));
    fireEvent.click(radio('Dark'));
    await expectSelected('Dark');
    expect(localStorage.getItem('theme')).toBe('dark');
    await waitFor(() => {
      expect(isDark()).toBe(true);
    });
  });
});
