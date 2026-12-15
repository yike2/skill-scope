// @vitest-environment jsdom
import type {
  EvaluationResult,
  GradedSession,
  GradeOutput,
  InstructionResult,
  SkillResult,
  SubagentResult,
} from '@skill-scope/grader';
import { buildReport } from '@skill-scope/report';
import type { ObjectSummary, Occurrence, Report, RuleFileSummary } from '@skill-scope/report';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MOCK_GRADE_OUTPUTS } from '../src/mock/grade-outputs.ts';
import type { DayNode, MachineNode } from '../src/report-tree.ts';
import { ObjectDetail } from './object-detail.tsx';

afterEach(() => {
  cleanup();
});

const MOCK_REPORT = buildReport(MOCK_GRADE_OUTPUTS);
const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';
const HTML_REASON = '<img src=x onerror=alert(1)><script>alert(1)</script>';
const GRADER_FAILED_REASON = 'The Grader could not produce a valid result for this object.';
const CLAUDE_MD = '/home/user/example/CLAUDE.md';
const AGENTS_MD = '/home/user/example/AGENTS.md';

function mockSkill(name: string): ObjectSummary {
  const found = MOCK_REPORT.skills.find((s) => s.name === name);
  expect(found, `Skill ${name} in the Mock Report`).toBeDefined();
  if (found === undefined) throw new Error(`Skill ${name} missing from the Mock Report`);
  return found;
}

function mockSubagent(name: string): ObjectSummary {
  const found = MOCK_REPORT.subagents.find((s) => s.name === name);
  expect(found, `Subagent ${name} in the Mock Report`).toBeDefined();
  if (found === undefined) throw new Error(`Subagent ${name} missing from the Mock Report`);
  return found;
}

