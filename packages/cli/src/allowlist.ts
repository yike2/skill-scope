// The upload allowlist (docs/dev/security.md A06): what of a Grader output may leave the machine.
import { homedir } from 'node:os';

import type {
  EventPath,
  GradeOutput,
  InstructionResult,
  RuleFileResult,
  SkillResult,
  SubagentResult,
  Suggestion,
} from '@skill-scope/grader';

/** The output as it may be uploaded (docs/dev/security.md A06). Builds a new object; never mutates. */
export function toUploadOutput(
  output: GradeOutput,
  uploadModelText: boolean,
  home: string = homedir(),
): GradeOutput {
  if (output.status === 'skipped') {
    const { status, sessionId, reason, chars, limit } = output;
    return { status, sessionId, reason, chars, limit };
  }
  return {
    status: output.status,
    sessionId: output.sessionId,
    grader: { model: output.grader.model, promptVersion: output.grader.promptVersion },
    usage: output.usage.map(({ model, input, output, cacheRead, cacheWrite }) => ({
      model,
      input,
      output,
      cacheRead,
      cacheWrite,
    })),
    ...(output.estimatedCostUsd !== undefined && { estimatedCostUsd: output.estimatedCostUsd }),
    results: output.results.map((result) =>
      'instructions' in result
        ? ruleFileResult(result, uploadModelText, home)
        : objectResult(result, uploadModelText),
    ),
  };
}

function ruleFileResult(result: RuleFileResult, consent: boolean, home: string): RuleFileResult {
  return {
    target: {
      kind: 'rule_file',
      path: withoutHome(result.target.path, home),
      contentHash: result.target.contentHash,
    },
    reason: consent ? result.reason : '',
    instructions: result.instructions.map((instruction) => instructionResult(instruction, consent)),
    ...(result.cannotJudgeCause !== undefined && { cannotJudgeCause: result.cannotJudgeCause }),
    ...(result.failure !== undefined && { failure: result.failure }),
  };
}

function instructionResult(instruction: InstructionResult, consent: boolean): InstructionResult {
  return {
    quote: consent ? instruction.quote : '',
    reason: consent ? instruction.reason : '',
    adherence: instruction.adherence,
    evidence: copyEvidence(instruction.evidence),
    ...(instruction.cannotJudgeCause !== undefined && {
      cannotJudgeCause: instruction.cannotJudgeCause,
    }),
    ...(consent && instruction.cause !== undefined && { cause: instruction.cause }),
    ...(consent &&
      instruction.suggestion !== undefined && {
        suggestion: copySuggestion(instruction.suggestion),
      }),
  };
}

function objectResult(
  result: SkillResult | SubagentResult,
  consent: boolean,
): SkillResult | SubagentResult {
  return {
    target: { kind: result.target.kind, name: result.target.name },
    reason: consent ? result.reason : '',
    invocation: result.invocation,
    ...(result.execution !== undefined && { execution: result.execution }),
    evidence: copyEvidence(result.evidence),
    ...(result.cannotJudgeCause !== undefined && { cannotJudgeCause: result.cannotJudgeCause }),
    ...(result.failure !== undefined && { failure: result.failure }),
    ...(consent && result.quote !== undefined && { quote: result.quote }),
    ...(consent && result.cause !== undefined && { cause: result.cause }),
    ...(consent &&
      result.suggestion !== undefined && { suggestion: copySuggestion(result.suggestion) }),
  } as SkillResult | SubagentResult;
}

function copyEvidence(evidence: EventPath[]): EventPath[] {
  return evidence.map((path) => [...path]);
}

function copySuggestion(suggestion: Suggestion): Suggestion {
  return { change: suggestion.change, reason: suggestion.reason };
}

/** Replaces a whole-segment home-folder prefix with `~`; an empty home or `/` replaces nothing. */
function withoutHome(path: string, home: string): string {
  const prefix = home.replace(/\/+$/, '');
  if (prefix === '') return path;
  if (path === prefix) return '~';
  if (path.startsWith(`${prefix}/`)) return `~${path.slice(prefix.length)}`;
  return path;
}
