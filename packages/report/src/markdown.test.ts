import { describe, expect, it } from 'vitest';

import { buildReport } from './build.ts';
import type { ObjectSummary, Occurrence, Problem, Report, RuleFileSummary } from './build.ts';
import { renderMarkdown } from './markdown.ts';

// All data is made up: no real Session text or Grader output. Reports are built by hand unless a
// case says otherwise.

const FENCE = '```';

function report(patch: Partial<Report> = {}): Report {
  return {
    conditions: {
      graderModels: ['sonnet'],
      promptVersions: ['v1'],
      gradedSessionIds: ['s-1'],
      gradedSessionCostsUsd: [0.3],
      skippedSessions: [],
    },
    skills: [],
    subagents: [],
    ruleFiles: [],
    ...patch,
  };
}

function object(name: string, patch: Partial<ObjectSummary> = {}): ObjectSummary {
  return {
    name,
    sessions: 1,
    invocation: { not_relevant: 1 },
    execution: {},
    graderFailed: 0,
    problems: [],
    ...patch,
  };
}

function ruleFile(path: string, patch: Partial<RuleFileSummary> = {}): RuleFileSummary {
  return {
    path,
    sessions: 1,
    adherence: { followed: 1 },
    graderFailed: 0,
    problems: [],
    ...patch,
  };
}

function occurrence(patch: Partial<Occurrence> = {}): Occurrence {
  return {
    sessionId: 's-1',
    labels: ['used_as_needed', 'not_followed'],
    reason: 'Did one thing at [1].',
    evidence: [[1]],
    ...patch,
  };
}

function problem(quote: string | undefined, occurrences: Occurrence[] = [occurrence()]): Problem {
  return { ...(quote === undefined ? {} : { quote }), occurrences };
}

/** A Skill with one problem, as an object with a problem is rendered. */
function withProblem(name: string, problems: Problem[] = [problem('Q')]): ObjectSummary {
  return object(name, {
    invocation: { used_as_needed: 1 },
    execution: { not_followed: 1 },
    problems,
  });
}

function lines(text: string): string[] {
  return text.split('\n');
}

/** The text of a section, from its '## ' heading up to the next '## ' heading or the end. */
function section(text: string, title: string): string {
  const start = text.indexOf(`\n## ${title}\n`);
  if (start === -1) throw new Error(`no section ${title}`);
  const next = text.indexOf('\n## ', start + 1);
  return text.slice(start + 1, next === -1 ? undefined : next + 1);
}

/** The text from `from` up to `to` (exclusive), or to the end. */
function between(text: string, from: string, to?: string): string {
  const start = text.indexOf(from);
  if (start === -1) throw new Error(`no ${from}`);
  const end = to === undefined ? -1 : text.indexOf(to, start + from.length);
  return text.slice(start, end === -1 ? undefined : end);
}

function count(text: string, part: string): number {
  return text.split(part).length - 1;
}

/** The rendered text of one Skill with one problem quoting `quote`. */
function renderQuote(quote: string): string {
  return renderMarkdown(report({ skills: [withProblem('alpha', [problem(quote)])] }));
}

/** The occurrence line of the only problem of a Skill whose occurrence has `reason`. */
function occurrenceLine(reason: string): string {
  const text = renderMarkdown(
    report({ skills: [withProblem('alpha', [problem('Q', [occurrence({ reason })])])] }),
  );
  const line = lines(text).find((l) => l.startsWith('- Session `s-1` at [1]'));
  if (line === undefined) throw new Error('no occurrence line');
  return line;
}

const EXAMPLE_SESSION = '7f3d2c10-5a1e-4b7c-9d0e-2a6c1b9e4f00';

const EXAMPLE_REPORT: Report = {
  conditions: {
    graderModels: ['sonnet'],
    promptVersions: ['4b1e07c9a2d3'],
    gradedSessionIds: ['3c8579df-2560-4ab0-9806-00453aca04a3', EXAMPLE_SESSION],
    gradedSessionCostsUsd: [0.3, 0.12],
    skippedSessions: [
      {
        sessionId: '9d2e41aa-0c3b-4f6e-8a51-6e2f7d1c0b99',
        reason: 'session_too_long',
        chars: 612480,
        limit: 400000,
      },
    ],
  },
  skills: [
    object('grilling', {
      sessions: 2,
      invocation: { missed: 1, not_relevant: 1 },
      execution: {},
      problems: [
        {
          quote: 'Use when the user wants to stress-test a plan',
          occurrences: [
            {
              sessionId: EXAMPLE_SESSION,
              labels: ['missed'],
              reason:
                'The user asked at [3] to poke holes in the plan; the agent answered at [4] without loading the Skill.',
              evidence: [[3], [4]],
              cause: 'The description names "grill me" and "stress-test" but not "poke holes".',
              suggestion: {
                change: 'Add "poke holes in" to the description.',
                reason: "the user's wording at [3] did not match it.",
              },
            },
          ],
        },
      ],
    }),
    object('archify', { sessions: 2, invocation: { not_relevant: 2 } }),
  ],
  subagents: [
    object('Explore', {
      sessions: 2,
      invocation: { used_as_needed: 1, not_relevant: 1 },
      execution: { done_well: 1 },
    }),
  ],
  ruleFiles: [
    ruleFile('/home/user/example/CLAUDE.md', {
      sessions: 2,
      adherence: { followed: 14, not_applicable: 9, cannot_judge: 1 },
    }),
  ],
};

