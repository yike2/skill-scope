// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReport } from '@skill-scope/report';
import type { Report } from '@skill-scope/report';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { INSTALL_COMMAND } from '../src/install-command.ts';
import { MOCK_GRADE_OUTPUTS } from '../src/mock/grade-outputs.ts';
import { LandingPage } from './landing-page.tsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'clipboard');
});

const MOCK_REPORT = buildReport(MOCK_GRADE_OUTPUTS);
const HERO = 'See how your Skills, Subagents and Rule Files perform in real Sessions.';
const LEDE =
  'Skill Scope reads the Claude Code Sessions on your machine and gives every Skill, Subagent and Rule File instruction its own Evaluation Result, so you can see which ones help and which need changes.';
const PRIVACY =
  'Skill Scope reads and grades your Sessions on your machine. Raw Sessions and code are not uploaded to the Skill Scope server.';
const GITHUB = 'https://github.com/yike2/skill-scope';
const OPEN_RESULTS = 'Open Evaluation Results';

/** `engines.node` of the root package.json without its `>=`, such as `22.22.2`. */
function nodeVersion(): string {
  const { engines } = JSON.parse(
    readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../package.json'), 'utf8'),
  ) as { engines?: { node?: unknown } };
  const range = engines?.node;
  if (typeof range !== 'string' || !range.startsWith('>=')) {
    throw new Error('no engines.node >= range in package.json');
  }
  return range.slice(2);
}

function renderPage(loggedIn: boolean, report: Report = MOCK_REPORT): HTMLElement {
  return render(<LandingPage loggedIn={loggedIn} report={report} />).container;
}

function one<T extends Element>(found: T[], what: string): T {
  expect(found, what).toHaveLength(1);
  const [el] = found;
  if (el === undefined) throw new Error(`no ${what}`);
  return el;
}

function headerOf(container: HTMLElement): HTMLElement {
  return one(Array.from(container.querySelectorAll<HTMLElement>('header')), 'header');
}

function figureOf(container: HTMLElement): HTMLElement {
  return one(Array.from(container.querySelectorAll<HTMLElement>('figure')), 'figure');
}

/** The section that holds the h1. */
function heroOf(): HTMLElement {
  const section = screen.getByRole('heading', { level: 1 }).closest('section');
  expect(section, 'a section holding the h1').not.toBeNull();
  if (section === null) throw new Error('no hero section');
  return section;
}

function hrefOf(scope: HTMLElement, name: string): string | null {
  return one(within(scope).queryAllByRole('link', { name }), name).getAttribute('href');
}

/** Stubs navigator.clipboard.writeText to resolve, and answers the stub. */
function stubClipboard(): Mock<(text: string) => Promise<void>> {
  const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  return writeText;
}

/** The nearest ancestor of the element that holds a code element: its block. */
function blockOf(start: HTMLElement): HTMLElement {
  let el = start.parentElement;
  while (el !== null && el.querySelector('code') === null) el = el.parentElement;
  if (el === null) throw new Error('no block holding a code element');
  return el;
}

/** The one aria-live="polite" element in the button's block. */
function noteOf(button: HTMLElement): HTMLElement {
  return one(
    Array.from(blockOf(button).querySelectorAll<HTMLElement>('[aria-live="polite"]')),
    'one aria-live="polite" element in the block',
  );
}

/** The li items of the list after How it works. */
function stepItems(container: HTMLElement): HTMLElement[] {
  const heading = screen.getByRole('heading', { level: 2, name: 'How it works' });
  const list = Array.from(container.querySelectorAll('ol')).find((ol) => follows(heading, ol));
  if (list === undefined) throw new Error('no steps list');
  return Array.from(list.children).filter((el): el is HTMLElement => el.tagName === 'LI');
}

function follows(a: Node, b: Node): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

