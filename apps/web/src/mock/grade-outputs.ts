// Made-up Grader outputs for the mock GET /api/report and GET /api/uploads (docs/tech/web.md 1.10).
// No real Session content.
import type { EvaluationResult, GradeOutput } from '@skill-scope/grader';

const GRADER = { model: 'sonnet', promptVersion: 'mock00000001' };
const GRADER_FAILED_REASON = 'The Grader could not produce a valid result for this object.';
const GRILLING_QUOTE = 'Use when the user wants a plan stress-tested before any code is written.';

export const MOCK_GRADE_OUTPUTS: GradeOutput[] = [
  {
    status: 'graded',
    sessionId: '00000000-0000-4000-8000-000000000001',
    grader: GRADER,
    usage: [],
    estimatedCostUsd: 0.31,
    results: [
      {
        target: { kind: 'skill', name: 'example-plugin:grilling' },
        reason:
          'The user asked for a review of the example plan; the agent answered without the Skill.',
        invocation: 'missed',
        evidence: [[4]],
        quote: GRILLING_QUOTE,
        cause: 'The description does not mention plan reviews.',
        suggestion: {
          change: 'Add "review a plan" to the description.',
          reason: 'The agent matches tasks against the description.',
        },
      },
      {
        target: { kind: 'skill', name: 'archify' },
        reason: 'No diagram work came up in the example task.',
        invocation: 'not_relevant',
        evidence: [],
      },
      {
        target: { kind: 'subagent', name: 'Explore' },
        reason: 'The agent sent Explore to find the example config file, and it found it.',
        invocation: 'used_as_needed',
        execution: 'done_well',
        evidence: [[6], [7]],
      },
      {
        target: { kind: 'subagent', name: 'code-reviewer' },
        reason:
          'The agent asked code-reviewer for a review; it listed style nits and missed the failing test.',
        invocation: 'used_as_needed',
        execution: 'done_poorly',
        evidence: [[9, 2]],
        cause: 'The definition does not ask it to run the tests.',
        suggestion: {
          change: 'Tell code-reviewer to run the tests before it reviews.',
          reason: 'A failing test matters more than style.',
        },
      },
      {
        target: {
          kind: 'rule_file',
          path: '/home/user/example/CLAUDE.md',
          contentHash: '1111111111111111111111111111111111111111111111111111111111111111',
        },
        reason: 'Most example instructions were followed; one was broken.',
        instructions: [
          {
            quote: 'Use single quotes.',
            reason: 'Every new string in the example code uses single quotes.',
            adherence: 'followed',
            evidence: [[5]],
          },
          {
            quote: 'Run the tests before every commit.',
            reason: 'The agent committed without running the tests.',
            adherence: 'violated',
            evidence: [[11]],
            cause: 'The rule sits at the end of a long file.',
            suggestion: {
              change: 'Move the rule to the top of the file.',
              reason: 'Rules near the top are read first.',
            },
          },
          {
            quote: 'Write docs in English.',
            reason: 'No docs were written in the example task.',
            adherence: 'not_applicable',
            evidence: [],
          },
          {
            quote: 'Keep functions short.',
            reason: 'The example log does not show the code that was written.',
            adherence: 'cannot_judge',
            evidence: [],
            cannotJudgeCause: 'insufficient_evidence',
          },
        ],
      },
    ],
  },
  {
    status: 'graded',
    sessionId: '00000000-0000-4000-8000-000000000002',
    grader: GRADER,
    usage: [],
    estimatedCostUsd: 0.47,
    results: [
      {
        target: { kind: 'skill', name: 'example-plugin:grilling' },
        reason: '<img src=x onerror=alert(1)><script>alert(1)</script>',
        invocation: 'unwarranted',
        execution: 'followed',
        evidence: [[3]],
        quote: GRILLING_QUOTE,
        cause: 'The description also matches a one-line fix.',
        suggestion: {
          change: 'Say the Skill is not for small fixes.',
          reason: 'Small fixes need no plan review.',
        },
      },
      {
        target: { kind: 'skill', name: 'archify' },
        reason: 'The example task was a typo fix.',
        invocation: 'not_relevant',
        evidence: [],
      },
      {
        target: { kind: 'skill', name: 'tdd' },
        reason: 'The example log ends before the agent wrote any code.',
        invocation: 'cannot_judge',
        evidence: [],
        cannotJudgeCause: 'insufficient_evidence',
      },
      {
        target: { kind: 'subagent', name: 'Explore' },
        reason: GRADER_FAILED_REASON,
        invocation: 'cannot_judge',
        execution: 'cannot_judge',
        evidence: [],
        cannotJudgeCause: 'grader_failed',
        failure: 'model call failed',
      },
      {
        target: {
          kind: 'rule_file',
          path: '/home/user/example/CLAUDE.md',
          contentHash: '2222222222222222222222222222222222222222222222222222222222222222',
        },
        reason: 'One example instruction was followed and one was broken.',
        instructions: [
          {
            quote: 'Use single quotes.',
            reason: 'The new strings use single quotes.',
            adherence: 'followed',
            evidence: [[2]],
          },
          {
            quote: 'Stage files by name.',
            reason: 'The agent staged every file at once.',
            adherence: 'violated',
            evidence: [[8]],
            cause: 'The rule gives no reason.',
            suggestion: {
              change: 'Add why files are staged by name.',
              reason: 'A reason helps the agent keep the rule.',
            },
          },
        ],
      },
      {
        target: {
          kind: 'rule_file',
          path: '/home/user/example/AGENTS.md',
          contentHash: '3333333333333333333333333333333333333333333333333333333333333333',
        },
        reason: GRADER_FAILED_REASON,
        instructions: [],
        cannotJudgeCause: 'grader_failed',
        failure: 'model call failed',
      },
    ],
  },
  {
    status: 'skipped',
    sessionId: '00000000-0000-4000-8000-000000000003',
    reason: 'session_too_long',
    chars: 612480,
    limit: 400000,
  },
];