function mockRuleFile(path: string): RuleFileSummary {
  const found = MOCK_REPORT.ruleFiles.find((r) => r.path === path);
  expect(found, `Rule File ${path} in the Mock Report`).toBeDefined();
  if (found === undefined) throw new Error(`Rule File ${path} missing from the Mock Report`);
  return found;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function textOf(container: HTMLElement): string {
  return container.textContent ?? '';
}

/** What a user sees: whitespace collapsed to one space and trimmed. */
function seen(node: Node): string {
  return (node.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** The properties panel: the single aside of the page. */
function panelOf(container: HTMLElement): HTMLElement {
  const asides = Array.from(container.querySelectorAll('aside'));
  expect(asides, 'one properties panel').toHaveLength(1);
  const [aside] = asides;
  if (aside === undefined) throw new Error('no properties panel');
  return aside;
}

/** The text of the dd that follows the dt whose text is exactly this term, in the panel. */
function property(container: HTMLElement, term: string): string {
  const dts = Array.from(panelOf(container).querySelectorAll('dt')).filter(
    (dt) => seen(dt) === term,
  );
  expect(dts, `property ${term}`).toHaveLength(1);
  const dd = dts[0]?.nextElementSibling;
  expect(dd?.tagName, `dd after ${term}`).toBe('DD');
  return dd === null || dd === undefined ? '' : seen(dd);
}

/** The text after the properties panel's text, so the problems part is matched on its own. */
function mainText(container: HTMLElement): string {
  const text = textOf(container);
  const panel = textOf(panelOf(container));
  const at = text.indexOf(panel);
  expect(at, 'panel text in the page text').toBeGreaterThanOrEqual(0);
  return text.slice(at + panel.length);
}

/** The text under each h4 heading whose text is exactly this term (its following siblings), in
 *  order. */
function termValues(container: HTMLElement, term: string): string[] {
  return Array.from(container.querySelectorAll('h4'))
    .filter((h4) => seen(h4) === term)
    .map((h4) => {
      const parts: string[] = [];
      for (let el = h4.nextElementSibling; el !== null; el = el.nextElementSibling) {
        if (/^H[1-6]$/.test(el.tagName)) break;
        parts.push(seen(el));
      }
      return parts.join(' ');
    });
}

/** The deepest element whose text is exactly this. */
function elementWithText(container: HTMLElement, text: string): Element {
  const found = Array.from(container.querySelectorAll('*')).filter(
    (el) => seen(el) === text && !Array.from(el.children).some((child) => seen(child) === text),
  );
  expect(found, `an element with text ${text}`).toHaveLength(1);
  const [el] = found;
  if (el === undefined) throw new Error(`no element with text ${text}`);
  return el;
}

/** The badge texts after the Session id line and before that occurrence's reason. */
function occurrenceBadges(container: HTMLElement, sessionId: string, reason: string): string[] {
  const session = elementWithText(container, `Session ${sessionId}`);
  const reasonEl = elementWithText(container, reason);
  return Array.from(container.querySelectorAll('[data-slot="badge"]'))
    .filter((badge) => isBefore(session, badge) && isBefore(badge, reasonEl))
    .map(seen);
}

function isBefore(a: Node, b: Node): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

function expectTitle(name: string): void {
  const titles = screen
    .getAllByRole('heading', { level: 1 })
    .filter((h) => h.textContent?.includes(name));
  expect(titles.length, `a heading holding ${name}`).toBeGreaterThanOrEqual(1);
}

function expectBackLink(): void {
  const backs = screen.queryAllByRole('link', { name: 'Evaluation Results' });
  expect(backs, 'a link named Evaluation Results').toHaveLength(1);
  expect(backs[0]?.getAttribute('href')).toBe('/results');
}

function occurrenceOf(occurrences: Occurrence[], sessionId: string): Occurrence {
  const found = occurrences.find((o) => o.sessionId === sessionId);
  if (found === undefined) throw new Error(`no occurrence in Session ${sessionId}`);
  return found;
}

/** The breadcrumb nav of the page. */
function breadcrumbOf(container: HTMLElement): HTMLElement {
  const navs = Array.from(container.querySelectorAll<HTMLElement>('nav[aria-label="breadcrumb"]'));
  expect(navs, 'one breadcrumb').toHaveLength(1);
  const [nav] = navs;
  if (nav === undefined) throw new Error('no breadcrumb');
  return nav;
}

/** The breadcrumb: Evaluation Results › Kind › name, with one link back to /results and the name current. */
function expectBreadcrumb(container: HTMLElement, kindTitle: string, name: string): void {
  const nav = breadcrumbOf(container);
  expect(seen(nav)).toMatch(
    new RegExp(`^Evaluation Results\\s*${escapeRegExp(kindTitle)}\\s*${escapeRegExp(name)}$`),
  );
  const links = Array.from(nav.querySelectorAll('a[href]'));
  expect(links.map((a) => [seen(a), a.getAttribute('href')])).toEqual([
    ['Evaluation Results', '/results'],
  ]);
  const current = Array.from(nav.querySelectorAll('[aria-current="page"]'));
  expect(current.map(seen)).toEqual([name]);
}

/** The terms of the properties panel, in order. */
function panelTerms(container: HTMLElement): string[] {
  return Array.from(panelOf(container).querySelectorAll('dt')).map(seen);
}

/** The dd that follows the dt whose text is exactly this term, in the panel. */
function propertyDd(container: HTMLElement, term: string): HTMLElement {
  const dts = Array.from(panelOf(container).querySelectorAll('dt')).filter(
    (dt) => seen(dt) === term,
  );
  expect(dts, `property ${term}`).toHaveLength(1);
  const dd = dts[0]?.nextElementSibling;
  expect(dd?.tagName, `dd after ${term}`).toBe('DD');
  if (!(dd instanceof HTMLElement)) throw new Error(`no dd after ${term}`);
  return dd;
}

/** The badges inside an element, as [text, tone] pairs in document order. */
function badgesIn(el: Element): [string, string | null][] {
  return Array.from(el.querySelectorAll('[data-slot="badge"]')).map((badge) => [
    seen(badge),
    badge.getAttribute('data-variant'),
  ]);
}

/** The badges after the Session id line and before that occurrence's reason, with tones. */
function occurrenceBadgeTones(
  container: HTMLElement,
  sessionId: string,
  reason: string,
): [string, string | null][] {
  const session = elementWithText(container, `Session ${sessionId}`);
  const reasonEl = elementWithText(container, reason);
  return Array.from(container.querySelectorAll('[data-slot="badge"]'))
    .filter((badge) => isBefore(session, badge) && isBefore(badge, reasonEl))
    .map((badge) => [seen(badge), badge.getAttribute('data-variant')]);
}

/** The cards that hold a "Problem N" level-2 heading, one per heading. */
function problemCards(container: HTMLElement): HTMLElement[] {
  const headings = screen
    .queryAllByRole('heading', { level: 2 })
    .filter((h) => /^Problem \d+$/.test(seen(h)));
  const cards = headings.map((h) => h.closest<HTMLElement>('[data-slot="card"]'));
  for (const [i, card] of cards.entries()) expect(card, `card of Problem ${i + 1}`).toBeTruthy();
  const found = cards.filter((card): card is HTMLElement => card !== null);
  expect(new Set(found).size, 'one card per problem').toBe(headings.length);
  expect(found.every((card) => container.contains(card))).toBe(true);
  return found;
}

const RAW_VALUES = [
  'not_relevant',
  'used_as_needed',
  'not_followed',
  'done_well',
  'done_poorly',
  'not_applicable',
  'cannot_judge',
  'cannot judge',
];

// --- #104: results uploaded without text (reason '') ---
// The stripping below is written out here rather than imported from MOCK_GRADE_OUTPUTS_WITHOUT_TEXT,
// so these component tests do not depend on the mock they would otherwise share a bug with.

const NOTE =
  'The text of these results was not uploaded. The detailed report is on the machine that graded them: give this prompt to your coding agent there.';
const GRILLING_QUOTE = 'Use when the user wants a plan stress-tested before any code is written.';
const NO_CONSENT_CLAUDE_MD = '~/example/CLAUDE.md';

/** A Skill or Subagent result as uploaded without consent: reason '', no quote, cause or suggestion. */
function agentWithoutText<R extends SkillResult | SubagentResult>(result: R): R {
  const copy: R = { ...result, reason: '' };
  delete copy.quote;
  delete copy.cause;
  delete copy.suggestion;
  return copy;
}

/** An instruction as uploaded without consent: quote and reason '', no cause or suggestion. */
function instructionWithoutText(instruction: InstructionResult): InstructionResult {
  const copy: InstructionResult = { ...instruction, quote: '', reason: '' };
  delete copy.cause;
  delete copy.suggestion;
  return copy;
}

function resultWithoutText(result: EvaluationResult): EvaluationResult {
  if (result.target.kind === 'rule_file' && 'instructions' in result) {
    return { ...result, reason: '', instructions: result.instructions.map(instructionWithoutText) };
  }
  if ('invocation' in result) return agentWithoutText(result);
  throw new Error('unknown result');
}

/** The result with this Rule File path replaced; other results unchanged. */
function withPath(result: EvaluationResult, from: string, to: string): EvaluationResult {
  if (!('instructions' in result) || result.target.path !== from) return result;
  return { ...result, target: { ...result.target, path: to } };
}

function outputWithoutText(output: GradeOutput): GradeOutput {
  if (output.status === 'skipped') return output;
  return { ...output, results: output.results.map(resultWithoutText) };
}

/** The Mock Report as built from the mock Grader outputs with every text removed. */
const NO_TEXT_REPORT = buildReport(MOCK_GRADE_OUTPUTS.map(outputWithoutText));

function gradedOf(sessionId: string, results: EvaluationResult[]): GradedSession {
  return {
    status: 'graded',
    sessionId,
    grader: { model: 'sonnet', promptVersion: 'mock00000001' },
    usage: [],
    results,
  };
}

/** The mock Grader result in this Session for this Skill, Subagent or Rule File path. */
function mockResult(sessionId: string, name: string): EvaluationResult {
  const output = MOCK_GRADE_OUTPUTS.find((o) => o.sessionId === sessionId);
  if (output === undefined || output.status !== 'graded') throw new Error(`no graded ${sessionId}`);
  const found = output.results.find(
    (r) => (r.target.kind === 'rule_file' ? r.target.path : r.target.name) === name,
  );
  if (found === undefined) throw new Error(`no result for ${name} in ${sessionId}`);
  return found;
}

function mockAgent(sessionId: string, name: string): SkillResult | SubagentResult {
  const found = mockResult(sessionId, name);
  if (!('invocation' in found)) throw new Error(`${name} is not a Skill or Subagent`);
  return found;
}

function skillOf(report: Report, name: string): ObjectSummary {
  const found = report.skills.find((s) => s.name === name);
  if (found === undefined) throw new Error(`Skill ${name} missing`);
  return found;
}

function subagentOf(report: Report, name: string): ObjectSummary {
  const found = report.subagents.find((s) => s.name === name);
  if (found === undefined) throw new Error(`Subagent ${name} missing`);
  return found;
}

function ruleFileOf(report: Report, path: string): RuleFileSummary {
  const found = report.ruleFiles.find((r) => r.path === path);
  if (found === undefined) throw new Error(`Rule File ${path} missing`);
  return found;
}

/** The paragraphs that hold exactly the not-uploaded note. */
function notesIn(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('p')).filter((p) => seen(p) === NOTE);
}

function copyButtons(): HTMLElement[] {
  return screen.queryAllByRole('button', { name: 'Copy prompt' });
}

/** The note shows once, with one Copy prompt button; returns its paragraph. */
function expectNoteOnce(container: HTMLElement): HTMLElement {
  const notes = notesIn(container);
  expect(notes, 'one not-uploaded note').toHaveLength(1);
  expect(copyButtons(), 'one Copy prompt button').toHaveLength(1);
  const [note] = notes;
  if (note === undefined) throw new Error('no not-uploaded note');
  return note;
}

function expectNoNote(container: HTMLElement, where: string): void {
  expect(textOf(container), `${where}: note`).not.toContain(NOTE);
  expect(copyButtons(), `${where}: Copy prompt button`).toHaveLength(0);
}

describe('ObjectDetail', () => {
  it('DET-01: a Skill with a problem shows its counts and quote', () => {
    const summary = mockSkill('example-plugin:grilling');
    const { container } = render(
      <ObjectDetail kind="skill" name="example-plugin:grilling" summary={summary} />,
    );
    expectBackLink();
    expectTitle('example-plugin:grilling');
    expect(property(container, 'Sessions')).toBe('2');
    const text = textOf(container);
    expect(text).toContain('Problem 1');
    expect(text).not.toContain('Problem 2');
    const quote = summary.problems[0]?.quote;
    expect(quote).toBeDefined();
    const pres = Array.from(container.querySelectorAll('pre'));
    expect(pres.map((pre) => pre.textContent)).toContain(quote);
  });

  it('DET-02: the two occurrences show in order with labels, reason, cause and change', () => {
    const summary = mockSkill('example-plugin:grilling');
    const { container } = render(
      <ObjectDetail kind="skill" name="example-plugin:grilling" summary={summary} />,
    );
    const text = textOf(container);
    const order = new RegExp(
      `Session\\s*${escapeRegExp(S1)}[^]*missed[^]*Session\\s*${escapeRegExp(S2)}[^]*unwarranted[^]*followed`,
    );
    expect(mainText(container)).toMatch(order);
    expect(text).not.toContain('unwarranted, followed');
    const occurrences = summary.problems[0]?.occurrences ?? [];
    expect(occurrences).toHaveLength(2);
    const s1 = occurrenceOf(occurrences, S1);
    const s2 = occurrenceOf(occurrences, S2);
    expect(occurrenceBadges(container, S1, s1.reason)).toEqual(['missed']);
    expect(occurrenceBadges(container, S2, s2.reason)).toEqual(['unwarranted', 'followed']);
    for (const occurrence of occurrences) {
      expect(text).toContain(occurrence.reason);
      expect(occurrence.cause).toBeDefined();
      expect(occurrence.suggestion).toBeDefined();
    }
    expect(termValues(container, 'Likely cause')).toEqual([s1.cause, s2.cause]);
    expect(termValues(container, 'Suggested change')).toEqual(
      [s1, s2].map((o) => `${o.suggestion?.change} Why: ${o.suggestion?.reason}`),
    );
  });

  it('DET-03: a reason holding HTML shows as text', () => {
    const summary = mockSkill('example-plugin:grilling');
    expect(occurrenceOf(summary.problems[0]?.occurrences ?? [], S2).reason).toBe(HTML_REASON);
    const { container } = render(
      <ObjectDetail kind="skill" name="example-plugin:grilling" summary={summary} />,
    );
    expect(textOf(container)).toContain(HTML_REASON);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
  });

  it('DET-04: a problem without a quote shows Quote: none.', () => {
    const summary = mockSubagent('code-reviewer');
    const { container } = render(
      <ObjectDetail kind="subagent" name="code-reviewer" summary={summary} />,
    );
    const text = textOf(container);
    expect(text).toContain('Problem 1');
    expect(text).toContain('Quote: none.');
    expect(container.querySelector('pre')).toBeNull();
    expect(mainText(container)).toMatch(
      new RegExp(`Problem 1[^]*Session\\s*${escapeRegExp(S1)}[^]*used as needed[^]*done poorly`),
    );
    const occurrence = occurrenceOf(summary.problems[0]?.occurrences ?? [], S1);
    expect(occurrenceBadges(container, S1, occurrence.reason)).toEqual([
      'used as needed',
      'done poorly',
    ]);
    expect(text).not.toContain('used_as_needed, done_poorly');
    expect(termValues(container, 'Likely cause')).toHaveLength(1);
    expect(termValues(container, 'Suggested change')).toHaveLength(1);
  });

  it('DET-05: a Grader failure and cannot_judge are not shown', () => {
    const summary = mockSubagent('Explore');
    const { container } = render(<ObjectDetail kind="subagent" name="Explore" summary={summary} />);
    const text = textOf(container);
    expect(property(container, 'Sessions')).toBe('2');
    expect(text).toContain('No problems.');
    for (const hidden of [
      'model call failed',
      'Grader failed',
      'cannot_judge',
      GRADER_FAILED_REASON,
      S2,
    ]) {
      expect(text).not.toContain(hidden);
    }
  });

  it('DET-06: a Rule File shows two problems, each with its quote', () => {
    const summary = mockRuleFile(CLAUDE_MD);
    const { container } = render(
      <ObjectDetail kind="rule_file" name={CLAUDE_MD} summary={summary} />,
    );
    expectTitle(CLAUDE_MD);
    const text = textOf(container);
    expect(property(container, 'Sessions')).toBe('2');
    expect(text).toContain('Problem 1');
    expect(text).toContain('Problem 2');
    const quotes = summary.problems.map((p) => p.quote);
    expect(quotes).toHaveLength(2);
    expect(Array.from(container.querySelectorAll('pre')).map((pre) => pre.textContent)).toEqual(
      quotes,
    );
    expect(mainText(container)).toMatch(
      new RegExp(
        `Problem 1[^]*Session\\s*${escapeRegExp(S1)}[^]*violated[^]*Problem 2[^]*Session\\s*${escapeRegExp(S2)}[^]*violated`,
      ),
    );
    expect(text).not.toContain('cannot_judge');
  });

  it('DET-07: a failed Rule File shows only its Session count', () => {
    const summary = mockRuleFile(AGENTS_MD);
    const { container } = render(
      <ObjectDetail kind="rule_file" name={AGENTS_MD} summary={summary} />,
    );
    const text = textOf(container);
    expect(property(container, 'Sessions')).toBe('1');
    expect(text).toContain('No problems.');
    expect(text).not.toContain('Problem 1');
    for (const hidden of ['model call failed', 'Grader failed', GRADER_FAILED_REASON]) {
      expect(text).not.toContain(hidden);
    }
  });

  it('DET-08: a Skill with only cannot_judge shows only its Session count', () => {
    const summary = mockSkill('tdd');
    const { container } = render(<ObjectDetail kind="skill" name="tdd" summary={summary} />);
    const text = textOf(container);
    expect(property(container, 'Sessions')).toBe('1');
    expect(text).toContain('No problems.');
    expect(text).not.toContain('cannot_judge');
    expect(text).not.toContain('insufficient_evidence');
  });

  it('DET-09: a Skill not in the Report says so, with the link back', () => {
    const { container } = render(
      <ObjectDetail kind="skill" name="unknown-skill" summary={undefined} />,
    );
    const text = textOf(container);
    expect(text).toContain('No Evaluation Result for this Skill.');
    expect(text).toContain('unknown-skill');
    expectBackLink();
    expect(text).not.toContain('Session');
    expect(text).not.toContain('Problem');
  });

  it('DET-10: a Subagent or Rule File not in the Report says so, with the link back', () => {
    const cases = [
      {
        kind: 'subagent',
        name: 'unknown-subagent',
        note: 'No Evaluation Result for this Subagent.',
      },
      {
        kind: 'rule_file',
        name: '/home/user/example/missing.md',
        note: 'No Evaluation Result for this Rule File.',
      },
    ] as const;
    for (const { kind, name, note } of cases) {
      const { container } = render(<ObjectDetail kind={kind} name={name} summary={undefined} />);
      const text = textOf(container);
      expect(text).toContain(note);
      expect(text).toContain(name);
      expectBackLink();
      cleanup();
    }
  });

  it('DET-11: an occurrence without cause or suggestion leaves those parts out', () => {
    const summary: ObjectSummary = {
      name: 'alpha',
      sessions: 1,
      invocation: { missed: 1 },
      execution: {},
      graderFailed: 0,
      problems: [
        {
          quote: 'Use when the user asks for a plan review.',
          occurrences: [
            {
              sessionId: S1,
              labels: ['missed'],
              reason: 'The agent reviewed the plan without loading the Skill.',
              evidence: [[3]],
            },
          ],
        },
      ],
    };
    const { container } = render(<ObjectDetail kind="skill" name="alpha" summary={summary} />);
    const text = textOf(container);
    expect(text).toContain('The agent reviewed the plan without loading the Skill.');
    expect(property(container, 'Sessions')).toBe('1');
    expect(mainText(container)).toMatch(new RegExp(`Session\\s*${escapeRegExp(S1)}[^]*missed`));
    expect(termValues(container, 'Likely cause')).toHaveLength(0);
    expect(termValues(container, 'Suggested change')).toHaveLength(0);
    expect(text).not.toContain('Likely cause');
    expect(text).not.toContain('Suggested change');
  });

  it('DET-12: the breadcrumb leads back to the list, then names the kind and the object', () => {
    const cases = [
      { kind: 'skill', title: 'Skill', name: 'example-plugin:grilling' },
      { kind: 'subagent', title: 'Subagent', name: 'code-reviewer' },
      { kind: 'rule_file', title: 'Rule File', name: CLAUDE_MD },
    ] as const;
    for (const { kind, title, name } of cases) {
      const summary =
        kind === 'skill'
          ? mockSkill(name)
          : kind === 'subagent'
            ? mockSubagent(name)
            : mockRuleFile(name);
      const { container } = render(<ObjectDetail kind={kind} name={name} summary={summary} />);
      expectBreadcrumb(container, title, name);
      cleanup();
    }
  });

  it('DET-13: one h1 holds the name, after the breadcrumb and before the panel', () => {
    const summary = mockSkill('example-plugin:grilling');
    const { container } = render(
      <ObjectDetail kind="skill" name="example-plugin:grilling" summary={summary} />,
    );
    const titles = screen.queryAllByRole('heading', { level: 1 });
    expect(titles).toHaveLength(1);
    const [title] = titles;
    if (title === undefined) throw new Error('no h1');
    expect(seen(title)).toBe('example-plugin:grilling');
    expect(isBefore(breadcrumbOf(container), title)).toBe(true);
    expect(isBefore(title, panelOf(container))).toBe(true);
  });

  it('DET-14: the panel of a Skill shows kind, Sessions, badges per field and problems', () => {
    const summary = mockSkill('example-plugin:grilling');
    const { container } = render(
      <ObjectDetail kind="skill" name="example-plugin:grilling" summary={summary} />,
    );
    const panel = panelOf(container);
    expect(within(panel).queryAllByRole('heading', { level: 2, name: 'Properties' })).toHaveLength(
      1,
    );
    expect(panelTerms(container)).toEqual([
      'Kind',
      'Sessions',
      'Invocation',
      'Execution',
      'Problems',
    ]);
    expect(property(container, 'Kind')).toBe('Skill');
    expect(property(container, 'Sessions')).toBe('2');
    expect(badgesIn(propertyDd(container, 'Invocation'))).toEqual([
      ['unwarranted 1', 'bad'],
      ['missed 1', 'bad'],
    ]);
    expect(badgesIn(propertyDd(container, 'Execution'))).toEqual([['followed 1', 'good']]);
    expect(property(container, 'Problems')).toBe('1 problem');
  });

  it('DET-15: the panel of a Rule File shows adherence badges', () => {
    const summary = mockRuleFile(CLAUDE_MD);
    const { container } = render(
      <ObjectDetail kind="rule_file" name={CLAUDE_MD} summary={summary} />,
    );
    expect(panelTerms(container)).toEqual(['Kind', 'Sessions', 'Adherence', 'Problems']);
    expect(property(container, 'Kind')).toBe('Rule File');
    expect(property(container, 'Sessions')).toBe('2');
    expect(badgesIn(propertyDd(container, 'Adherence'))).toEqual([
      ['followed 2', 'good'],
      ['violated 2', 'bad'],
      ['not applicable 1', 'neutral'],
    ]);
    expect(property(container, 'Problems')).toBe('2 problems');
    expect(panelTerms(container)).not.toContain('Invocation');
    expect(panelTerms(container)).not.toContain('Execution');
  });

  it('DET-16: only cannot_judge or a Grader failure leaves no label row in the panel', () => {
    const tdd = render(<ObjectDetail kind="skill" name="tdd" summary={mockSkill('tdd')} />);
    expect(panelTerms(tdd.container)).toEqual(['Kind', 'Sessions', 'Problems']);
    expect(badgesIn(panelOf(tdd.container))).toEqual([]);
    const problems = propertyDd(tdd.container, 'Problems');
    expect(seen(problems)).toContain('—');
    const note = within(problems).queryByText('No problems');
    expect(note, 'No problems in the tdd panel').not.toBeNull();
    expect(note?.classList.contains('sr-only')).toBe(true);
    cleanup();

    const agents = render(
      <ObjectDetail kind="rule_file" name={AGENTS_MD} summary={mockRuleFile(AGENTS_MD)} />,
    );
    expect(panelTerms(agents.container)).toEqual(['Kind', 'Sessions', 'Problems']);
    expect(badgesIn(panelOf(agents.container))).toEqual([]);
    expect(property(agents.container, 'Sessions')).toBe('1');
    cleanup();

    const explore = render(
      <ObjectDetail kind="subagent" name="Explore" summary={mockSubagent('Explore')} />,
    );
    expect(badgesIn(propertyDd(explore.container, 'Invocation')).map(([t]) => t)).toEqual([
      'used as needed 1',
    ]);
    expect(badgesIn(propertyDd(explore.container, 'Execution')).map(([t]) => t)).toEqual([
      'done well 1',
    ]);
    for (const [text] of badgesIn(explore.container)) {
      expect(text.startsWith('cannot judge'), text).toBe(false);
    }
  });

  it('DET-17: each problem sits in its own card with its quote and Sessions', () => {
    const grilling = render(
      <ObjectDetail
        kind="skill"
        name="example-plugin:grilling"
        summary={mockSkill('example-plugin:grilling')}
      />,
    );
    const grillingCards = problemCards(grilling.container);
    expect(grillingCards).toHaveLength(1);
    const [card] = grillingCards;
    if (card === undefined) throw new Error('no card');
    const pre = card.querySelector('pre');
    expect(pre).not.toBeNull();
    const s1 = elementWithText(card, `Session ${S1}`);
    const s2 = elementWithText(card, `Session ${S2}`);
    expect(pre !== null && isBefore(pre, s1)).toBe(true);
    expect(isBefore(s1, s2)).toBe(true);
    cleanup();

    const rules = render(
      <ObjectDetail kind="rule_file" name={CLAUDE_MD} summary={mockRuleFile(CLAUDE_MD)} />,
    );
    const ruleCards = problemCards(rules.container);
    expect(ruleCards).toHaveLength(2);
    const [first, second] = ruleCards;
    if (first === undefined || second === undefined) throw new Error('expected two cards');
    expect(first.querySelector('pre')?.textContent).toBe('Run the tests before every commit.');
    elementWithText(first, `Session ${S1}`);
    expect(seen(first)).not.toContain(S2);
    expect(termValues(first, 'Likely cause')).toEqual(['The rule sits at the end of a long file.']);
    expect(second.querySelector('pre')?.textContent).toBe('Stage files by name.');
    elementWithText(second, `Session ${S2}`);
    expect(seen(second)).not.toContain(S1);
    expect(termValues(second, 'Suggested change')).toEqual([
      'Add why files are staged by name. Why: A reason helps the agent keep the rule.',
    ]);
  });

  it('DET-18: each occurrence shows the full Session id and its badges without counts', () => {
    const grilling = mockSkill('example-plugin:grilling');
    const grillingView = render(
      <ObjectDetail kind="skill" name="example-plugin:grilling" summary={grilling} />,
    );
    const occurrences = grilling.problems[0]?.occurrences ?? [];
    const s1 = occurrenceOf(occurrences, S1);
    const s2 = occurrenceOf(occurrences, S2);
    expect(S1).toHaveLength(36);
    expect(seen(elementWithText(grillingView.container, `Session ${S1}`))).toBe(`Session ${S1}`);
    expect(occurrenceBadgeTones(grillingView.container, S1, s1.reason)).toEqual([
      ['missed', 'bad'],
    ]);
    expect(occurrenceBadgeTones(grillingView.container, S2, s2.reason)).toEqual([
      ['unwarranted', 'bad'],
      ['followed', 'good'],
    ]);
    cleanup();

    const reviewer = mockSubagent('code-reviewer');
    const reviewerView = render(
      <ObjectDetail kind="subagent" name="code-reviewer" summary={reviewer} />,
    );
    const occurrence = occurrenceOf(reviewer.problems[0]?.occurrences ?? [], S1);
    const badges = occurrenceBadgeTones(reviewerView.container, S1, occurrence.reason);
    expect(badges).toEqual([
      ['used as needed', 'good'],
      ['done poorly', 'bad'],
    ]);
    for (const [text] of badges) expect(text).not.toMatch(/\d/);
  });

  it('DET-19: an object not in the Report keeps the breadcrumb and shows an empty state', () => {
    const cases = [
      {
        kind: 'skill',
        title: 'Skill',
        name: 'unknown-skill',
        note: 'No Evaluation Result for this Skill.',
      },
      {
        kind: 'rule_file',
        title: 'Rule File',
        name: '/home/user/example/missing.md',
        note: 'No Evaluation Result for this Rule File.',
      },
    ] as const;
    for (const { kind, title, name, note } of cases) {
      const { container } = render(<ObjectDetail kind={kind} name={name} summary={undefined} />);
      expectBreadcrumb(container, title, name);
      const empties = Array.from(container.querySelectorAll('[data-slot="empty"]'));
      expect(empties, name).toHaveLength(1);
      const emptyText = empties[0] === undefined ? '' : seen(empties[0]);
      expect(emptyText).toContain(note);
      expect(emptyText).toContain(name);
      expect(container.querySelector('aside')).toBeNull();
      expect(textOf(container)).not.toContain('Properties');
      expect(badgesIn(container)).toEqual([]);
      cleanup();
    }
  });

  it('DET-20: no raw label value reaches a detail page', () => {
    const cases = [
      ['skill', 'example-plugin:grilling'],
      ['skill', 'archify'],
      ['skill', 'tdd'],
      ['subagent', 'code-reviewer'],
      ['subagent', 'Explore'],
      ['rule_file', CLAUDE_MD],
      ['rule_file', AGENTS_MD],
    ] as const;
    for (const [kind, name] of cases) {
      const summary =
        kind === 'skill'
          ? mockSkill(name)
          : kind === 'subagent'
            ? mockSubagent(name)
            : mockRuleFile(name);
      const { container } = render(<ObjectDetail kind={kind} name={name} summary={summary} />);
      const text = textOf(container);
      for (const raw of RAW_VALUES) expect(text, `${name}: ${raw}`).not.toContain(raw);
      for (const [badge] of badgesIn(container)) expect(badge, name).not.toContain('_');
      cleanup();
    }
  });

  it('DET-21: HTML in the name and in Grader output shows as text', () => {
    const img = '<img src=x onerror=alert(1)>';
    const name = '<b>x</b>';
    const summary: ObjectSummary = {
      name,
      sessions: 1,
      invocation: { missed: 1 },
      execution: {},
      graderFailed: 0,
      problems: [
        {
          quote: `${img} quote`,
          occurrences: [
            {
              sessionId: S1,
              labels: ['missed'],
              reason: `${img} reason`,
              evidence: [[1]],
              cause: `${img} cause`,
              suggestion: { change: `${img} change`, reason: `${img} why` },
            },
          ],
        },
      ],
    };
    const { container } = render(<ObjectDetail kind="skill" name={name} summary={summary} />);
    const titles = screen.queryAllByRole('heading', { level: 1 });
    expect(titles.map(seen)).toEqual([name]);
    const current = Array.from(
      breadcrumbOf(container).querySelectorAll('[aria-current="page"]'),
    ).map(seen);
    expect(current).toEqual([name]);
    expect(Array.from(container.querySelectorAll('pre')).map((pre) => pre.textContent)).toEqual([
      `${img} quote`,
    ]);
    expect(termValues(container, 'Likely cause')).toEqual([`${img} cause`]);
    expect(termValues(container, 'Suggested change')).toEqual([`${img} change Why: ${img} why`]);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
  });
});

describe('ObjectDetail: results uploaded without text', () => {
  it('DET-22: a Skill whose only problem has two occurrences without text shows only the note, once', () => {
    const summary = skillOf(NO_TEXT_REPORT, 'example-plugin:grilling');
    expect(summary.problems).toHaveLength(1);
    expect(summary.problems[0]?.occurrences.map((o) => [o.sessionId, o.reason])).toEqual([
      [S1, ''],
      [S2, ''],
    ]);
    const { container } = render(
      <ObjectDetail kind="skill" name="example-plugin:grilling" summary={summary} />,
    );
    expectNoteOnce(container);
    expect(problemCards(container)).toHaveLength(0);
    const main = mainText(container);
    expect(main).not.toContain('Problem');
    expect(main).not.toContain('Quote: none.');
    expect(container.querySelector('pre')).toBeNull();
    expect(main).not.toContain(S1);
    expect(main).not.toContain(S2);
    expect(main).not.toContain('No problems.');
  });

  it('DET-23: the panel of that Skill is unchanged by the leaving out', () => {
    const summary = skillOf(NO_TEXT_REPORT, 'example-plugin:grilling');
    const { container } = render(
      <ObjectDetail kind="skill" name="example-plugin:grilling" summary={summary} />,
    );
    expect(panelTerms(container)).toEqual([
      'Kind',
      'Sessions',
      'Invocation',
      'Execution',
      'Problems',
    ]);
    expect(property(container, 'Kind')).toBe('Skill');
    expect(property(container, 'Sessions')).toBe('2');
    expect(badgesIn(propertyDd(container, 'Invocation'))).toEqual([
      ['unwarranted 1', 'bad'],
      ['missed 1', 'bad'],
    ]);
    expect(badgesIn(propertyDd(container, 'Execution'))).toEqual([['followed 1', 'good']]);
    expect(property(container, 'Problems')).toBe('1 problem');
  });

  it('DET-24: a mixed Skill keeps the card with text, numbered from 1, below the note', () => {
    const report = buildReport([
      gradedOf(S1, [agentWithoutText(mockAgent(S1, 'example-plugin:grilling'))]),
      gradedOf(S2, [mockAgent(S2, 'example-plugin:grilling')]),
    ]);
    const summary = skillOf(report, 'example-plugin:grilling');
    expect(summary.problems.map((p) => p.quote)).toEqual([undefined, GRILLING_QUOTE]);
    const { container } = render(
      <ObjectDetail kind="skill" name="example-plugin:grilling" summary={summary} />,
    );
    const note = expectNoteOnce(container);
    const cards = problemCards(container);
    expect(cards).toHaveLength(1);
    const [card] = cards;
    if (card === undefined) throw new Error('no card');
    expect(isBefore(note, card)).toBe(true);
    expect(within(card).queryAllByRole('heading', { level: 2 }).map(seen)).toEqual(['Problem 1']);
    expect(textOf(container)).not.toContain('Problem 2');
    expect(Array.from(card.querySelectorAll('pre')).map((pre) => pre.textContent)).toEqual([
      GRILLING_QUOTE,
    ]);
    elementWithText(card, `Session ${S2}`);
    expect(textOf(card)).toContain(HTML_REASON);
    expect(mainText(container)).not.toContain(S1);
    expect(property(container, 'Problems')).toBe('2 problems');
  });

  it('DET-25: a quote-less Subagent problem keeps only its occurrence with text', () => {
    const withText = mockAgent(S1, 'code-reviewer');
    const report = buildReport([
      gradedOf(S1, [withText]),
      gradedOf(S2, [agentWithoutText(withText)]),
    ]);
    const summary = subagentOf(report, 'code-reviewer');
    expect(summary.problems).toHaveLength(1);
    expect(summary.problems[0]?.occurrences.map((o) => o.sessionId)).toEqual([S1, S2]);
    const { container } = render(
      <ObjectDetail kind="subagent" name="code-reviewer" summary={summary} />,
    );
    const note = expectNoteOnce(container);
    const cards = problemCards(container);
    expect(cards).toHaveLength(1);
    const [card] = cards;
    if (card === undefined) throw new Error('no card');
    expect(isBefore(note, card)).toBe(true);
    expect(within(card).queryAllByRole('heading', { level: 2 }).map(seen)).toEqual(['Problem 1']);
    expect(textOf(card)).toContain('Quote: none.');
    expect(container.querySelector('pre')).toBeNull();
    elementWithText(card, `Session ${S1}`);
    expect(occurrenceBadges(container, S1, withText.reason)).toEqual([
      'used as needed',
      'done poorly',
    ]);
    expect(termValues(card, 'Likely cause')).toEqual([withText.cause]);
    expect(termValues(card, 'Suggested change')).toEqual([
      `${withText.suggestion?.change} Why: ${withText.suggestion?.reason}`,
    ]);
    expect(mainText(container)).not.toContain(S2);
  });

  it('DET-26: a Rule File whose violated instructions are without text shows only the note', () => {
    const report = buildReport(
      MOCK_GRADE_OUTPUTS.map(outputWithoutText).map((output) =>
        output.status === 'skipped'
          ? output
          : {
              ...output,
              results: output.results.map((r) => withPath(r, CLAUDE_MD, NO_CONSENT_CLAUDE_MD)),
            },
      ),
    );
    const summary = ruleFileOf(report, NO_CONSENT_CLAUDE_MD);
    expect(summary.problems).toHaveLength(1);
    expect(summary.problems[0]?.quote).toBe('');
    expect(summary.problems[0]?.occurrences).toHaveLength(2);
    const { container } = render(
      <ObjectDetail kind="rule_file" name={NO_CONSENT_CLAUDE_MD} summary={summary} />,
    );
    expectNoteOnce(container);
    expect(problemCards(container)).toHaveLength(0);
    expect(container.querySelector('pre')).toBeNull();
    const main = mainText(container);
    expect(main).not.toContain('Quote: none.');
    expect(main).not.toContain('No problems.');
    expect(badgesIn(propertyDd(container, 'Adherence'))).toEqual([
      ['followed 2', 'good'],
      ['violated 2', 'bad'],
      ['not applicable 1', 'neutral'],
    ]);
    expect(property(container, 'Problems')).toBe('1 problem');
  });

  it('DET-27: a mixed Rule File keeps the instruction with text, below the note', () => {
    const report = buildReport([
      gradedOf(S1, [mockResult(S1, CLAUDE_MD)]),
      gradedOf(S2, [resultWithoutText(mockResult(S2, CLAUDE_MD))]),
    ]);
    const summary = ruleFileOf(report, CLAUDE_MD);
    expect(summary.problems.map((p) => p.quote)).toEqual([
      'Run the tests before every commit.',
      '',
    ]);
    const { container } = render(
      <ObjectDetail kind="rule_file" name={CLAUDE_MD} summary={summary} />,
    );
    const note = expectNoteOnce(container);
    const cards = problemCards(container);
    expect(cards).toHaveLength(1);
    const [card] = cards;
    if (card === undefined) throw new Error('no card');
    expect(isBefore(note, card)).toBe(true);
    expect(within(card).queryAllByRole('heading', { level: 2 }).map(seen)).toEqual(['Problem 1']);
    expect(card.querySelector('pre')?.textContent).toBe('Run the tests before every commit.');
    elementWithText(card, `Session ${S1}`);
    expect(mainText(container)).not.toContain(S2);
    for (const pre of Array.from(container.querySelectorAll('pre'))) {
      expect(seen(pre), 'no empty pre').not.toBe('');
    }
  });

  it('DET-28: a problem with an empty quote and an occurrence with text shows Quote: none.', () => {
    const summary: ObjectSummary = {
      name: 'alpha',
      sessions: 1,
      invocation: { missed: 1 },
      execution: {},
      graderFailed: 0,
      problems: [
        {
          quote: '',
          occurrences: [
            {
              sessionId: S1,
              labels: ['missed'],
              reason: 'The agent reviewed the plan without loading the Skill.',
              evidence: [[3]],
            },
          ],
        },
      ],
    };
    const { container } = render(<ObjectDetail kind="skill" name="alpha" summary={summary} />);
    const cards = problemCards(container);
    expect(cards).toHaveLength(1);
    expect(textOf(cards[0] ?? container)).toContain('Quote: none.');
    expect(container.querySelector('pre')).toBeNull();
    expect(textOf(container)).toContain('The agent reviewed the plan without loading the Skill.');
    expectNoNote(container, 'alpha');
  });

  it.each([
    ...MOCK_REPORT.skills.map((s) => ['skill', s.name] as const),
    ...MOCK_REPORT.subagents.map((s) => ['subagent', s.name] as const),
    ...MOCK_REPORT.ruleFiles.map((r) => ['rule_file', r.path] as const),
  ])('DET-29: no note for %s %s of the Mock Report, uploaded with text', (kind, name) => {
    const summary =
      kind === 'skill'
        ? mockSkill(name)
        : kind === 'subagent'
          ? mockSubagent(name)
          : mockRuleFile(name);
    const { container } = render(<ObjectDetail kind={kind} name={name} summary={summary} />);
    expectNoNote(container, name);
    expect(problemCards(container)).toHaveLength(summary.problems.length);
  });

  it.each([
    ['skill', 'archify'],
    ['skill', 'tdd'],
    ['subagent', 'Explore'],
    ['rule_file', AGENTS_MD],
  ] as const)(
    'DET-30: results without text that hold no problem bring no note: %s %s',
    (kind, name) => {
      const withText =
        kind === 'skill'
          ? mockSkill(name)
          : kind === 'subagent'
            ? mockSubagent(name)
            : mockRuleFile(name);
      const shown = render(<ObjectDetail kind={kind} name={name} summary={withText} />);
      const panelWithText = seen(panelOf(shown.container));
      const badgesWithText = badgesIn(panelOf(shown.container));
      cleanup();

      const withoutText =
        kind === 'skill'
          ? skillOf(NO_TEXT_REPORT, name)
          : kind === 'subagent'
            ? subagentOf(NO_TEXT_REPORT, name)
            : ruleFileOf(NO_TEXT_REPORT, name);
      expect(withoutText.problems).toEqual([]);
      const { container } = render(<ObjectDetail kind={kind} name={name} summary={withoutText} />);
      expect(mainText(container)).toContain('No problems.');
      expectNoNote(container, name);
      expect(seen(panelOf(container))).toBe(panelWithText);
      expect(badgesIn(panelOf(container))).toEqual(badgesWithText);
    },
  );
});

// --- The machine and day of a detail page (#126) ---

const DAY: DayNode = {
  day: '2026-12-10',
  report: MOCK_REPORT,
  costUsd: 0.47,
  sessionIds: [S2],
};

function machine(runtime: MachineNode['runtime']): MachineNode {
  return { runtime, costUsd: 0.47, sessionIds: [S2], days: [DAY] };
}

const WORK = machine({
  id: 'rt-w',
  name: 'work-laptop',
  createdAt: '2026-12-05T09:00:00.000Z',
  revoked: false,
});
const OLD = machine({
  id: 'rt-o',
  name: 'old-laptop',
  createdAt: '2026-11-20T09:00:00.000Z',
  revoked: true,
});

/** The dt texts of the panel, in order. */
function terms(container: HTMLElement): string[] {
  return Array.from(panelOf(container).querySelectorAll('dt')).map(seen);
}

/** The dd that follows the dt with this exact text, in the panel. */
function ddOf(container: HTMLElement, term: string): HTMLElement {
  property(container, term);
  const dt = Array.from(panelOf(container).querySelectorAll('dt')).find((d) => seen(d) === term);
  const dd = dt?.nextElementSibling;
  if (!(dd instanceof HTMLElement)) throw new Error(`no dd for ${term}`);
  return dd;
}

describe('ObjectDetail: Runtime and Day', () => {
  const summary = () => mockSkill('example-plugin:grilling');

  it('DET-29: a day of a machine starts the panel with Runtime and Day, before Kind', () => {
    const { container } = render(
      <ObjectDetail
        kind="skill"
        name="example-plugin:grilling"
        summary={summary()}
        place={{ machine: WORK, day: DAY, clash: false }}
      />,
    );
    expect(terms(container).slice(0, 3)).toEqual(['Runtime', 'Day', 'Kind']);
    expect(property(container, 'Runtime')).toBe('work-laptop');
    expect(property(container, 'Day')).toBe('2026-12-10');
  });

  it('DET-30: a revoked Runtime has its badge, no Runtime reads Revoked Runtime, a clash adds the created time', () => {
    const revoked = render(
      <ObjectDetail
        kind="skill"
        name="example-plugin:grilling"
        summary={summary()}
        place={{ machine: OLD, day: DAY, clash: false }}
      />,
    );
    const oldDd = ddOf(revoked.container, 'Runtime');
    expect(seen(oldDd)).toContain('old-laptop');
    expect(Array.from(oldDd.querySelectorAll('[data-slot="badge"]')).map(seen)).toEqual([
      'revoked',
    ]);
    expect(seen(oldDd)).not.toContain('(created');
    revoked.unmount();

    const none = render(
      <ObjectDetail
        kind="skill"
        name="example-plugin:grilling"
        summary={summary()}
        place={{ machine: machine(null), day: DAY, clash: false }}
      />,
    );
    expect(property(none.container, 'Runtime')).toBe('Revoked Runtime');
    none.unmount();

    const clash = render(
      <ObjectDetail
        kind="skill"
        name="example-plugin:grilling"
        summary={summary()}
        place={{ machine: WORK, day: DAY, clash: true }}
      />,
    );
    const dd = ddOf(clash.container, 'Runtime');
    expect(seen(dd)).toContain('work-laptop');
    expect(seen(dd)).toContain('(created');
    expect(dd.querySelector('time')?.getAttribute('datetime')).toBe('2026-12-05T09:00:00.000Z');
  });

  it('DET-31: all Runtimes has no Day row; without place there is neither row', () => {
    const all = render(
      <ObjectDetail kind="skill" name="example-plugin:grilling" summary={summary()} place="all" />,
    );
    expect(property(all.container, 'Runtime')).toBe('All Runtimes');
    expect(terms(all.container)).not.toContain('Day');
    all.unmount();

    const plain = render(
      <ObjectDetail kind="skill" name="example-plugin:grilling" summary={summary()} />,
    );
    expect(terms(plain.container)).not.toContain('Runtime');
    expect(terms(plain.container)).not.toContain('Day');
  });
});