const EXAMPLE_TEXT = [
  '# Evaluation Results',
  '',
  '## Conditions',
  '',
  '- Grader model: `sonnet`',
  '- Prompt version: `4b1e07c9a2d3`',
  '- Graded Sessions (2): `3c8579df-2560-4ab0-9806-00453aca04a3` (`$0.30`), `7f3d2c10-5a1e-4b7c-9d0e-2a6c1b9e4f00` (`$0.12`)',
  '- Estimated cost: `$0.42`, the API price of the tokens; with a Claude subscription it is not money charged.',
  '- Skipped Sessions (1): `9d2e41aa-0c3b-4f6e-8a51-6e2f7d1c0b99` (session_too_long: 612480 characters, limit 400000)',
  '',
  '## Skills',
  '',
  '### `grilling`',
  '',
  '2 Sessions. invocation: missed 1, not_relevant 1.',
  '',
  '#### Problem 1',
  '',
  'Quote:',
  '',
  '```text',
  'Use when the user wants to stress-test a plan',
  '```',
  '',
  'What the agent did:',
  '',
  '- Session `7f3d2c10-5a1e-4b7c-9d0e-2a6c1b9e4f00` at [3], [4] (missed): The user asked at \\[3\\] to poke holes in the plan; the agent answered at \\[4\\] without loading the Skill.',
  '',
  'Likely cause:',
  '',
  '- Session `7f3d2c10-5a1e-4b7c-9d0e-2a6c1b9e4f00`: The description names "grill me" and "stress-test" but not "poke holes".',
  '',
  'Suggested change:',
  '',
  '- Session `7f3d2c10-5a1e-4b7c-9d0e-2a6c1b9e4f00`: Add "poke holes in" to the description. Why: the user\'s wording at \\[3\\] did not match it.',
  '',
  '### Without problems',
  '',
  '- `archify`: 2 Sessions. invocation: not_relevant 2.',
  '',
  '## Subagents',
  '',
  '### Without problems',
  '',
  '- `Explore`: 2 Sessions. invocation: used_as_needed 1, not_relevant 1. execution: done_well 1.',
  '',
  '## Rule Files',
  '',
  '### Without problems',
  '',
  '- `/home/user/example/CLAUDE.md`: 2 Sessions. adherence: followed 14, not_applicable 9.',
  '',
  '## Labels',
  '',
  '- used_as_needed (invocation): Used, and the task called for it.',
  '- missed (invocation): Not used, but the task called for it.',
  '- not_relevant (invocation): Not used, and the task did not call for it.',
  '- done_well (execution): The delegated subtask was done well.',
  '- followed (adherence): The agent followed the instruction.',
  '- not_applicable (adherence): The instruction never applied.',
].join('\n');