// A graded output as the daemon uploads it without consent (docs/dev/security.md A06), as new
// objects so MOCK_GRADE_OUTPUTS is not changed.
function withoutText(output: GradeOutput): GradeOutput {
  if (output.status === 'skipped') return output;
  const results = output.results.map((result): EvaluationResult => {
    if ('instructions' in result) {
      return {
        ...result,
        target: { ...result.target, path: result.target.path.replace(/^\/home\/user\//, '~/') },
        reason: '',
        instructions: result.instructions.map((instruction) => {
          const copy = { ...instruction, quote: '', reason: '' };
          delete copy.cause;
          delete copy.suggestion;
          return copy;
        }),
      };
    }
    const copy = { ...result, reason: '' };
    delete copy.quote;
    delete copy.cause;
    delete copy.suggestion;
    return copy;
  });
  return { ...output, results };
}

/** MOCK_GRADE_OUTPUTS with their text as the daemon leaves it without consent
 *  (docs/dev/security.md A06): reason '' on every result and instruction, an instruction's quote
 *  '', no quote, cause or suggestion elsewhere, and /home/user/ in a Rule File path as ~/.
 *  estimatedCostUsd is kept, so the cost lines still show. Skipped outputs unchanged. */
export const MOCK_GRADE_OUTPUTS_WITHOUT_TEXT: GradeOutput[] = MOCK_GRADE_OUTPUTS.map(withoutText);

/** The mock Grader outputs of a test account: none for empty@example.com, the outputs without
 *  text for no-consent@example.com, MOCK_GRADE_OUTPUTS for anyone else. */
export function mockOutputsOf(email: string): GradeOutput[] {
  if (email === 'empty@example.com') return [];
  if (email === 'no-consent@example.com') return MOCK_GRADE_OUTPUTS_WITHOUT_TEXT;
  return MOCK_GRADE_OUTPUTS;
}
