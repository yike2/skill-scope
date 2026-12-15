// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReport, renderMarkdown } from '@skill-scope/report';
import type { Report } from '@skill-scope/report';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { GRADING_DEFAULTS } from '../src/grading-options.ts';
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

/** The li items of the list after Quick start. */
function stepItems(container: HTMLElement): HTMLElement[] {
  const heading = screen.getByRole('heading', { level: 2, name: 'Quick start' });
  const list = Array.from(container.querySelectorAll('ol')).find((ol) => follows(heading, ol));
  if (list === undefined) throw new Error('no steps list');
  return Array.from(list.children).filter((el): el is HTMLElement => el.tagName === 'LI');
}

function follows(a: Node, b: Node): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

/** DEFAULT_MAX_COST_USD as written in packages/cli/src/args.ts, such as `5`. */
function cliCostCap(): string {
  const source = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), '../../../packages/cli/src/args.ts'),
    'utf8',
  );
  const match = /export const DEFAULT_MAX_COST_USD = (\d+(?:\.\d+)?);/.exec(source);
  if (match?.[1] === undefined) throw new Error('no DEFAULT_MAX_COST_USD in args.ts');
  return match[1];
}

/** The section that holds the h2 with this exact name. */
function sectionOf(name: string): HTMLElement {
  const heading = screen.getByRole('heading', { level: 2, name });
  const section = heading.closest('section');
  if (section === null) throw new Error(`no section holding the h2 ${name}`);
  return section;
}

/** The trimmed text of each badge in the scope, in order. */
function badgeTexts(scope: HTMLElement): string[] {
  return Array.from(scope.querySelectorAll('[data-slot="badge"]')).map((b) =>
    (b.textContent ?? '').trim(),
  );
}

/** The li children of a list. */
function itemsOf(list: Element): HTMLElement[] {
  return Array.from(list.children).filter((el): el is HTMLElement => el.tagName === 'LI');
}

/** The first ol that follows the element. */
function listAfter(container: HTMLElement, start: Element): HTMLOListElement {
  const list = Array.from(container.querySelectorAll('ol')).find((ol) => follows(start, ol));
  if (list === undefined) throw new Error(`no ol after ${start.textContent ?? ''}`);
  return list;
}

