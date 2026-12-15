// @vitest-environment jsdom
import { LABEL_DESCRIPTIONS } from '@skill-scope/report';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Labels } from './docs-content.tsx';

afterEach(cleanup);

/** The section under the h2 with this name. */
function sectionOf(title: string): HTMLElement {
  const section = screen.getByRole('heading', { level: 2, name: title }).closest('section');
  if (section === null) throw new Error(`no section ${title}`);
  return section;
}

/** [term, meaning] text of each body row of the section's table. */
function rows(section: HTMLElement): [string, string][] {
  return [...section.querySelectorAll('tbody tr')].map((tr) => {
    const [term, meaning] = [...tr.querySelectorAll('td')].map((td) => td.textContent ?? '');
    return [term ?? '', meaning ?? ''];
  });
}

/** The shared descriptions of a field, cannot_judge left out, as [label text, description]. */
function shared(field: keyof typeof LABEL_DESCRIPTIONS): [string, string][] {
  return Object.entries(LABEL_DESCRIPTIONS[field])
    .filter(([label]) => label !== 'cannot_judge')
    .map(([label, text]) => [label.replaceAll('_', ' '), text]);
}

describe('/docs Labels page (#145)', () => {
  it('DL-01 each table lists the labels of its field with the shared descriptions', () => {
    render(<Labels />);

    expect(rows(sectionOf('Invocation: Skills and Subagents'))).toEqual(shared('invocation'));
    expect(rows(sectionOf('Execution: Skills and Subagents'))).toEqual(shared('execution'));
    expect(rows(sectionOf('Adherence: Rule File instructions'))).toEqual(shared('adherence'));
  });

  it('DL-02 explains cannot judge with the shared description', () => {
    render(<Labels />);

    expect(sectionOf('Problems and cannot judge').textContent).toContain(
      LABEL_DESCRIPTIONS.invocation.cannot_judge,
    );
  });

  it('DL-03 shows plain badges: the meaning is already in the next cell', () => {
    render(<Labels />);

    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
});