describe('LandingPage', () => {
  it('LAND-01: logged out, the header shows Log in and Register', () => {
    const container = renderPage(false);
    const header = headerOf(container);
    expect(hrefOf(header, 'Log in')).toBe('/login');
    expect(hrefOf(header, 'Register')).toBe('/register');
    expect(screen.queryAllByRole('link', { name: OPEN_RESULTS })).toHaveLength(0);
  });

  it('LAND-02: logged in, the header and the hero each hold one Open Evaluation Results link', () => {
    const container = renderPage(true);
    expect(hrefOf(headerOf(container), OPEN_RESULTS)).toBe('/results');
    expect(hrefOf(heroOf(), OPEN_RESULTS)).toBe('/results');
    expect(screen.queryAllByRole('link', { name: 'Log in' })).toHaveLength(0);
    expect(screen.queryAllByRole('link', { name: 'Register' })).toHaveLength(0);
  });

  it('LAND-03: logged out, the hero holds Register and Log in', () => {
    renderPage(false);
    const hero = heroOf();
    expect(hrefOf(hero, 'Register')).toBe('/register');
    expect(hrefOf(hero, 'Log in')).toBe('/login');
  });

  it('LAND-04: exactly one h1, with the hero sentence', () => {
    renderPage(false);
    const h1 = one(screen.queryAllByRole('heading', { level: 1 }), 'h1');
    expect(h1.textContent).toBe(HERO);
    expect(screen.getByText(LEDE)).toBeDefined();
  });

  it('LAND-05: the product picture is the ReportList inside an inert frame', () => {
    const container = renderPage(false);
    const figure = figureOf(container);
    expect(within(figure).getAllByText('Skills', { exact: true }).length).toBeGreaterThanOrEqual(1);
    const skill = within(figure).getByText('example-plugin:grilling', { exact: true });
    const frame = skill.closest('[inert]');
    expect(frame, 'an inert ancestor').not.toBeNull();
    expect(frame !== null && figure.contains(frame)).toBe(true);
    const caption = one(Array.from(figure.querySelectorAll('figcaption')), 'figcaption');
    expect(caption.textContent ?? '').toMatch(/mock data/i);
  });

  it('LAND-06: no link outside the frame points to a detail page', () => {
    const container = renderPage(false);
    const details = Array.from(container.querySelectorAll('a[href]')).filter((a) => {
      const href = a.getAttribute('href') ?? '';
      return (
        href.startsWith('/skills/') ||
        href.startsWith('/subagents/') ||
        href.startsWith('/rule-files')
      );
    });
    expect(details.length, 'detail links in the frame').toBeGreaterThan(0);
    for (const link of details) {
      expect(link.closest('[inert]'), link.getAttribute('href') ?? '').not.toBeNull();
    }
  });

  it('LAND-07: the steps list has 3 items in order with the install and skill-scope commands', () => {
    const container = renderPage(false);
    const heading = screen.getByRole('heading', { level: 2, name: 'How it works' });
    const list = Array.from(container.querySelectorAll('ol')).find((ol) => follows(heading, ol));
    expect(list, 'an ol after How it works').toBeDefined();
    if (list === undefined) throw new Error('no steps list');
    const items = Array.from(list.children).filter((el) => el.tagName === 'LI');
    expect(items).toHaveLength(3);
    const titles = [
      'Install the CLI',
      'Grade recent Sessions on your machine',
      'Read an Evaluation Result per Skill, Subagent and Rule File instruction',
    ];
    titles.forEach((title, i) => {
      expect(items[i]?.textContent ?? '', `step ${i + 1}`).toContain(title);
    });
    const commands = Array.from(list.querySelectorAll('code')).map((c) => c.textContent);
    expect(commands).toEqual([
      INSTALL_COMMAND,
      'skill-scope grade --model sonnet',
      'skill-scope report',
    ]);
    expect(items[0]?.textContent ?? '').toContain(
      `Needs Node ${nodeVersion()} or later and Claude Code.`,
    );
  });

  it('LAND-08: the privacy section says grading runs on the machine and claims nothing more', () => {
    const container = renderPage(false);
    const heading = screen.getByRole('heading', { level: 2, name: 'Grading runs on your machine' });
    const text = screen.getByText(PRIVACY);
    expect(follows(heading, text), 'the text follows the heading').toBe(true);
    const page = (container.textContent ?? '').toLowerCase();
    for (const claim of [
      'never leave',
      'daemon',
      'spending',
      'Codex',
      'Antigravity',
      'claude -p',
      'uploads your',
      'are uploaded',
    ]) {
      expect(page, claim).not.toContain(claim.toLowerCase());
    }
  });

  it('LAND-09: the GitHub link is in the footer only', () => {
    const container = renderPage(false);
    const link = one(Array.from(container.querySelectorAll(`a[href="${GITHUB}"]`)), 'GitHub link');
    expect(link.closest('footer')).not.toBeNull();
    expect(link.hasAttribute('target')).toBe(false);
  });

  it('LAND-10: an empty Report still renders the frame', () => {
    const container = renderPage(false, buildReport([]));
    const figure = figureOf(container);
    expect(
      within(figure).getByText(
        'No Evaluation Results yet. They appear after the first grading run.',
      ),
    ).toBeDefined();
  });

  it('LAND-11: no pnpm command and no clone step on the page', () => {
    const container = renderPage(false);
    for (const code of Array.from(container.querySelectorAll('code'))) {
      expect(code.textContent ?? '').not.toMatch(/^pnpm/);
    }
    const page = container.textContent ?? '';
    expect(page).not.toContain('pnpm skill-scope');
    expect(page).not.toContain('Clone the repository');
  });

  it('LAND-12: each step has one copy button that writes its own command', async () => {
    const writeText = stubClipboard();
    const container = renderPage(false);
    const items = stepItems(container);
    expect(items).toHaveLength(3);
    const steps = [
      ['Copy install command', INSTALL_COMMAND],
      ['Copy grade command', 'skill-scope grade --model sonnet'],
      ['Copy report command', 'skill-scope report'],
    ] as const;
    for (const [i, [label, command]] of steps.entries()) {
      const item = items[i];
      if (item === undefined) throw new Error(`no step ${i + 1}`);
      const buttons = within(item).queryAllByRole('button');
      expect(
        buttons.map((b) => b.textContent?.trim()),
        `step ${i + 1} buttons`,
      ).toEqual([label]);
      const button = one(buttons, `step ${i + 1} button`);
      writeText.mockClear();
      fireEvent.click(button);
      await waitFor(() => {
        expect(noteOf(button).textContent, `step ${i + 1} note`).toBe('Copied.');
      });
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(writeText).toHaveBeenCalledWith(command);
      items.forEach((other, j) => {
        if (j > i) expect(other.textContent ?? '', `step ${j + 1}`).not.toContain('Copied.');
      });
    }
    expect(items[0]?.textContent ?? '').toContain(
      `Needs Node ${nodeVersion()} or later and Claude Code.`,
    );
    expect(items[1]?.textContent ?? '').toContain(
      'Grades up to 20 Sessions from the last 7 days, skipping any changed in the last 30 minutes.',
    );
    expect(items[2]?.textContent ?? '').toContain(
      'Prints them, with the quote and Session behind each problem.',
    );
  });

  it.each([
    ['logged out', false],
    ['logged in', true],
  ])(
    'LAND-20: every code on the page has a copy button in its block that writes exactly that code’s text: %s',
    async (_what, loggedIn) => {
      const writeText = stubClipboard();
      const container = renderPage(loggedIn);
      const codes = Array.from(container.querySelectorAll<HTMLElement>('code'));
      expect(codes.length, 'code elements').toBeGreaterThanOrEqual(3);
      for (const code of codes) {
        const text = code.textContent ?? '';
        const block = blockOf(code);
        const button = one(
          within(block)
            .queryAllByRole('button')
            .filter((b) => (b.textContent ?? '').trim().startsWith('Copy')),
          `one copy button in the block of ${text}`,
        );
        writeText.mockClear();
        fireEvent.click(button);
        await waitFor(() => {
          expect(writeText).toHaveBeenCalledTimes(1);
        });
        expect(writeText).toHaveBeenCalledWith(text);
      }
      const figure = figureOf(container);
      const framed = Array.from(figure.querySelectorAll('button')).filter((b) =>
        (b.textContent ?? '').trim().startsWith('Copy'),
      );
      expect(framed, 'copy buttons in the figure').toHaveLength(0);
    },
  );
});
