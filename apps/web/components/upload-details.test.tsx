// @vitest-environment jsdom
import type {
  EvaluationResult,
  GradedSession,
  InstructionResult,
  ModelUsage,
  RuleFileResult,
  SkillResult,
  SkippedSession,
  SubagentResult,
} from '@skill-scope/grader';
import { cleanup, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { UploadDetails } from './upload-details.tsx';

const SESSION_ID = 'dddddddd-0000-4000-8000-00000000000d';
const HTML = '<img src=x onerror=alert(1)><script>alert(1)</script>';
const NO_RESULTS = 'No Skills, Subagents or Rule Files were graded in this Session.';
const SKIPPED =
  'Skipped: the Session was too long to grade (612,480 characters, over the limit of 400,000).';
const GRADER_FAILED_REASON = 'The Grader could not produce a valid result for this object.';
const HASH = 'abcdef0123456789'.repeat(4);
const NOTE =
  'The text of these results was not uploaded. The detailed report is on the machine that graded them: give this prompt to your coding agent there.';

afterEach(() => {
  cleanup();
});

// --- Fixtures ---

function graded(results: EvaluationResult[], usage: ModelUsage[] = []): GradedSession {
  return {
    status: 'graded',
    sessionId: SESSION_ID,
    grader: { model: 'sonnet', promptVersion: 'test00000001' },
    usage,
    results,
  };
}

function skill(name: string, extra: Partial<SkillResult> = {}): SkillResult {
  return {
    target: { kind: 'skill', name },
    reason: `Reason of Skill ${name}.`,
    invocation: 'used_as_needed',
    evidence: [[1]],
    ...extra,
  };
}

function subagent(name: string, extra: Partial<SubagentResult> = {}): SubagentResult {
  return {
    target: { kind: 'subagent', name },
    reason: `Reason of Subagent ${name}.`,
    invocation: 'used_as_needed',
    execution: 'done_well',
    evidence: [[2]],
    ...extra,
  };
}

function ruleFile(
  path: string,
  instructions: InstructionResult[],
  extra: Partial<RuleFileResult> = {},
): RuleFileResult {
  return {
    target: { kind: 'rule_file', path, contentHash: HASH },
    reason: `Overall reason of ${path}.`,
    instructions,
    ...extra,
  };
}

function instruction(quote: string, extra: Partial<InstructionResult> = {}): InstructionResult {
  return {
    quote,
    reason: `Reason of instruction ${quote}`,
    adherence: 'followed',
    evidence: [[3]],
    ...extra,
  };
}

// --- Helpers ---

function show(output: GradedSession | SkippedSession): HTMLElement {
  return render(<UploadDetails output={output} />).container;
}

function text(scope: Element): string {
  return scope.textContent ?? '';
}

function count(all: string, part: string): number {
  return all.split(part).length - 1;
}

function headings(scope: Element, tag: 'h3' | 'h4'): string[] {
  return Array.from(scope.querySelectorAll(tag)).map((h) => (h.textContent ?? '').trim());
}

/** The card whose h4 is exactly this name or path. */
function card(scope: Element, title: string): HTMLElement {
  const found = Array.from(scope.querySelectorAll('h4')).filter(
    (h) => (h.textContent ?? '').trim() === title,
  );
  expect(found, `one card titled ${title}`).toHaveLength(1);
  const shown = found[0]?.closest<HTMLElement>('[data-slot="card"]');
  if (shown === null || shown === undefined) throw new Error(`no card titled ${title}`);
  return shown;
}

function terms(scope: Element, term: string): HTMLElement[] {
  return Array.from(scope.querySelectorAll<HTMLElement>('dt')).filter(
    (dt) => (dt.textContent ?? '').trim() === term,
  );
}

function hasTerm(scope: Element, term: string): boolean {
  return terms(scope, term).length > 0;
}

/** The text of the dd that follows the only dt with this term in the scope. */
function value(scope: Element, term: string): string {
  const found = terms(scope, term);
  expect(found, `one term ${term}`).toHaveLength(1);
  const dd = found[0]?.nextElementSibling;
  if (dd === null || dd === undefined || dd.tagName !== 'DD') {
    throw new Error(`no dd after the term ${term}`);
  }
  return (dd.textContent ?? '').trim();
}

/** The pre holding exactly this quote. */
function pre(scope: Element, quote: string): HTMLElement {
  const found = Array.from(scope.querySelectorAll<HTMLElement>('pre')).filter(
    (p) => (p.textContent ?? '').trim() === quote,
  );
  expect(found, `one pre holding ${quote}`).toHaveLength(1);
  const [shown] = found;
  if (shown === undefined) throw new Error(`no pre holding ${quote}`);
  return shown;
}

/** The widest part of the card around this instruction's quote that holds no other quote. */
function instructionPart(scope: HTMLElement, quote: string): HTMLElement {
  let part = pre(scope, quote);
  while (part.parentElement !== null && part.parentElement !== scope) {
    if (part.parentElement.querySelectorAll('pre').length > 1) break;
    part = part.parentElement;
  }
  return part;
}

// --- #104: results uploaded without text (reason '') ---

function seen(node: Node): string {
  return (node.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function isBefore(a: Node, b: Node): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

/** The paragraphs that hold exactly the not-uploaded note. */
function notesIn(scope: Element): HTMLElement[] {
  return Array.from(scope.querySelectorAll<HTMLElement>('p')).filter((p) => seen(p) === NOTE);
}

function copyButtons(scope: HTMLElement): HTMLElement[] {
  return within(scope).queryAllByRole('button', { name: 'Copy prompt' });
}

/** The note shows once, with one Copy prompt button, as the first part of the details. */
function expectNoteFirst(scope: HTMLElement): HTMLElement {
  const notes = notesIn(scope);
  expect(notes, 'one not-uploaded note').toHaveLength(1);
  expect(copyButtons(scope), 'one Copy prompt button').toHaveLength(1);
  const [note] = notes;
  if (note === undefined) throw new Error('no not-uploaded note');
  const first = scope.firstElementChild;
  expect(first !== null && first.contains(note), 'the note is in the first element').toBe(true);
  const [graderModel] = terms(scope, 'Grader model');
  if (graderModel === undefined) throw new Error('no Grader model term');
  expect(isBefore(note, graderModel), 'the note before Grader model').toBe(true);
  return note;
}

function expectNoNote(scope: HTMLElement): void {
  expect(text(scope)).not.toContain(NOTE);
  expect(copyButtons(scope)).toHaveLength(0);
}

describe('UploadDetails', () => {
  it('UPD-01: headings per kind in the order Skills, Subagents, Rule Files, only for kinds with results', () => {
    const all = show(graded([ruleFile('/r/A.md', []), subagent('helper'), skill('one')]));
    expect(headings(all, 'h3').map((h) => h.toLowerCase())).toEqual([
      'skills',
      'subagents',
      'rule files',
    ]);
    cleanup();
    const some = show(graded([skill('one'), ruleFile('/r/A.md', [])]));
    expect(headings(some, 'h3').map((h) => h.toLowerCase())).toEqual(['skills', 'rule files']);
  });

  it('UPD-02: results keep their output order inside a kind, each card titled by name or path', () => {
    const shown = show(
      graded([skill('zeta'), skill('alpha'), ruleFile('/r/B.md', []), ruleFile('/r/A.md', [])]),
    );
    expect(headings(shown, 'h4')).toEqual(['zeta', 'alpha', '/r/B.md', '/r/A.md']);
  });

  it('UPD-03: a missed Skill shows its label, quote, reason, cause and suggestion', () => {
    const shown = show(
      graded([
        skill('planner', {
          invocation: 'missed',
          quote: 'Use when a plan is needed.',
          reason: 'The user asked for a plan; the agent did not load the Skill.',
          cause: 'The description does not mention plans.',
          suggestion: { change: 'Mention plans in the description.', reason: 'It is matched.' },
        }),
      ]),
    );
    const found = card(shown, 'planner');
    expect(value(found, 'Invocation')).toBe('missed');
    expect(pre(found, 'Use when a plan is needed.')).toBeDefined();
    expect(text(found)).toContain('The user asked for a plan; the agent did not load the Skill.');
    expect(value(found, 'Likely cause')).toBe('The description does not mention plans.');
    const change = value(found, 'Suggested change');
    expect(change).toContain('Mention plans in the description.');
    expect(change).toContain('Why: It is matched.');
  });

  it('UPD-04: a used Skill shows Invocation and Execution; one without execution shows no Execution', () => {
    const shown = show(
      graded([
        skill('used', { invocation: 'unwarranted', execution: 'followed' }),
        skill('unused', { invocation: 'missed' }),
      ]),
    );
    const used = card(shown, 'used');
    expect(value(used, 'Invocation')).toBe('unwarranted');
    expect(value(used, 'Execution')).toBe('followed');
    const unused = card(shown, 'unused');
    expect(value(unused, 'Invocation')).toBe('missed');
    expect(hasTerm(unused, 'Execution')).toBe(false);
  });

  it('UPD-05: a Skill that was never relevant shows its label and reason, and no quote, cause or suggestion', () => {
    const shown = show(
      graded([
        skill('archify', {
          invocation: 'not_relevant',
          evidence: [],
          reason: 'No diagram work came up.',
        }),
      ]),
    );
    const found = card(shown, 'archify');
    expect(value(found, 'Invocation')).toBe('not relevant');
    expect(text(found)).toContain('No diagram work came up.');
    expect(found.querySelectorAll('pre')).toHaveLength(0);
    expect(hasTerm(found, 'Likely cause')).toBe(false);
    expect(hasTerm(found, 'Suggested change')).toBe(false);
    expect(text(found)).not.toContain('Quote');
  });

  it('UPD-06: a Subagent used as needed and done poorly shows both labels, quote, cause and suggestion', () => {
    const shown = show(
      graded([
        subagent('code-reviewer', {
          invocation: 'used_as_needed',
          execution: 'done_poorly',
          quote: 'Reviews code for style.',
          cause: 'The definition does not ask it to run the tests.',
          suggestion: { change: 'Tell it to run the tests.', reason: 'Tests matter more.' },
        }),
      ]),
    );
    const found = card(shown, 'code-reviewer');
    expect(value(found, 'Invocation')).toBe('used as needed');
    expect(value(found, 'Execution')).toBe('done poorly');
    expect(pre(found, 'Reviews code for style.')).toBeDefined();
    expect(value(found, 'Likely cause')).toBe('The definition does not ask it to run the tests.');
    const change = value(found, 'Suggested change');
    expect(change).toContain('Tell it to run the tests.');
    expect(change).toContain('Why: Tests matter more.');
  });

  it('UPD-07: a Rule File shows its overall reason and each instruction; only the violated one has a cause', () => {
    const shown = show(
      graded([
        ruleFile('/r/CLAUDE.md', [
          instruction('Use single quotes.', { adherence: 'followed' }),
          instruction('Run the tests before every commit.', {
            adherence: 'violated',
            cause: 'The rule sits at the end of a long file.',
            suggestion: { change: 'Move the rule to the top.', reason: 'Read first.' },
          }),
          instruction('Write docs in English.', { adherence: 'not_applicable', evidence: [] }),
        ]),
      ]),
    );
    const found = card(shown, '/r/CLAUDE.md');
    expect(text(found)).toContain('Overall reason of /r/CLAUDE.md.');
    const expected: [string, string][] = [
      ['Use single quotes.', 'followed'],
      ['Run the tests before every commit.', 'violated'],
      ['Write docs in English.', 'not applicable'],
    ];
    for (const [quote, label] of expected) {
      const part = instructionPart(found, quote);
      expect(value(part, 'Adherence'), quote).toBe(label);
      expect(text(part), quote).toContain(`Reason of instruction ${quote}`);
    }
    const violated = instructionPart(found, 'Run the tests before every commit.');
    expect(value(violated, 'Likely cause')).toBe('The rule sits at the end of a long file.');
    const change = value(violated, 'Suggested change');
    expect(change).toContain('Move the rule to the top.');
    expect(change).toContain('Why: Read first.');
    expect(hasTerm(instructionPart(found, 'Use single quotes.'), 'Likely cause')).toBe(false);
    const notApplicable = instructionPart(found, 'Write docs in English.');
    expect(hasTerm(notApplicable, 'Likely cause')).toBe(false);
    expect(hasTerm(notApplicable, 'Suggested change')).toBe(false);
  });

  it('UPD-08: an instruction that cannot be judged shows a cannot judge badge and its reason', () => {
    const shown = show(
      graded([
        ruleFile('/r/CLAUDE.md', [
          instruction('Keep functions short.', {
            adherence: 'cannot_judge',
            evidence: [],
            cannotJudgeCause: 'insufficient_evidence',
            reason: 'The log does not show the code.',
          }),
        ]),
      ]),
    );
    const part = instructionPart(card(shown, '/r/CLAUDE.md'), 'Keep functions short.');
    expect(value(part, 'Adherence')).toBe('cannot judge');
    expect(text(part)).toContain('The log does not show the code.');
  });

  it('UPD-09: a Subagent Grader failure shows cannot judge twice, the fixed reason and the failure', () => {
    const shown = show(
      graded([
        subagent('Explore', {
          invocation: 'cannot_judge',
          execution: 'cannot_judge',
          evidence: [],
          cannotJudgeCause: 'grader_failed',
          failure: 'model call failed',
          reason: GRADER_FAILED_REASON,
        }),
      ]),
    );
    const found = card(shown, 'Explore');
    expect(count(text(found), 'cannot judge')).toBe(2);
    expect(text(found)).toContain(GRADER_FAILED_REASON);
    expect(value(found, 'Grader failure')).toBe('model call failed');
  });

  it('UPD-10: a Rule File Grader failure shows its reason and failure, and no instruction', () => {
    const shown = show(
      graded([
        ruleFile('/r/AGENTS.md', [], {
          reason: GRADER_FAILED_REASON,
          cannotJudgeCause: 'grader_failed',
          failure: 'model call failed',
        }),
      ]),
    );
    const found = card(shown, '/r/AGENTS.md');
    expect(text(found)).toContain(GRADER_FAILED_REASON);
    expect(value(found, 'Grader failure')).toBe('model call failed');
    expect(found.querySelectorAll('pre')).toHaveLength(0);
    expect(text(found)).not.toContain('Adherence');
  });

  it('UPD-11: a graded output with no results says so and has no headings', () => {
    const shown = show(graded([]));
    expect(text(shown)).toContain(NO_RESULTS);
    expect(shown.querySelectorAll('h3')).toHaveLength(0);
    expect(shown.querySelectorAll('h4')).toHaveLength(0);
  });

  it('UPD-12: a skipped output shows why it was skipped, and no headings or Grader model', () => {
    const shown = show({
      status: 'skipped',
      sessionId: SESSION_ID,
      reason: 'session_too_long',
      chars: 612480,
      limit: 400000,
    });
    expect(text(shown)).toContain(SKIPPED);
    expect(shown.querySelectorAll('h3')).toHaveLength(0);
    expect(shown.querySelectorAll('h4')).toHaveLength(0);
    expect(text(shown)).not.toContain('Grader model');
    expect(text(shown)).not.toContain('session_too_long');
  });

  it('UPD-13: HTML in every text field shows as text', () => {
    const output: GradedSession = {
      status: 'graded',
      sessionId: SESSION_ID,
      grader: { model: `${HTML} grader model`, promptVersion: 'test00000001' },
      usage: [{ model: `${HTML} usage model`, input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }],
      results: [
        skill(`${HTML} name`, {
          invocation: 'missed',
          reason: `${HTML} reason`,
          quote: `${HTML} skill quote`,
          cause: `${HTML} cause`,
          suggestion: { change: `${HTML} change`, reason: `${HTML} why` },
        }),
        subagent('Explore', {
          invocation: 'cannot_judge',
          execution: 'cannot_judge',
          evidence: [],
          cannotJudgeCause: 'grader_failed',
          failure: `${HTML} failure`,
          reason: GRADER_FAILED_REASON,
        }),
        ruleFile(`${HTML} path`, [instruction(`${HTML} instruction quote`)]),
      ],
    };
    const shown = show(output);
    for (const suffix of [
      'name',
      'path',
      'reason',
      'skill quote',
      'instruction quote',
      'cause',
      'change',
      'why',
      'failure',
      'grader model',
      'usage model',
    ]) {
      expect(text(shown), suffix).toContain(`${HTML} ${suffix}`);
    }
    expect(shown.querySelector('img')).toBeNull();
    expect(shown.querySelector('script')).toBeNull();
  });

  it('UPD-14: no raw label value reaches the page', () => {
    const shown = show(
      graded([
        skill('archify', { invocation: 'not_relevant', evidence: [] }),
        skill('tdd', { invocation: 'used_as_needed', execution: 'not_followed' }),
        subagent('Explore', { invocation: 'used_as_needed', execution: 'done_well' }),
        ruleFile('/r/CLAUDE.md', [
          instruction('Write docs in English.', { adherence: 'not_applicable', evidence: [] }),
          instruction('Keep functions short.', {
            adherence: 'cannot_judge',
            evidence: [],
            cannotJudgeCause: 'insufficient_evidence',
          }),
        ]),
      ]),
    );
    const all = text(shown);
    for (const raw of [
      'not_relevant',
      'cannot_judge',
      'used_as_needed',
      'done_well',
      'not_followed',
      'not_applicable',
    ]) {
      expect(all, raw).not.toContain(raw);
    }
    for (const readable of [
      'not relevant',
      'cannot judge',
      'used as needed',
      'done well',
      'not followed',
      'not applicable',
    ]) {
      expect(all, readable).toContain(readable);
    }
  });

  it('UPD-15: every uploaded field is shown as text', () => {
    const shown = show(
      graded(
        [
          skill('evidence-skill', { evidence: [[9, 2], [4]] }),
          skill('unjudged-skill', {
            invocation: 'cannot_judge',
            evidence: [],
            cannotJudgeCause: 'insufficient_evidence',
          }),
          subagent('quiet-subagent', { evidence: [] }),
          ruleFile('/r/CLAUDE.md', [instruction('Use single quotes.', { evidence: [[11]] })]),
          ruleFile('/r/AGENTS.md', [], {
            reason: GRADER_FAILED_REASON,
            cannotJudgeCause: 'grader_failed',
            failure: 'model call failed',
          }),
        ],
        [
          { model: 'claude-sonnet-x', input: 1200, output: 300, cacheRead: 0, cacheWrite: 50 },
          { model: 'claude-haiku-x', input: 1234567, output: 0, cacheRead: 2000, cacheWrite: 0 },
        ],
      ),
    );
    expect(value(shown, 'Grader model')).toBe('sonnet');
    expect(value(shown, 'Prompt version')).toBe('test00000001');
    const usage = value(shown, 'Usage');
    expect(usage).toContain(
      'claude-sonnet-x: input 1,200, output 300, cache read 0, cache write 50',
    );
    expect(usage).toContain(
      'claude-haiku-x: input 1,234,567, output 0, cache read 2,000, cache write 0',
    );

    const evidenceSkill = card(shown, 'evidence-skill');
    expect(value(evidenceSkill, 'Evidence')).toBe('9.2, 4');
    expect(hasTerm(evidenceSkill, 'Cannot judge because')).toBe(false);
    expect(value(card(shown, 'quiet-subagent'), 'Evidence')).toBe('none');
    const claudeMd = card(shown, '/r/CLAUDE.md');
    expect(value(instructionPart(claudeMd, 'Use single quotes.'), 'Evidence')).toBe('11');
    expect(value(claudeMd, 'Content hash')).toBe(HASH);
    expect(value(card(shown, 'unjudged-skill'), 'Cannot judge because')).toBe(
      'insufficient evidence',
    );
    expect(value(card(shown, '/r/AGENTS.md'), 'Cannot judge because')).toBe('Grader failed');
    expect(text(shown)).not.toContain('insufficient_evidence');
    expect(text(shown)).not.toContain('grader_failed');

    cleanup();
    expect(value(show(graded([skill('one')])), 'Usage')).toBe('none');
  });

  it('UPD-16: a graded output shows its estimated cost right after Usage', () => {
    const shown = show({ ...graded([skill('one')]), estimatedCostUsd: 0.47 });
    expect(value(shown, 'Estimated cost')).toBe('$0.47');
    const [usage] = terms(shown, 'Usage');
    const next = usage?.nextElementSibling?.nextElementSibling;
    expect(next?.tagName).toBe('DT');
    expect((next?.textContent ?? '').trim()).toBe('Estimated cost');
  });

  it('UPD-17: a graded output without estimatedCostUsd shows $0.00', () => {
    expect(value(show(graded([skill('one')])), 'Estimated cost')).toBe('$0.00');
  });

  it('UPD-18: a skipped output shows no estimated cost', () => {
    const shown = show({
      status: 'skipped',
      sessionId: SESSION_ID,
      reason: 'session_too_long',
      chars: 612480,
      limit: 400000,
    });
    expect(hasTerm(shown, 'Estimated cost')).toBe(false);
    expect(text(shown)).not.toContain('Estimated cost');
  });
});

describe('UploadDetails: results uploaded without text', () => {
  it('UPD-19: one Skill result without text brings the note once, first; the other reasons show', () => {
    const shown = show(graded([skill('one', { reason: '' }), skill('two'), subagent('helper')]));
    expectNoteFirst(shown);
    expect(text(card(shown, 'two'))).toContain('Reason of Skill two.');
    expect(text(card(shown, 'helper'))).toContain('Reason of Subagent helper.');
  });

  it('UPD-20: one Rule File instruction without text brings the note once, first', () => {
    const shown = show(
      graded([
        skill('one'),
        ruleFile('/r/CLAUDE.md', [
          instruction('Use single quotes.'),
          instruction('Stage files by name.', { reason: '' }),
        ]),
      ]),
    );
    expectNoteFirst(shown);
    expect(text(card(shown, '/r/CLAUDE.md'))).toContain('Overall reason of /r/CLAUDE.md.');
  });

  it("UPD-21: a Rule File's overall reason without text brings the note once, first", () => {
    const shown = show(
      graded([ruleFile('/r/CLAUDE.md', [instruction('Use single quotes.')], { reason: '' })]),
    );
    expectNoteFirst(shown);
    expect(text(card(shown, '/r/CLAUDE.md'))).toContain('Reason of instruction Use single quotes.');
  });

  it('UPD-22: an output with every result and instruction without text shows the note exactly once', () => {
    const shown = show(
      graded([
        skill('example-plugin:grilling', {
          reason: '',
          invocation: 'unwarranted',
          execution: 'followed',
          evidence: [[3]],
        }),
        skill('archify', { reason: '', invocation: 'not_relevant', evidence: [] }),
        skill('tdd', {
          reason: '',
          invocation: 'cannot_judge',
          evidence: [],
          cannotJudgeCause: 'insufficient_evidence',
        }),
        subagent('Explore', {
          reason: '',
          invocation: 'cannot_judge',
          execution: 'cannot_judge',
          evidence: [],
          cannotJudgeCause: 'grader_failed',
          failure: 'model call failed',
        }),
        ruleFile(
          '~/example/CLAUDE.md',
          [
            instruction('', { reason: '', adherence: 'followed', evidence: [[2]] }),
            instruction('', { reason: '', adherence: 'violated', evidence: [[8]] }),
          ],
          { reason: '' },
        ),
        ruleFile('~/example/AGENTS.md', [], {
          reason: '',
          cannotJudgeCause: 'grader_failed',
          failure: 'model call failed',
        }),
      ]),
    );
    expectNoteFirst(shown);
    expect(count(text(shown), NOTE)).toBe(1);
  });

  it('UPD-23: an output where every result and instruction has text shows no note', () => {
    const shown = show(
      graded([
        skill('one', { invocation: 'missed', quote: 'Use when asked.' }),
        subagent('helper'),
        ruleFile('/r/CLAUDE.md', [instruction('Use single quotes.')]),
      ]),
    );
    expectNoNote(shown);
  });

  it('UPD-24: a skipped output shows no note and still says why it was skipped', () => {
    const shown = show({
      status: 'skipped',
      sessionId: SESSION_ID,
      reason: 'session_too_long',
      chars: 612480,
      limit: 400000,
    });
    expectNoNote(shown);
    expect(text(shown)).toContain(SKIPPED);
  });

  it('UPD-25: a graded output with no results shows no note and still says so', () => {
    const shown = show(graded([]));
    expectNoNote(shown);
    expect(text(shown)).toContain(NO_RESULTS);
  });

  it('UPD-26: no empty paragraph or empty pre in the cards of an output without text', () => {
    const shown = show(
      graded([
        skill('empty-reason', { reason: '' }),
        skill('empty-quote', { invocation: 'missed', quote: '', reason: '' }),
        subagent('empty-subagent', { reason: '' }),
        ruleFile('/r/C.md', [instruction('', { reason: '', adherence: 'violated' })], {
          reason: '',
        }),
      ]),
    );
    const titles = ['empty-reason', 'empty-quote', 'empty-subagent', '/r/C.md'];
    expect(headings(shown, 'h4')).toEqual(titles);
    for (const title of titles) {
      const found = card(shown, title);
      for (const p of Array.from(found.querySelectorAll('p'))) {
        expect(seen(p), `${title}: empty p`).not.toBe('');
      }
      for (const quote of Array.from(found.querySelectorAll('pre'))) {
        expect(seen(quote), `${title}: empty pre`).not.toBe('');
      }
    }
    expect(card(shown, 'empty-quote').querySelectorAll('pre')).toHaveLength(0);
    expect(card(shown, '/r/C.md').querySelectorAll('pre')).toHaveLength(0);
  });

  it('UPD-27: results without text keep titles, labels, evidence, hash, cause and failure', () => {
    const shown = show(
      graded([
        skill('example-plugin:grilling', {
          reason: '',
          invocation: 'unwarranted',
          execution: 'followed',
          evidence: [[3]],
        }),
        skill('tdd', {
          reason: '',
          invocation: 'cannot_judge',
          evidence: [],
          cannotJudgeCause: 'insufficient_evidence',
        }),
        subagent('Explore', {
          reason: '',
          invocation: 'cannot_judge',
          execution: 'cannot_judge',
          evidence: [],
          cannotJudgeCause: 'grader_failed',
          failure: 'model call failed',
        }),
        ruleFile(
          '~/example/CLAUDE.md',
          [instruction('', { reason: '', adherence: 'violated', evidence: [[8]] })],
          { reason: '' },
        ),
        ruleFile('~/example/AGENTS.md', [], {
          reason: '',
          cannotJudgeCause: 'grader_failed',
          failure: 'model call failed',
        }),
      ]),
    );
    expect(headings(shown, 'h4')).toEqual([
      'example-plugin:grilling',
      'tdd',
      'Explore',
      '~/example/CLAUDE.md',
      '~/example/AGENTS.md',
    ]);
    const grilling = card(shown, 'example-plugin:grilling');
    expect(value(grilling, 'Invocation')).toBe('unwarranted');
    expect(value(grilling, 'Execution')).toBe('followed');
    expect(value(grilling, 'Evidence')).toBe('3');
    const tdd = card(shown, 'tdd');
    expect(value(tdd, 'Invocation')).toBe('cannot judge');
    expect(value(tdd, 'Cannot judge because')).toBe('insufficient evidence');
    expect(value(tdd, 'Evidence')).toBe('none');
    const explore = card(shown, 'Explore');
    expect(value(explore, 'Invocation')).toBe('cannot judge');
    expect(value(explore, 'Execution')).toBe('cannot judge');
    expect(value(explore, 'Cannot judge because')).toBe('Grader failed');
    expect(value(explore, 'Grader failure')).toBe('model call failed');
    const claudeMd = card(shown, '~/example/CLAUDE.md');
    expect(value(claudeMd, 'Content hash')).toBe(HASH);
    expect(value(claudeMd, 'Adherence')).toBe('violated');
    expect(value(claudeMd, 'Evidence')).toBe('8');
    const agentsMd = card(shown, '~/example/AGENTS.md');
    expect(value(agentsMd, 'Content hash')).toBe(HASH);
    expect(value(agentsMd, 'Cannot judge because')).toBe('Grader failed');
    expect(value(agentsMd, 'Grader failure')).toBe('model call failed');
    const all = text(shown);
    for (const raw of ['cannot_judge', 'insufficient_evidence', 'grader_failed']) {
      expect(all, raw).not.toContain(raw);
    }
  });

  it('UPD-28: results with text still show quote, reason, cause and suggestion next to the note', () => {
    const shown = show(
      graded([
        skill('planner', {
          invocation: 'missed',
          quote: 'Use when a plan is needed.',
          reason: 'The user asked for a plan; the agent did not load the Skill.',
          cause: 'The description does not mention plans.',
          suggestion: { change: 'Mention plans in the description.', reason: 'It is matched.' },
        }),
        skill('quiet', { reason: '' }),
      ]),
    );
    expectNoteFirst(shown);
    const found = card(shown, 'planner');
    expect(pre(found, 'Use when a plan is needed.')).toBeDefined();
    expect(text(found)).toContain('The user asked for a plan; the agent did not load the Skill.');
    expect(value(found, 'Likely cause')).toBe('The description does not mention plans.');
    const change = value(found, 'Suggested change');
    expect(change).toContain('Mention plans in the description.');
    expect(change).toContain('Why: It is matched.');
  });
});
