// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { USAGE } from '../../../../packages/cli/src/args.ts';
import { CliReference } from './cli-reference.tsx';

// args.ts needs only defaultStorePath from the store, whose node:sqlite cannot load in jsdom.
vi.mock('../../../../packages/store/src/index.ts', () => ({
  defaultStorePath: () => '~/.skill-scope/skill-scope.db',
}));

afterEach(cleanup);

interface Option {
  flag: string;
  text: string;
}

interface Usage {
  synopses: string[];
  options: Map<string, Option[]>;
  notes: Map<string, string[]>;
}

const OPTION_RE = /^ {2}(-\S.*?) {2,}(\S.*)$/;
const BLOCK_RE = /^Options for (\S+):$/;

/** The synopsis lines, and per command its option lines and other lines, from the CLI's usage text. */
function parseUsage(usage: string): Usage {
  const lines = usage.split('\n');
  const synopses: string[] = [];
  const options = new Map<string, Option[]>();
  const notes = new Map<string, string[]>();
  let i = lines.indexOf('Usage:') + 1;
  for (; i < lines.length && (lines[i] ?? '') !== ''; i++) synopses.push((lines[i] ?? '').trim());
  let command: string | undefined;
  for (; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const block = BLOCK_RE.exec(line);
    if (block?.[1] !== undefined) {
      command = block[1];
      options.set(command, []);
      notes.set(command, []);
      continue;
    }
    if (line.trim() === '' || command === undefined) continue;
    const option = OPTION_RE.exec(line);
    if (option?.[1] !== undefined && option[2] !== undefined) {
      options.get(command)?.push({ flag: option[1], text: option[2] });
    } else {
      notes.get(command)?.push(line.trim());
    }
  }
  return { synopses, options, notes };
}

const PARSED = parseUsage(USAGE);

/** The section that holds the h2 with this exact name. */
function sectionOf(name: string): HTMLElement {
  const heading = screen.getByRole('heading', { level: 2, name });
  const section = heading.closest('section');
  if (section === null) throw new Error(`no section holding the h2 ${name}`);
  return section;
}

describe('CliReference', () => {
  it('DOCS-01: the usage text parses into synopses, options and notes', () => {
    expect(PARSED.synopses.length).toBeGreaterThanOrEqual(6);
    expect([...PARSED.options.keys()]).toEqual(['grade', 'report', 'connect']);
    for (const [command, list] of PARSED.options) {
      expect(list.length, command).toBeGreaterThan(0);
    }
  });

  it('DOCS-02: the synopses are shown as the usage text writes them, in order', () => {
    const { container } = render(<CliReference />);
    const shown = Array.from(container.querySelectorAll('pre')).map((pre) =>
      (pre.textContent ?? '').trim(),
    );
    expect(shown).toEqual(PARSED.synopses);
  });

  it('DOCS-03: every command of the usage text has its own section', () => {
    render(<CliReference />);
    const commands = PARSED.synopses
      .map((line) => /^skill-scope ([a-z]+)\b/.exec(line)?.[1])
      .filter((name): name is string => name !== undefined);
    expect(commands).toEqual(['grade', 'report', 'connect', 'daemon']);
    for (const command of commands) {
      const section = sectionOf(`skill-scope ${command}`);
      const synopsis = PARSED.synopses.find((line) => line.startsWith(`skill-scope ${command}`));
      expect(
        Array.from(section.querySelectorAll('pre')).map((pre) => pre.textContent),
        command,
      ).toEqual([synopsis]);
    }
  });

  it('DOCS-04: each command lists exactly the options of the usage text, with their text', () => {
    render(<CliReference />);
    for (const [command, list] of PARSED.options) {
      const section = sectionOf(`skill-scope ${command}`);
      const rows = within(section)
        .getAllByRole('row')
        .slice(1)
        .map((row) => {
          const cells = within(row).getAllByRole('cell');
          return { flag: cells[0]?.textContent ?? '', text: cells[1]?.textContent ?? '' };
        });
      expect(rows, command).toEqual(list);
    }
  });

  it('DOCS-05: each note of the usage text shows in its command section', () => {
    render(<CliReference />);
    for (const [command, list] of PARSED.notes) {
      const section = sectionOf(`skill-scope ${command}`);
      for (const note of list) {
        expect(within(section).getByText(note, { exact: true }), note).toBeDefined();
      }
    }
  });

  it('DOCS-06: daemon has a section with no options table', () => {
    render(<CliReference />);
    expect(within(sectionOf('skill-scope daemon')).queryAllByRole('table')).toHaveLength(0);
  });
});
