// @vitest-environment jsdom
import { buildReport } from '@skill-scope/report';
import type { ObjectSummary, Occurrence, RuleFileSummary } from '@skill-scope/report';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MOCK_GRADE_OUTPUTS } from '../src/mock/grade-outputs.ts';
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

/** The text after the counts line, so the problems part is matched on its own. */
function afterCounts(text: string, counts: string): string {
  const at = text.indexOf(counts);
  expect(at, 'counts line in the text').toBeGreaterThanOrEqual(0);
  return text.slice(at + counts.length);
}

function textOf(container: HTMLElement): string {
  return container.textContent ?? '';
}

function expectTitle(name: string): void {
  const titles = screen
    .getAllByRole('heading', { level: 1 })
    .filter((h) => h.textContent?.includes(name));
  expect(titles.length, `a heading holding ${name}`).toBeGreaterThanOrEqual(1);
}

function expectBackLink(): void {
  const back = screen.getByRole('link', { name: 'All Evaluation Results' });
  expect(back.getAttribute('href')).toBe('/');
}

function occurrenceOf(occurrences: Occurrence[], sessionId: string): Occurrence {
  const found = occurrences.find((o) => o.sessionId === sessionId);
  if (found === undefined) throw new Error(`no occurrence in Session ${sessionId}`);
  return found;
}

const GRILLING_COUNTS = '2 Sessions. invocation: unwarranted 1, missed 1. execution: followed 1.';

describe('ObjectDetail', () => {
  it('DET-01: a Skill with a problem shows its counts and quote', () => {
    const summary = mockSkill('example-plugin:grilling');
    const { container } = render(
      <ObjectDetail kind="skill" name="example-plugin:grilling" summary={summary} />,
    );
    expectBackLink();
    expectTitle('example-plugin:grilling');
    const text = textOf(container);
    expect(text).toContain(GRILLING_COUNTS);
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
      `Session\\s*${escapeRegExp(S1)}[^]*missed[^]*Session\\s*${escapeRegExp(S2)}[^]*unwarranted, followed`,
    );
    expect(afterCounts(text, GRILLING_COUNTS)).toMatch(order);
    const occurrences = summary.problems[0]?.occurrences ?? [];
    expect(occurrences).toHaveLength(2);
    for (const occurrence of occurrences) {
      expect(text).toContain(occurrence.reason);
      expect(occurrence.cause).toBeDefined();
      expect(occurrence.suggestion).toBeDefined();
      expect(text).toContain(`Likely cause: ${occurrence.cause}`);
      expect(text).toContain(
        `Suggested change: ${occurrence.suggestion?.change} Why: ${occurrence.suggestion?.reason}`,
      );
    }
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
    const counts = '1 Session. invocation: used_as_needed 1. execution: done_poorly 1.';
    expect(afterCounts(text, counts)).toMatch(
      new RegExp(`Problem 1[^]*Session\\s*${escapeRegExp(S1)}[^]*used_as_needed, done_poorly`),
    );
    expect(text).toContain('Likely cause:');
    expect(text).toContain('Suggested change:');
  });

  it('DET-05: a Grader failure and cannot_judge are not shown', () => {
    const summary = mockSubagent('Explore');
    const { container } = render(<ObjectDetail kind="subagent" name="Explore" summary={summary} />);
    const text = textOf(container);
    expect(text).toContain('2 Sessions. invocation: used_as_needed 1. execution: done_well 1.');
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
    const counts = '2 Sessions. adherence: followed 2, violated 2, not_applicable 1.';
    expect(text).toContain(counts);
    expect(text).toContain('Problem 1');
    expect(text).toContain('Problem 2');
    const quotes = summary.problems.map((p) => p.quote);
    expect(quotes).toHaveLength(2);
    expect(Array.from(container.querySelectorAll('pre')).map((pre) => pre.textContent)).toEqual(
      quotes,
    );
    expect(afterCounts(text, counts)).toMatch(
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
    expect(text).toContain('1 Session.');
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
    expect(text).toContain('1 Session.');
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
    expect(afterCounts(text, '1 Session. invocation: missed 1.')).toMatch(
      new RegExp(`Session\\s*${escapeRegExp(S1)}[^]*missed`),
    );
    expect(text).not.toContain('Likely cause:');
    expect(text).not.toContain('Suggested change:');
  });
});