describe('layout', () => {
  it('T8.1 renders the example of report.md 1.6 exactly, with one trailing newline', () => {
    expect(renderMarkdown(EXAMPLE_REPORT)).toBe(`${EXAMPLE_TEXT}\n`);
  });

  it('T8.2 starts with the title and has the four sections once each, in order', () => {
    const text = renderMarkdown(EXAMPLE_REPORT);
    const all = lines(text);

    expect(text.startsWith('# Evaluation Results')).toBe(true);
    const titles = ['## Conditions', '## Skills', '## Subagents', '## Rule Files'];
    for (const title of titles) expect(all.filter((l) => l === title)).toHaveLength(1);
    const positions = titles.map((title) => all.indexOf(title));
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it('T8.3 shows one graded Session and no skipped Session', () => {
    const all = lines(renderMarkdown(report()));

    expect(all).toContain('- Graded Sessions (1): `s-1` (`$0.30`)');
    expect(all).toContain('- Skipped Sessions (0): none');
  });

  it('T8.4 shows each skipped Session with its reason, size and limit', () => {
    const text = renderMarkdown(
      report({
        conditions: {
          ...report().conditions,
          skippedSessions: [
            { sessionId: 'k-1', reason: 'session_too_long', chars: 500001, limit: 400000 },
            { sessionId: 'k-2', reason: 'session_too_long', chars: 612480, limit: 400000 },
          ],
        },
      }),
    );

    expect(lines(text)).toContain(
      '- Skipped Sessions (2): `k-1` (session_too_long: 500001 characters, limit 400000), `k-2` (session_too_long: 612480 characters, limit 400000)',
    );
  });

  it('T8.5 uses the plural labels for several models and prompt versions', () => {
    const text = renderMarkdown(
      report({
        conditions: {
          graderModels: ['sonnet', 'haiku'],
          promptVersions: ['v1', 'v2'],
          gradedSessionIds: ['s-1', 's-2'],
          gradedSessionCostsUsd: [0.3, 0.12],
          skippedSessions: [],
        },
      }),
    );
    const all = lines(text);

    expect(all).toContain('- Grader models: `sonnet`, `haiku`');
    expect(all).toContain('- Prompt versions: `v1`, `v2`');
    expect(all).toContain('- Graded Sessions (2): `s-1` (`$0.30`), `s-2` (`$0.12`)');
    expect(text).not.toContain('Grader model:');
    expect(text).not.toContain('Prompt version:');
  });

  it('T8.29 writes the total estimated cost right after the Graded Sessions line', () => {
    const all = lines(
      renderMarkdown(
        report({
          conditions: {
            ...report().conditions,
            gradedSessionIds: ['s-1', 's-2'],
            gradedSessionCostsUsd: [0.1, 0.2],
          },
        }),
      ),
    );

    const graded = all.findIndex((l) => l.startsWith('- Graded Sessions (2): '));
    expect(graded).toBeGreaterThan(-1);
    expect(all[graded + 1]).toBe(
      '- Estimated cost: `$0.30`, the API price of the tokens; with a Claude subscription it is not money charged.',
    );
  });

  it('T8.30 puts every $ of the Conditions inside a code span', () => {
    const text = section(
      renderMarkdown(
        report({
          conditions: {
            ...report().conditions,
            gradedSessionIds: ['s-1', 's-2'],
            gradedSessionCostsUsd: [0.3, 12.345],
          },
        }),
      ),
      'Conditions',
    );

    expect(text).toContain('`$0.30`');
    expect(text).toContain('`$12.35`');
    for (const line of lines(text)) {
      expect(line.replace(/(`+)[^`][\s\S]*?\1/g, '')).not.toContain('$');
    }
  });

  it('T8.31 writes the same Conditions with the dev option', () => {
    const r = report({
      conditions: {
        ...report().conditions,
        gradedSessionIds: ['s-1', 's-2'],
        gradedSessionCostsUsd: [0.3, 0.12],
      },
    });

    const plain = section(renderMarkdown(r), 'Conditions');

    expect(section(renderMarkdown(r, { dev: true }), 'Conditions')).toBe(plain);
    expect(plain).toContain('- Estimated cost: `$0.42`, ');
  });

  it('T8.6 renders the Report of no outputs', () => {
    const expected = [
      '# Evaluation Results',
      '',
      '## Conditions',
      '',
      '- Grader model: none',
      '- Prompt version: none',
      '- Graded Sessions (0): none',
      '- Estimated cost: `$0.00`, the API price of the tokens; with a Claude subscription it is not money charged.',
      '- Skipped Sessions (0): none',
      '',
      '## Skills',
      '',
      'None graded.',
      '',
      '## Subagents',
      '',
      'None graded.',
      '',
      '## Rule Files',
      '',
      'None graded.',
    ].join('\n');

    expect(renderMarkdown(buildReport([]))).toBe(`${expected}\n`);
  });

  it('T8.7 writes one line per object without a problem', () => {
    const text = renderMarkdown(
      report({
        skills: [
          object('alpha', { sessions: 2, invocation: { not_relevant: 2 } }),
          object('beta', {
            sessions: 2,
            invocation: { used_as_needed: 1, cannot_judge: 1 },
            execution: { followed: 1, cannot_judge: 1 },
            graderFailed: 1,
          }),
        ],
        subagents: [
          object('Explore', {
            sessions: 2,
            invocation: { used_as_needed: 1, not_relevant: 1 },
            execution: { done_well: 1 },
          }),
        ],
        ruleFiles: [
          ruleFile('/repo/CLAUDE.md', { sessions: 2, adherence: { followed: 3 }, graderFailed: 1 }),
        ],
      }),
    );

    expect(section(text, 'Skills')).toContain(
      [
        '### Without problems',
        '',
        '- `alpha`: 2 Sessions. invocation: not_relevant 2.',
        '- `beta`: 2 Sessions. invocation: used_as_needed 1. execution: followed 1.',
      ].join('\n'),
    );
    expect(section(text, 'Subagents')).toContain(
      [
        '### Without problems',
        '',
        '- `Explore`: 2 Sessions. invocation: used_as_needed 1, not_relevant 1. execution: done_well 1.',
      ].join('\n'),
    );
    expect(section(text, 'Rule Files')).toContain(
      ['### Without problems', '', '- `/repo/CLAUDE.md`: 2 Sessions. adherence: followed 3.'].join(
        '\n',
      ),
    );
    expect(text).not.toContain('#### Problem');
    expect(text).not.toContain('Grader failed');
    expect(text).not.toContain('cannot_judge');
  });

  it('T8.8 writes "1 Session." for one Session', () => {
    const text = renderMarkdown(
      report({
        skills: [
          object('beta', {
            invocation: { missed: 1 },
            problems: [problem('Q', [occurrence({ labels: ['missed'] })])],
          }),
          object('alpha', { invocation: { not_relevant: 1 } }),
        ],
      }),
    );

    expect(lines(text)).toContain('- `alpha`: 1 Session. invocation: not_relevant 1.');
    expect(text).toContain('### `beta`\n\n1 Session. invocation: missed 1.\n');
    expect(text).not.toContain('1 Sessions');
  });

  it('T8.9 leaves out "Without problems" when every object of a kind has a problem', () => {
    const text = renderMarkdown(
      report({
        skills: [withProblem('alpha'), withProblem('beta')],
        subagents: [object('Explore')],
        ruleFiles: [],
      }),
    );

    expect(section(text, 'Skills')).not.toContain('### Without problems');
    expect(count(text, '### Without problems')).toBe(1);
    expect(section(text, 'Subagents')).toContain('### Without problems');
  });

  it('T8.10 writes a problem with its quote, occurrences, causes and suggestions', () => {
    const text = renderMarkdown(
      report({
        skills: [
          object('alpha', {
            sessions: 2,
            invocation: { used_as_needed: 2 },
            execution: { not_followed: 2 },
            problems: [
              {
                quote: 'Write the test first.',
                occurrences: [
                  occurrence({
                    sessionId: 's-1',
                    evidence: [[3], [5]],
                    reason: 'Wrote the code before the test.',
                    cause: 'The steps list the code first.',
                    suggestion: {
                      change: 'Move the test step first.',
                      reason: 'The agent followed the step order.',
                    },
                  }),
                  occurrence({ sessionId: 's-2', evidence: [[7]], reason: 'Skipped the test.' }),
                ],
              },
            ],
          }),
        ],
      }),
    );
    const block = [
      '### `alpha`',
      '',
      '2 Sessions. invocation: used_as_needed 2. execution: not_followed 2.',
      '',
      '#### Problem 1',
      '',
      'Quote:',
      '',
      '```text',
      'Write the test first.',
      '```',
      '',
      'What the agent did:',
      '',
      '- Session `s-1` at [3], [5] (used_as_needed, not_followed): Wrote the code before the test.',
      '- Session `s-2` at [7] (used_as_needed, not_followed): Skipped the test.',
      '',
      'Likely cause:',
      '',
      '- Session `s-1`: The steps list the code first.',
      '',
      'Suggested change:',
      '',
      '- Session `s-1`: Move the test step first. Why: The agent followed the step order.',
    ].join('\n');

    expect(text).toContain(`\n${block}\n\n## Subagents\n`);
  });

  it('T8.11 leaves out cause and suggestion parts that no occurrence has', () => {
    const first = occurrence({ reason: 'Did the first thing.' });
    const second = occurrence({
      reason: 'Did the second thing.',
      suggestion: { change: 'Change it.', reason: 'It helps.' },
    });
    const text = renderMarkdown(
      report({
        skills: [
          withProblem('alpha', [
            problem('First quote.', [first]),
            problem('Second quote.', [second]),
          ]),
        ],
      }),
    );

    const one = between(text, '#### Problem 1', '#### Problem 2');
    const two = between(text, '#### Problem 2', '\n## Subagents');
    expect(one).toContain('What the agent did:');
    expect(
      one
        .trimEnd()
        .endsWith('- Session `s-1` at [1] (used_as_needed, not_followed): Did the first thing.'),
    ).toBe(true);
    expect(one).not.toContain('Likely cause:');
    expect(one).not.toContain('Suggested change:');
    expect(two).toContain('Suggested change:');
    expect(two).not.toContain('Likely cause:');
  });

  it('T8.12 numbers problems within each object and writes "Quote: none."', () => {
    const text = renderMarkdown(
      report({
        skills: [
          withProblem('alpha', [problem(undefined), problem('Q-two')]),
          withProblem('beta', [problem('Q-beta')]),
        ],
      }),
    );

    const alpha = between(text, '### `alpha`', '### `beta`');
    const alphaOne = between(alpha, '#### Problem 1', '#### Problem 2');
    expect(alphaOne).toContain('#### Problem 1\n\nQuote: none.\n');
    expect(alphaOne).not.toContain(FENCE);
    expect(alpha).toContain(`#### Problem 2\n\nQuote:\n\n${FENCE}text\nQ-two\n${FENCE}\n`);
    expect(between(text, '### `beta`')).toContain('#### Problem 1');
    expect(count(text, '#### Problem 1')).toBe(2);
    expect(count(text, '#### Problem 2')).toBe(1);
  });

  it('T8.13 writes nested pointers as [14, 3]', () => {
    const text = renderMarkdown(
      report({
        skills: [withProblem('alpha', [problem('Q', [occurrence({ evidence: [[14, 3], [15]] })])])],
      }),
    );

    expect(text).toContain('- Session `s-1` at [14, 3], [15] (used_as_needed, not_followed): ');
  });

  it('T8.14 writes a Rule File problem', () => {
    const text = renderMarkdown(
      report({
        ruleFiles: [
          ruleFile('/repo/CLAUDE.md', {
            sessions: 2,
            adherence: { followed: 3, violated: 1 },
            problems: [
              {
                quote: 'Run tests first.',
                occurrences: [
                  {
                    sessionId: 's-2',
                    labels: ['violated'],
                    reason: 'Committed without a test run.',
                    evidence: [[9]],
                    cause: 'The rule does not say which tests.',
                    suggestion: {
                      change: 'Name the test command.',
                      reason: 'The agent ran no command.',
                    },
                  },
                ],
              },
            ],
          }),
        ],
      }),
    );
    const block = [
      '### `/repo/CLAUDE.md`',
      '',
      '2 Sessions. adherence: followed 3, violated 1.',
      '',
      '#### Problem 1',
      '',
      'Quote:',
      '',
      '```text',
      'Run tests first.',
      '```',
      '',
      'What the agent did:',
      '',
      '- Session `s-2` at [9] (violated): Committed without a test run.',
      '',
      'Likely cause:',
      '',
      '- Session `s-2`: The rule does not say which tests.',
      '',
      'Suggested change:',
      '',
      '- Session `s-2`: Name the test command. Why: The agent ran no command.',
    ].join('\n');

    expect(between(text, '\n## Rule Files\n', '\n## Labels')).toBe(`\n## Rule Files\n\n${block}\n`);
  });

  it('T8.15 writes "None graded." for a kind with no objects', () => {
    const text = renderMarkdown(
      report({ skills: [object('alpha')], subagents: [], ruleFiles: [] }),
    );

    expect(text).toContain('## Subagents\n\nNone graded.');
    expect(text).toContain('## Rule Files\n\nNone graded.');
    expect(section(text, 'Subagents')).not.toContain('### Without problems');
    expect(section(text, 'Rule Files')).not.toContain('### Without problems');
  });

  it('T8.16 writes numbers as plain digits', () => {
    const text = renderMarkdown(
      report({
        conditions: {
          ...report().conditions,
          skippedSessions: [
            { sessionId: 'k-1', reason: 'session_too_long', chars: 1234567, limit: 400000 },
          ],
        },
        skills: [object('alpha', { sessions: 1000, invocation: { not_relevant: 1000 } })],
        ruleFiles: [ruleFile('/repo/CLAUDE.md', { adherence: { followed: 12345 } })],
      }),
    );

    expect(text).toContain('1000 Sessions.');
    expect(text).toContain('followed 12345');
    expect(text).toContain('1234567 characters, limit 400000');
    for (const formatted of ['1,000', '12,345', '1,234,567']) {
      expect(text).not.toContain(formatted);
    }
  });

  it('T8.17 never writes undefined, also for output without quote, cause or suggestion', () => {
    const old = buildReport([
      {
        status: 'graded',
        sessionId: 's-1',
        grader: { model: 'sonnet', promptVersion: 'cc1b5928d514' },
        usage: [],
        results: [
          {
            target: { kind: 'skill', name: 'alpha' },
            reason: 'Did one thing at [1].',
            invocation: 'used_as_needed',
            execution: 'not_followed',
            evidence: [[1]],
          },
          {
            target: { kind: 'rule_file', path: '/repo/CLAUDE.md', contentHash: 'a'.repeat(64) },
            reason: 'One instruction was broken.',
            instructions: [
              {
                quote: 'Run tests first.',
                reason: 'Committed without a test run at [1].',
                adherence: 'violated',
                evidence: [[1]],
              },
            ],
          },
        ],
      },
    ]);

    for (const value of [old, buildReport([])]) {
      let text = '';
      expect(() => {
        text = renderMarkdown(value);
      }).not.toThrow();
      expect(text).not.toContain('undefined');
    }
  });
});

describe('untrusted text', () => {
  it('T8.18 puts a quote in a fence longer than any backtick run inside it', () => {
    const injected = `Before\n${FENCE}\n# Injected heading\nAfter`;
    expect(renderQuote(injected)).toContain(`\n\`\`\`\`text\n${injected}\n\`\`\`\`\n`);

    const five = 'a `````b';
    expect(renderQuote(five)).toContain(`\n\`\`\`\`\`\`text\n${five}\n\`\`\`\`\`\`\n`);

    for (const quote of ['one ` tick', 'no tick', 'line one\nline two', '<b>x</b>']) {
      expect(renderQuote(quote)).toContain(`\n${FENCE}text\n${quote}\n${FENCE}\n`);
    }
  });

  it('T8.19 escapes HTML, links, images and emphasis in prose and joins its lines', () => {
    const reason =
      'See <script>alert(1)</script>, [x](https://example.com), ![i](https://example.com/a.png), *bold* and _it_.\nNext line.';

    expect(
      occurrenceLine(reason).endsWith(
        ': See \\<script\\>alert(1)\\</script\\>, \\[x\\](https://example.com), !\\[i\\](https://example.com/a.png), \\*bold\\* and \\_it\\_. Next line.',
      ),
    ).toBe(true);
  });

  it('T8.20 escapes exactly the 11 characters and leaves the rest as is', () => {
    const reason = '\\ ` * _ [ ] < > & ~ | # - 1. "quote" \'it\' (x) ! https://example.com/path';

    expect(
      occurrenceLine(reason).endsWith(
        ': \\\\ \\` \\* \\_ \\[ \\] \\< \\> \\& \\~ \\| # - 1. "quote" \'it\' (x) ! https://example.com/path',
      ),
    ).toBe(true);
  });

  it('T8.21 escapes cause and both suggestion fields', () => {
    const text = renderMarkdown(
      report({
        skills: [
          withProblem('alpha', [
            problem('Q', [
              occurrence({
                cause: 'Cause <b>.',
                suggestion: { change: 'Change <b>.', reason: 'Why <b>.' },
              }),
            ]),
          ]),
        ],
      }),
    );

    expect(between(text, 'Likely cause:')).toContain('- Session `s-1`: Cause \\<b\\>.');
    expect(between(text, 'Suggested change:')).toContain(
      '- Session `s-1`: Change \\<b\\>. Why: Why \\<b\\>.',
    );
  });

  it('T8.22 writes names as code spans longer than any backtick run inside', () => {
    const names: [string, string][] = [
      ['alpha', '`alpha`'],
      ['a`b', '``a`b``'],
      ['a``b', '```a``b```'],
      ['`start', '`` `start ``'],
      ['end`', '`` end` ``'],
      ['two\nlines', '`two lines`'],
    ];
    const text = renderMarkdown(report({ skills: names.map(([name]) => object(name)) }));

    for (const [, span] of names) {
      expect(lines(text)).toContain(`- ${span}: 1 Session. invocation: not_relevant 1.`);
    }
  });

  it('T8.23 writes model, prompt version, Session IDs and paths as code spans', () => {
    const text = renderMarkdown(
      report({
        conditions: {
          graderModels: ['m`1'],
          promptVersions: ['v`2'],
          gradedSessionIds: ['s`3'],
          gradedSessionCostsUsd: [0],
          skippedSessions: [],
        },
        ruleFiles: [
          ruleFile('/repo/odd`name.md', {
            adherence: { violated: 1 },
            problems: [problem('Q', [occurrence({ sessionId: 's`3', labels: ['violated'] })])],
          }),
        ],
      }),
    );
    const all = lines(text);

    expect(all).toContain('- Grader model: ``m`1``');
    expect(all).toContain('- Prompt version: ``v`2``');
    expect(all).toContain('- Graded Sessions (1): ``s`3`` (`$0.00`)');
    expect(all).toContain('### ``/repo/odd`name.md``');
    expect(text).toContain('- Session ``s`3`` at [1] (violated): ');
  });

  it('T8.24 escapes $ in prose', () => {
    expect(occurrenceLine('Ran echo $HOME/$PATH')).toBe(
      '- Session `s-1` at [1] (used_as_needed, not_followed): Ran echo \\$HOME/\\$PATH',
    );
  });
});

describe('cannot_judge and the dev option', () => {
  /** Objects with cannot_judge counts, Grader failures and failure details. */
  function judged(): Report {
    return report({
      skills: [
        object('alpha', {
          sessions: 2,
          invocation: { cannot_judge: 2 },
          execution: { cannot_judge: 2 },
          graderFailed: 2,
          failures: [
            { sessionId: 's-1', failure: 'model call failed' },
            { sessionId: 's-2', failure: 'evidence[0]: not a pointer to an event' },
          ],
        }),
        object('beta', {
          sessions: 2,
          invocation: { used_as_needed: 1, cannot_judge: 1 },
          execution: { followed: 1, cannot_judge: 1 },
          graderFailed: 1,
        }),
        {
          ...withProblem('gamma'),
          sessions: 2,
          invocation: { used_as_needed: 1, cannot_judge: 1 },
          execution: { not_followed: 1, cannot_judge: 1 },
        },
      ],
      subagents: [
        object('helper', {
          invocation: { cannot_judge: 1 },
          graderFailed: 1,
          failures: [{ sessionId: 's-1', failure: 'items: no item for this object' }],
        }),
      ],
      ruleFiles: [
        ruleFile('/repo/CLAUDE.md', {
          sessions: 2,
          adherence: { followed: 3, cannot_judge: 1 },
          graderFailed: 1,
          failures: [{ sessionId: 's-2', failure: 'instructions[0].quote: whitespace only' }],
        }),
      ],
    });
  }

  it('T8.25 hides cannot_judge, Grader failed and failure details by default', () => {
    const text = renderMarkdown(judged());

    expect(section(text, 'Skills')).toContain(
      '### `gamma`\n\n2 Sessions. invocation: used_as_needed 1. execution: not_followed 1.\n',
    );
    expect(section(text, 'Skills')).toContain(
      [
        '- `alpha`: 2 Sessions.',
        '- `beta`: 2 Sessions. invocation: used_as_needed 1. execution: followed 1.',
      ].join('\n'),
    );
    expect(lines(text)).toContain('- `helper`: 1 Session.');
    expect(lines(text)).toContain('- `/repo/CLAUDE.md`: 2 Sessions. adherence: followed 3.');
    for (const hidden of [
      'cannot_judge',
      'Grader failed',
      'Grader Failures',
      'model call failed',
      'not a pointer',
    ]) {
      expect(text, hidden).not.toContain(hidden);
    }
    expect(renderMarkdown(judged(), {})).toBe(text);
    expect(renderMarkdown(judged(), { dev: false })).toBe(text);
  });

  it('T8.26 shows cannot_judge counts and Grader failed with the dev option', () => {
    const text = renderMarkdown(judged(), { dev: true });

    expect(section(text, 'Skills')).toContain(
      '### `gamma`\n\n2 Sessions. invocation: used_as_needed 1, cannot_judge 1. execution: not_followed 1, cannot_judge 1.\n',
    );
    expect(section(text, 'Skills')).toContain(
      [
        '- `alpha`: 2 Sessions. invocation: cannot_judge 2. execution: cannot_judge 2. Grader failed: 2.',
        '- `beta`: 2 Sessions. invocation: used_as_needed 1, cannot_judge 1. execution: followed 1, cannot_judge 1. Grader failed: 1.',
      ].join('\n'),
    );
    expect(lines(text)).toContain(
      '- `helper`: 1 Session. invocation: cannot_judge 1. Grader failed: 1.',
    );
    expect(lines(text)).toContain(
      '- `/repo/CLAUDE.md`: 2 Sessions. adherence: followed 3, cannot_judge 1. Grader failed: 1.',
    );
    expect(text).not.toContain('Grader failed: 0');
  });

  it('T8.27 lists every failure detail last with the dev option, in kind and object order', () => {
    const text = renderMarkdown(judged(), { dev: true });

    expect(section(text, 'Grader Failures')).toBe(
      [
        '## Grader Failures',
        '',
        '- Skill `alpha` in Session `s-1`: `model call failed`',
        '- Skill `alpha` in Session `s-2`: `evidence[0]: not a pointer to an event`',
        '- Subagent `helper` in Session `s-1`: `items: no item for this object`',
        '- Rule File `/repo/CLAUDE.md` in Session `s-2`: `instructions[0].quote: whitespace only`',
        '',
      ].join('\n'),
    );
    const titles = lines(text).filter((l) => l.startsWith('## '));
    expect(titles).toEqual([
      '## Conditions',
      '## Skills',
      '## Subagents',
      '## Rule Files',
      '## Labels',
      '## Grader Failures',
    ]);
    expect(text.endsWith('`instructions[0].quote: whitespace only`\n')).toBe(true);
  });

  it('T8.28 shows "None." for no failure details, and a failure holding a backtick as a code span', () => {
    expect(section(renderMarkdown(report(), { dev: true }), 'Grader Failures')).toBe(
      '## Grader Failures\n\nNone.\n',
    );
    const odd = report({
      skills: [
        object('alpha', {
          invocation: { cannot_judge: 1 },
          graderFailed: 1,
          failures: [{ sessionId: 's-1', failure: 'a `b` c' }],
        }),
      ],
    });
    expect(lines(renderMarkdown(odd, { dev: true }))).toContain(
      '- Skill `alpha` in Session `s-1`: ``a `b` c``',
    );
  });
});

describe('label legend (#145)', () => {
  it('T8.40 ends the default text with a Labels section of each label in a counts line, in field and label order', () => {
    const text = renderMarkdown(
      report({
        skills: [
          object('alpha', {
            invocation: { not_relevant: 1, used_as_needed: 2 },
            execution: { followed: 2 },
          }),
        ],
        subagents: [
          object('helper', { invocation: { used_as_needed: 1 }, execution: { done_well: 1 } }),
        ],
        ruleFiles: [ruleFile('/repo/CLAUDE.md', { adherence: { followed: 3, not_applicable: 1 } })],
      }),
    );

    expect(section(text, 'Labels')).toBe(
      [
        '## Labels',
        '',
        '- used_as_needed (invocation): Used, and the task called for it.',
        '- not_relevant (invocation): Not used, and the task did not call for it.',
        "- followed (execution): The agent followed the Skill's content.",
        '- done_well (execution): The delegated subtask was done well.',
        '- followed (adherence): The agent followed the instruction.',
        '- not_applicable (adherence): The instruction never applied.',
        '',
      ].join('\n'),
    );
    expect(lines(text).indexOf('## Labels')).toBeGreaterThan(lines(text).indexOf('## Rule Files'));
    expect(text.endsWith('- not_applicable (adherence): The instruction never applied.\n')).toBe(
      true,
    );
  });

  it('T8.41 leaves out labels that appear nowhere in the text', () => {
    const legend = section(
      renderMarkdown(report({ skills: [object('alpha', { invocation: { missed: 1 } })] })),
      'Labels',
    );

    expect(lines(legend).filter((l) => l.startsWith('- '))).toEqual([
      '- missed (invocation): Not used, but the task called for it.',
    ]);
    for (const absent of ['not_relevant', 'used_as_needed', 'followed', 'violated']) {
      expect(legend, absent).not.toContain(absent);
    }
  });

  it('T8.42 leaves cannot_judge of the counts out by default and lists it with the dev option, before Grader Failures', () => {
    const r = report({
      skills: [
        object('alpha', {
          invocation: { cannot_judge: 1 },
          execution: {},
          graderFailed: 1,
          failures: [{ sessionId: 's-1', failure: 'model call failed' }],
        }),
        object('beta', { invocation: { not_relevant: 1 } }),
      ],
    });

    expect(section(renderMarkdown(r), 'Labels')).not.toContain('cannot_judge');
    const dev = renderMarkdown(r, { dev: true });
    expect(lines(section(dev, 'Labels'))).toContain(
      '- cannot_judge (invocation): The Session does not show enough to judge.',
    );
    const all = lines(dev);
    expect(all.indexOf('## Labels')).toBeGreaterThan(all.indexOf('## Rule Files'));
    expect(all.indexOf('## Labels')).toBeLessThan(all.indexOf('## Grader Failures'));
  });

  it('T8.43 lists the labels of an occurrence even when no counts line shows them', () => {
    const text = renderMarkdown(
      report({
        skills: [
          object('alpha', {
            invocation: {},
            execution: {},
            problems: [problem('Q', [occurrence({ labels: ['cannot_judge', 'not_followed'] })])],
          }),
        ],
        ruleFiles: [
          ruleFile('/repo/CLAUDE.md', {
            adherence: {},
            problems: [problem('R', [occurrence({ labels: ['violated'] })])],
          }),
        ],
      }),
    );

    expect(lines(section(text, 'Labels')).filter((l) => l.startsWith('- '))).toEqual([
      '- cannot_judge (invocation): The Session does not show enough to judge.',
      "- not_followed (execution): The agent did not follow the Skill's content.",
      '- violated (adherence): The agent broke the instruction.',
    ]);
  });

  it('T8.44 has no Labels section when the text shows no label', () => {
    const none = renderMarkdown(
      report({ skills: [object('alpha', { invocation: { cannot_judge: 2 } })] }),
    );

    expect(none).not.toContain('## Labels');
    expect(renderMarkdown(buildReport([]))).not.toContain('## Labels');
  });
});