/** The violated instruction of the mock data that the landing example shows. */
function mockExample(): {
  path: string;
  quote: string;
  reason: string;
  cause: string;
  change: string;
  why: string;
} {
  for (const output of MOCK_GRADE_OUTPUTS) {
    if (output.status !== 'graded') continue;
    for (const result of output.results) {
      if (result.target.kind !== 'rule_file' || !('instructions' in result)) continue;
      for (const i of result.instructions) {
        if (
          i.quote === 'Run the tests before every commit.' &&
          i.adherence === 'violated' &&
          i.cause !== undefined &&
          i.suggestion !== undefined
        ) {
          return {
            path: result.target.path,
            quote: i.quote,
            reason: i.reason,
            cause: i.cause,
            change: i.suggestion.change,
            why: i.suggestion.reason,
          };
        }
      }
    }
  }
  throw new Error('no violated "Run the tests before every commit." in MOCK_GRADE_OUTPUTS');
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
    const heading = screen.getByRole('heading', { level: 2, name: 'Quick start' });
    const list = Array.from(container.querySelectorAll('ol')).find((ol) => follows(heading, ol));
    expect(list, 'an ol after Quick start').toBeDefined();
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
    expect(commands).toEqual([INSTALL_COMMAND, 'skill-scope grade', 'skill-scope report']);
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
      ['Copy grade command', 'skill-scope grade'],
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
  it.each([
    ['logged out', false],
    ['logged in', true],
  ])('LAND-13: the header’s Page nav links to the sections, in order: %s', (_what, loggedIn) => {
    const container = renderPage(loggedIn);
    const header = headerOf(container);
    const nav = one(within(header).queryAllByRole('navigation', { name: 'Page' }), 'Page nav');
    const links = within(nav).queryAllByRole('link');
    expect(links.map((a) => [a.textContent?.trim(), a.getAttribute('href')])).toEqual([
      ['What gets evaluated', '#what-gets-evaluated'],
      ['Quick start', '#quick-start'],
      ['What it is, and is not', '#faq'],
    ]);
    const targets = [
      ['what-gets-evaluated', 'What gets evaluated'],
      ['quick-start', 'Quick start'],
      ['faq', 'What it is, and what it is not'],
    ] as const;
    for (const [id, heading] of targets) {
      const target = one(Array.from(container.querySelectorAll<HTMLElement>(`[id="${id}"]`)), id);
      const h2 = screen.getByRole('heading', { level: 2, name: heading });
      expect(target === h2 || target.contains(h2), `#${id} holds the h2 ${heading}`).toBe(true);
    }
    for (const a of Array.from(container.querySelectorAll('a[href^="#"]'))) {
      const id = (a.getAttribute('href') ?? '').slice(1);
      expect(container.querySelector(`[id="${id}"]`), `#${id} exists`).not.toBeNull();
    }
    expect(nav.querySelector(`a[href="${GITHUB}"]`)).toBeNull();
    for (const name of ['Log in', 'Register', OPEN_RESULTS]) {
      expect(within(nav).queryAllByRole('link', { name }), name).toHaveLength(0);
    }
  });

  it('LAND-14: the stats row shows the real defaults, and $5 matches the CLI', () => {
    const container = renderPage(false);
    const figure = figureOf(container);
    const { days, limit, skipChangedWithinMinutes } = GRADING_DEFAULTS;
    const stats = [
      [`${days} days`, `Sessions from the last ${days} days are graded, newest first.`],
      [`${limit}`, 'Sessions at most per run.'],
      [
        `${skipChangedWithinMinutes} min`,
        'A Session whose log changed more recently is skipped, as it may still be in use.',
      ],
      [`$${cliCostCap()}`, 'The estimated-cost cap of a run, unless you set another in the CLI.'],
    ] as const;
    const list = Array.from(container.querySelectorAll('ul')).find((ul) =>
      within(ul as HTMLElement).queryByText(stats[0][1]),
    );
    expect(list, 'a ul holding the first stat').toBeDefined();
    if (list === undefined) throw new Error('no stats list');
    expect(figure.contains(list), 'the stats list is outside the figure').toBe(false);
    expect(follows(figure, list), 'the stats list follows the figure').toBe(true);
    const evaluated = screen.getByRole('heading', { level: 2, name: 'What gets evaluated' });
    expect(follows(list, evaluated), 'the stats list comes before What gets evaluated').toBe(true);
    const items = itemsOf(list);
    expect(items).toHaveLength(4);
    stats.forEach(([number, line], i) => {
      const item = items[i];
      if (item === undefined) throw new Error(`no stat ${i + 1}`);
      expect(within(item).getByText(number, { exact: true }), `stat ${i + 1} number`).toBeDefined();
      expect(within(item).getByText(line, { exact: true }), `stat ${i + 1} line`).toBeDefined();
    });
    const note = screen.getByText(
      'These are the defaults. Change the first three for each run in the CLI or on the web page.',
    );
    expect(follows(list, note), 'the note follows the list').toBe(true);
  });

  it('LAND-15: What gets evaluated shows three cards with readable label badges and no counts', () => {
    renderPage(false);
    const section = sectionOf('What gets evaluated');
    expect(
      within(section).getByText(
        'Each one gets its own Evaluation Result, from the Sessions it showed up in.',
      ),
    ).toBeDefined();
    const cards = [
      [
        'Skill',
        'A packaged instruction set the agent loads when a task matches. Was it used when it should have been, and followed once loaded?',
        ['used as needed', 'missed', 'unwarranted', 'not relevant', 'followed', 'not followed'],
      ],
      [
        'Subagent',
        'A named agent the main agent can delegate a task to. Was it called when it should have been, and did it do the task well?',
        ['used as needed', 'missed', 'unwarranted', 'not relevant', 'done well', 'done poorly'],
      ],
      [
        'Rule File instruction',
        'Each instruction in a file loaded in every Session, such as CLAUDE.md or AGENTS.md, graded on its own.',
        ['followed', 'violated', 'not applicable'],
      ],
    ] as const;
    const h3s = within(section).queryAllByRole('heading', { level: 3 });
    expect(h3s.map((h) => h.textContent)).toEqual(cards.map(([title]) => title));
    cards.forEach(([title, sentence, labels], i) => {
      const card = h3s[i]?.closest<HTMLElement>('[data-slot="card"]');
      if (card === null || card === undefined) throw new Error(`no card for ${title}`);
      expect(within(card).getByText(sentence), `${title} sentence`).toBeDefined();
      expect(badgeTexts(card), `${title} badges`).toEqual([...labels]);
    });
    const badges = badgeTexts(section);
    for (const badge of badges) expect(badge, 'a badge without a count').not.toMatch(/\d/);
    expect(badges).not.toContain('cannot judge');
    expect(section.textContent ?? '').not.toMatch(/[a-z]+_[a-z_]+/);
  });

  it('LAND-16: What does a result show? shows the mock example, as the Grader writes it', () => {
    renderPage(false);
    const example = mockExample();
    const section = sectionOf('What does a result show?');
    expect(
      within(section).getByText(
        'Where the problem is, why it likely happened, and what to change.',
      ),
    ).toBeDefined();
    const h3s = within(section).queryAllByRole('heading', { level: 3 });
    expect(h3s.map((h) => h.textContent)).toEqual(['The instruction', 'Its Evaluation Result']);
    const fileName = example.path.split('/').at(-1) ?? '';
    expect(within(section).getByText(`In ${fileName}:`)).toBeDefined();
    const quote = one(
      Array.from(section.querySelectorAll('pre')).filter((p) => p.textContent === example.quote),
      'a pre holding the quote',
    );
    expect(quote.textContent).toBe(example.quote);
    const badge = one(
      Array.from(section.querySelectorAll<HTMLElement>('[data-slot="badge"]')),
      'one badge',
    );
    expect(badge.textContent?.trim()).toBe('violated');
    expect(badge.getAttribute('data-variant')).toBe('bad');
    expect(within(section).getByText(example.reason)).toBeDefined();
    const dl = one(Array.from(section.querySelectorAll('dl')), 'dl');
    const terms = Array.from(dl.querySelectorAll('dt')).map((dt) => dt.textContent?.trim());
    expect(terms).toEqual(['Likely cause', 'Suggested change']);
    const answers = Array.from(dl.querySelectorAll('dd')).map((dd) => dd.textContent ?? '');
    expect(answers).toHaveLength(2);
    expect(answers[0]?.trim()).toBe(example.cause);
    expect(answers[1] ?? '').toContain(example.change);
    expect(answers[1] ?? '').toContain(`Why: ${example.why}`);
    expect(
      within(section).getByText('An example from the mock data, in the format the Grader writes.'),
    ).toBeDefined();
    expect(section.textContent ?? '').not.toContain(example.path);
    expect(section.querySelectorAll('figure')).toHaveLength(0);
    expect(section.querySelectorAll('code')).toHaveLength(0);
  });

  it('LAND-17: What runs where? shows the two modes as two lists of four boxes', () => {
    const container = renderPage(false);
    const section = sectionOf('What runs where?');
    const modes = [
      [
        'Local mode',
        [
          ['Session logs', 'Claude Code writes them on your machine.'],
          ['skill-scope grade', 'Picks recent Sessions and grades them with your own Claude Code.'],
          ['Local store', '~/.skill-scope/skill-scope.db on your machine.'],
          ['skill-scope report', 'Prints the Evaluation Results as Markdown.'],
        ],
      ],
      [
        'Runtime connected mode',
        [
          ['Web page', 'You pick a Runtime, the model and the limits, and start grading.'],
          ['Server', 'Passes the request to that Runtime.'],
          ['Runtime daemon', 'Grades on your machine, as in local mode, then uploads the results.'],
          ['Web page', 'Shows the Evaluation Results the server received.'],
        ],
      ],
    ] as const;
    const h3s = within(section).queryAllByRole('heading', { level: 3 });
    expect(h3s.map((h) => h.textContent)).toEqual(modes.map(([mode]) => mode));
    const howItWorks = screen.getByRole('heading', { level: 2, name: 'Quick start' });
    modes.forEach(([mode, boxes], m) => {
      const h3 = h3s[m];
      if (h3 === undefined) throw new Error(`no h3 ${mode}`);
      const list = listAfter(container, h3);
      expect(section.contains(list), `${mode} list in the section`).toBe(true);
      expect(follows(list, howItWorks), `${mode} list before Quick start`).toBe(true);
      const items = itemsOf(list);
      expect(items, `${mode} boxes`).toHaveLength(4);
      boxes.forEach(([title, line], i) => {
        const item = items[i];
        if (item === undefined) throw new Error(`no box ${i + 1} in ${mode}`);
        expect(within(item).getByText(title, { exact: true }), `${mode} ${i + 1}`).toBeDefined();
        expect(within(item).getByText(line, { exact: true }), `${mode} ${i + 1}`).toBeDefined();
      });
    });
    expect(section.querySelectorAll('code')).toHaveLength(0);
    for (const svg of Array.from(section.querySelectorAll('svg'))) {
      expect(svg.getAttribute('aria-hidden'), 'an icon in What runs where?').toBe('true');
    }
    expect(section.textContent ?? '').not.toContain('not uploaded to the Skill Scope server');
    expect(container.textContent ?? '').not.toContain('by machine and day');
  });

  it('LAND-18: the FAQ asks its eight questions in order, and grading runs with the user’s own Claude Code', () => {
    const container = renderPage(false);
    const cap = `$${cliCostCap()}`;
    const section = sectionOf('What it is, and what it is not');
    const faq = [
      [
        'Is it a test runner for Skills?',
        'No. It grades the Sessions you already had with your coding agent. You cannot write test tasks or run experiments in Skill Scope.',
      ],
      ['Which agents does it read?', 'Claude Code.'],
      [
        'Does it slow my agent down?',
        'No. Skill Scope adds nothing to the agent. It reads the Session logs only when you start grading, never on its own.',
      ],
      [
        'How is grading run?',
        'On your machine, with your own Claude Code: haiku by default, or the model you choose.',
      ],
      [
        'What does the Skill Scope server receive?',
        'Only in Runtime connected mode: the Evaluation Results. The text the Grader wrote (quotes, reasons, causes, suggestions) goes with them only if you said yes when you connected the machine; the default is no. Raw Sessions and code are not sent.',
      ],
      [
        'What does grading cost?',
        `Each run shows its estimated cost and stops starting Sessions once it reaches ${cap}, unless you set --max-cost in the CLI; runs started on the web page use ${cap}. The estimated cost is the API price of the tokens; with a Claude subscription it is not money charged.`,
      ],
      [
        'Does it compare versions of a Skill?',
        'No. Results are not split by version of a Skill, Subagent or Rule File.',
      ],
      [
        'Is there a team view?',
        'No. Each account sees only the Evaluation Results of its own Runtimes.',
      ],
    ] as const;
    const dl = one(Array.from(section.querySelectorAll('dl')), 'FAQ dl');
    const pairs = Array.from(dl.querySelectorAll('dt')).map((dt) => {
      let dd = dt.nextElementSibling;
      while (dd !== null && dd.tagName !== 'DD') dd = dd.nextElementSibling;
      return [dt.textContent?.trim(), dd?.textContent?.trim()];
    });
    expect(pairs).toEqual(faq.map(([q, a]) => [q, a]));
    const page = (container.textContent ?? '').toLowerCase();
    for (const claim of ['Anthropic', 'API key', 'sent to the model']) {
      expect(page, claim).not.toContain(claim.toLowerCase());
    }
  });

  it.each([
    ['logged out', false],
    ['logged in', true],
  ])('LAND-19: the final call to action: %s', (_what, loggedIn) => {
    renderPage(loggedIn);
    const section = sectionOf('Grade your first Sessions.');
    const faq = screen.getByRole('heading', { level: 2, name: 'What it is, and what it is not' });
    expect(follows(faq, section), 'the call to action follows the FAQ').toBe(true);
    expect(within(section).getByText('It takes one install and one command.')).toBeDefined();
    const links = within(section)
      .queryAllByRole('link')
      .map((a) => [a.textContent?.trim(), a.getAttribute('href')]);
    expect(links).toEqual(
      loggedIn
        ? [[OPEN_RESULTS, '/results']]
        : [
            ['Register', '/register'],
            ['Log in', '/login'],
          ],
    );
  });

  it('LAND-21: the sections come in order, the first five numbered outside their headings', () => {
    const container = renderPage(false);
    const names = [
      'What gets evaluated',
      'What does a result show?',
      'What runs where?',
      'Quick start',
      'Grading runs on your machine',
      'What it is, and what it is not',
      'Grade your first Sessions.',
    ];
    const h2s = screen.queryAllByRole('heading', { level: 2 });
    expect(h2s.map((h) => h.textContent)).toEqual(names);
    names.forEach((name, i) => {
      const h2 = h2s[i];
      if (h2 === undefined) throw new Error(`no h2 ${name}`);
      const section = sectionOf(name);
      const numbers = Array.from(section.querySelectorAll('span')).filter((s) =>
        /^\d\d$/.test((s.textContent ?? '').trim()),
      );
      if (i < 5) {
        const number = one(numbers, `the number of ${name}`);
        expect(number.textContent?.trim()).toBe(`0${i + 1}`);
        expect(h2.contains(number), `${name} number outside the h2`).toBe(false);
        expect(follows(number, h2), `${name} number before the h2`).toBe(true);
      } else {
        expect(numbers, `no number for ${name}`).toHaveLength(0);
      }
    });
    const steps = listAfter(
      container,
      screen.getByRole('heading', { level: 2, name: 'Quick start' }),
    );
    const web = screen.getByRole('heading', { level: 3, name: 'Or grade from the web page' });
    expect(sectionOf('Quick start').contains(web)).toBe(true);
    expect(follows(steps, web), 'the web call to action follows the steps').toBe(true);
  });

  it.each([
    [
      'logged out',
      false,
      [
        ['Register', '/register'],
        ['Read how to connect', '/docs/connect'],
      ],
    ],
    [
      'logged in',
      true,
      [
        ['Open Runtimes', '/runtimes'],
        ['Read how to connect', '/docs/connect'],
      ],
    ],
  ])('LAND-22: Quick start offers the web flow as buttons: %s', (_what, loggedIn, expected) => {
    renderPage(loggedIn as boolean);
    const web = screen.getByRole('heading', { level: 3, name: 'Or grade from the web page' });
    const card = web.closest('[data-slot="card"]');
    expect(card, 'a card holding the web call to action').not.toBeNull();
    if (card === null) throw new Error('no card');
    expect(card.textContent ?? '').toContain(
      loggedIn
        ? 'Connect the machine from the Runtimes page and start grading there.'
        : 'Register, then connect the machine from the Runtimes page and start grading there.',
    );
    const links = within(card as HTMLElement)
      .queryAllByRole('link')
      .map((a) => [a.textContent?.trim(), a.getAttribute('href')]);
    expect(links).toEqual(expected);
    for (const a of within(card as HTMLElement).queryAllByRole('link')) {
      expect(a.getAttribute('data-slot'), 'a button link').toBe('button');
    }
  });

  it('LAND-23: Quick start shows a sample of what report prints, from the same Markdown', () => {
    const container = renderPage(false);
    const section = sectionOf('Quick start');
    const sample = one(Array.from(section.querySelectorAll('pre')), 'the sample output');
    expect(sample.closest('figure'), 'outside the product figure').toBeNull();
    const markdown = renderMarkdown(MOCK_REPORT).split('\n');
    const heading = markdown.find((line) => line.startsWith('### `'));
    expect(heading, 'an object heading in the Markdown').toBeDefined();
    const text = sample.textContent ?? '';
    expect(text).toContain('$ skill-scope report');
    expect(text).toContain(markdown[0] ?? 'no title');
    expect(text).toContain(heading ?? 'no heading');
    expect(follows(stepItems(container).at(-1) ?? section, sample)).toBe(true);
  });
});
