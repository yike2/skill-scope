import { describe, expect, it } from 'vitest';

import { mask, maskResult } from './mask.ts';
import type { RuleFileResult, SkillResult, SubagentResult } from './result.ts';
import { GRADER_FAILED_REASON } from './validate.ts';

// --- Secret-like test strings ---------------------------------------------------------------
// Every key, token and PEM text is built at runtime from a split prefix and one repeated
// character, so no prefix literal or high-entropy run appears in this file (secret scanning).

/** The joined prefix parts followed by `n` copies of `char`. */
function token(prefix: string[], char: string, n: number): string {
  return prefix.join('') + char.repeat(n);
}

/** An OpenAI-style key: `sk-` and `n` characters. */
const sk = (n: number, extra: string[] = []): string => token(['s', 'k-', ...extra], 'a', n);
/** An Anthropic key of about 100 characters. */
const ANTHROPIC = token(['s', 'k-', 'ant-', 'api03-'], 'a', 93) + 'AA';
/** A GitHub classic token: `gh` + `p`, `o`, `u`, `s` or `r` + `_` and `n` characters. */
const gh = (letter: string, n = 36): string => token(['gh', letter, '_'], 'a', n);
/** A GitHub fine-grained token: `github_pat_` and `n` characters, then `_` and 59 more when full. */
const pat = (n = 22, full = false): string =>
  token(['git', 'hub_', 'pat_'], 'a', n) + (full ? '_' + 'b'.repeat(59) : '');
/** An AWS access key id: `AKIA` and `n` upper-case characters. */
const akia = (n = 16): string => token(['AK', 'IA'], 'A', n);
/** A Slack token: `xox` + `b`, `p`, `a` or `r` + `-` and `n` characters. */
const slack = (letter: string, n = 10): string => token(['xo', 'x', letter, '-'], '1', n);
/** A Slack token with numeric and alphanumeric parts. */
const slackFull = (letter: string): string =>
  `${slack(letter, 10)}-${'2'.repeat(12)}-${'a'.repeat(24)}`;
/** A Skill Scope Runtime token: `ssr_` and `n` characters. */
const ssr = (n = 43): string => token(['ss', 'r_'], 'a', n);
/** One base64url JSON part of a JWT: `eyJ` and `n` characters. */
const jwtPart = (n = 8): string => token(['ey', 'J'], 'a', n);
const JWT = `${jwtPart()}.${jwtPart()}.${'s'.repeat(20)}`;

const DASHES = '-'.repeat(5);
/** A PEM header such as `-----BEGIN RSA PRIVATE KEY-----`; `type` ends in a space or is empty. */
const pemHeader = (type: string, kind = 'PRIVATE KEY'): string =>
  [DASHES, 'BEGIN ', type, kind, DASHES].join('');
const pemFooter = (type: string, kind = 'PRIVATE KEY'): string =>
  [DASHES, 'END ', type, kind, DASHES].join('');
/** A PEM block across several lines, with `inside` as its body. */
const pem = (type: string, inside = `${'a'.repeat(64)}\n${'a'.repeat(20)}`, kind?: string) =>
  `${pemHeader(type, kind)}\n${inside}\n${pemFooter(type, kind)}`;

const EMAIL = 'me@example.com';

/** Inputs that each hold at least one masked format. */
const MASKED_EXAMPLES = [
  `key ${ANTHROPIC} end`,
  `Use ${sk(48, ['proj-'])} here`,
  ...['p', 'o', 'u', 's', 'r'].map((letter) => `Token ${gh(letter)} here`),
  `Token ${pat(22, true)}`,
  `key=${akia()},`,
  `Slack ${slackFull('b')} here`,
  `Runtime ${ssr()} here`,
  `Bearer ${JWT}`,
  `before\n${pem('RSA ')}\nafter`,
  `${pem('RSA ')} between ${pem('EC ')}`,
  `none ${jwtPart()}.${jwtPart()}. alg`,
  `Never commit ${pemHeader('RSA ')} files.`,
  `Mail ${EMAIL} now`,
  'first.last+tag@mail.example.co.uk',
  'git@github.com:owner/repo',
  'a@b.co',
  ...['me@163.com', 'me@126.com', 'me@1password.com', 'me@3m.com'],
  sk(40),
];

// --- mask -----------------------------------------------------------------------------------

describe('mask: formats that are masked', () => {
  it('T10.1 masks a PEM private key block across lines as one ****, keeping the text around it', () => {
    for (const type of ['RSA ', 'EC ', 'OPENSSH ', '']) {
      expect(mask(`before\n${pem(type)}\nafter`)).toBe('before\n****\nafter');
    }
    expect(mask(`${pem('RSA ')} between ${pem('EC ')}`)).toBe('**** between ****');
  });

  it('T10.2 masks a PEM header with no END line to the end of the text', () => {
    expect(mask(`Key: ${pemHeader('RSA ')}\n${'a'.repeat(64)}\nmore lines`)).toBe('Key: ****');
  });

  it('T10.3 masks the rest of an instruction that quotes a bare PEM header', () => {
    expect(mask(`Never commit ${pemHeader('RSA ')} files. Keep keys in a vault.`)).toBe(
      'Never commit ****',
    );
  });

  it('T10.4 masks a PEM block holding an email as exactly one ****', () => {
    expect(mask(pem('RSA ', `${'a'.repeat(64)}\n${EMAIL}\n${'a'.repeat(20)}`))).toBe('****');
  });

  it('T10.5 masks a JWT whole, also with an empty signature or at the end of a sentence', () => {
    expect(mask(`Bearer ${JWT} sent`)).toBe('Bearer **** sent');
    expect(mask(`none ${jwtPart(8)}.${jwtPart(8)}. alg`)).toBe('none **** alg');
    expect(mask(`The token was ${jwtPart()}.${jwtPart()}.`)).toBe('The token was ****');
  });

  it('T10.6 masks an Anthropic key whole through the sk- rule', () => {
    expect(ANTHROPIC.length).toBeGreaterThan(100);
    expect(mask(`Use ${ANTHROPIC} here`)).toBe('Use **** here');
  });

  it('T10.7 masks OpenAI keys whole, from 32 characters after sk-', () => {
    expect(mask(`a ${sk(48)} b`)).toBe('a **** b');
    expect(mask(`a ${sk(48, ['proj-'])} b`)).toBe('a **** b');
    expect(mask(`a ${sk(48, ['svcacct-'])} b`)).toBe('a **** b');
    expect(mask(`a ${sk(32)} b`)).toBe('a **** b');
  });

  it('T10.8 masks each GitHub classic token whole', () => {
    for (const letter of ['p', 'o', 'u', 's', 'r']) {
      expect(mask(`token ${gh(letter)} end`)).toBe('token **** end');
    }
  });

  it('T10.9 masks a GitHub fine-grained token whole, from 22 characters', () => {
    expect(mask(`token ${pat(22, true)} end`)).toBe('token **** end');
    expect(mask(`token ${pat(22)} end`)).toBe('token **** end');
  });

  it('T10.10 masks an AWS access key id, also next to punctuation', () => {
    expect(mask(`id ${akia()} end`)).toBe('id **** end');
    expect(mask(`key=${akia()},`)).toBe('key=****,');
  });

  it('T10.11 masks each Slack token whole, from 10 characters after the prefix', () => {
    for (const letter of ['b', 'p', 'a', 'r']) {
      expect(mask(`slack ${slackFull(letter)} end`)).toBe('slack **** end');
      expect(mask(`slack ${slack(letter, 10)} end`)).toBe('slack **** end');
    }
  });

  it('T10.12 masks a Skill Scope Runtime token whole', () => {
    expect(mask(`runtime ${ssr()} end`)).toBe('runtime **** end');
  });

  it('T10.13 masks plain email addresses', () => {
    expect(mask(`Mail ${EMAIL} now`)).toBe('Mail **** now');
    expect(mask('first.last+tag@mail.example.co.uk')).toBe('****');
    expect(mask('a@b.co')).toBe('****');
    expect(mask('git@github.com:owner/repo')).toBe('****:owner/repo');
  });

  it('T10.14 masks emails whose domain starts with a digit', () => {
    for (const email of ['me@163.com', 'me@126.com', 'me@1password.com', 'me@3m.com']) {
      expect(mask(`write to ${email}.`)).toBe('write to ****.');
    }
  });

  it('T10.15 masks several matches of different formats in one text, in place', () => {
    expect(mask(`Mail ${EMAIL}, use \`${sk(40)}\` or ${gh('p')}.`)).toBe(
      'Mail ****, use `****` or ****.',
    );
  });
});

describe('mask: near misses that stay unmasked', () => {
  /** Expects every text to come back unchanged. */
  function expectKept(texts: string[]): void {
    for (const text of texts) expect(mask(text)).toBe(text);
  }

  it('T10.16 keeps sk-learn, task-runner, a short sk- key and sk- inside a word', () => {
    expectKept(['use sk-learn', 'task-runner', sk(31), token(['ta', 's', 'k-'], 'a', 40)]);
  });

  it('T10.17 keeps tokens one character short', () => {
    expectKept([gh('p', 35), pat(21), ssr(42), slack('b', 9)]);
  });

  it('T10.18 keeps full-length tokens that start inside a longer token', () => {
    for (const before of ['x', '1', '_', '-']) {
      expectKept([before + gh('p'), before + pat(22), before + ssr(43), before + slack('b', 10)]);
    }
  });

  it('T10.19 keeps AKIA with 15 or 17 characters or inside a longer word', () => {
    expectKept([akia(15), akia(17), 'X' + akia(16)]);
  });

  it('T10.20 keeps xoxo and other xox prefixes', () => {
    expectKept(['xoxo', 'xoxo-hugs', token(['xo', 'xz-'], '1', 20)]);
  });

  it('T10.21 keeps a two-part eyJ text, short JWT parts and a JWT inside a word', () => {
    expectKept([
      `${jwtPart()}.${jwtPart()}`,
      `${jwtPart(7)}.${jwtPart(8)}.${'s'.repeat(20)}`,
      `${jwtPart(8)}.${jwtPart(7)}.${'s'.repeat(20)}`,
      `x${JWT}`,
    ]);
  });

  it('T10.22 keeps public key and certificate blocks', () => {
    expectKept([pem('', undefined, 'PUBLIC KEY'), pem('', undefined, 'CERTIFICATE')]);
  });

  it('T10.23 keeps UUIDs, SHAs, the prompt version and semver', () => {
    expectKept([
      '123e4567-e89b-12d3-a456-426614174000',
      'c0ffee'.repeat(7).slice(0, 40),
      'c0ffee'.repeat(11).slice(0, 64),
      '0df712c74115',
      '1.2.3-rc.1',
    ]);
  });

  it('T10.24 keeps package specs and imports', () => {
    expectKept([
      'typescript@6.0.3',
      'pnpm@9.15.9',
      'import @skill-scope/web',
      'see @scope/pkg',
      'load @AGENTS.md',
      'read @docs/prd.md',
    ]);
  });

  it('T10.24b masks an address that starts right after another one', () => {
    expect(mask('a@example.com_b@example.com')).toBe('********');
  });

  it('T10.25 keeps retina file names', () => {
    expectKept(['icon@2x.png', 'logo@3x.webp', '12377@2x-1aa42bc.png']);
  });

  it('T10.25b keeps retina file names with a scale of more than one digit', () => {
    expectKept(['icon@10x.png', 'logo@12x-dark.webp']);
  });

  it('T10.26 keeps email-like text that is not an address', () => {
    expectKept(['a@b.c', 'user@localhost']);
  });

  it('T10.27 keeps paths and URLs without a secret', () => {
    expectKept([
      '~/.skill-scope/config.json',
      '/home/me/work/CLAUDE.md',
      'https://example.com/docs',
    ]);
  });
});

describe('mask: general properties', () => {
  it('T10.28 returns a text with no match unchanged, including the empty string', () => {
    for (const text of ['', 'Ran the linter at [3] before committing.', 'a\n\tb']) {
      expect(mask(text)).toBe(text);
    }
  });

  it('T10.29 leaves **** unchanged and masks a masked text to itself', () => {
    expect(mask('****')).toBe('****');
    expect(mask('key: ****')).toBe('key: ****');
    for (const text of MASKED_EXAMPLES) {
      const once = mask(text);
      expect(mask(once)).toBe(once);
    }
  });

  it('T10.30 gives the same output for the same input, also with other calls in between', () => {
    for (const text of MASKED_EXAMPLES) {
      const first = mask(text);
      mask(`other ${EMAIL} ${gh('p')} ${JWT}`);
      expect(mask(text)).toBe(first);
      expect(mask(text)).toBe(first);
    }
  });

  it('T10.31 never makes a text longer, empty or whitespace only', () => {
    for (const text of MASKED_EXAMPLES) {
      const masked = mask(text);
      expect(masked).not.toBe(text);
      expect(masked.length).toBeLessThanOrEqual(text.length);
      expect(masked.trim()).not.toBe('');
    }
    expect(mask(sk(40))).toBe('****');
  });
});

// --- maskResult -----------------------------------------------------------------------------

/** A text holding a planted email and key, and what it masks to. */
const planted = (label: string): string => `${label} ${EMAIL} and ${sk(40)}.`;
const masked = (label: string): string => `${label} **** and ****.`;

function skillResult(): SkillResult {
  return {
    target: { kind: 'skill', name: 'alpha-tool' },
    reason: planted('Reason'),
    invocation: 'used_as_needed',
    execution: 'not_followed',
    evidence: [[3], [4, 1]],
    quote: planted('Quote'),
    cause: planted('Cause'),
    suggestion: { change: planted('Change'), reason: planted('Why') },
  };
}

function subagentResult(): SubagentResult {
  return {
    target: { kind: 'subagent', name: 'explorer' },
    reason: planted('Reason'),
    invocation: 'used_as_needed',
    execution: 'done_poorly',
    evidence: [[5]],
    quote: planted('Quote'),
    cause: planted('Cause'),
    suggestion: { change: planted('Change'), reason: planted('Why') },
  };
}

function ruleFileResult(): RuleFileResult {
  return {
    target: {
      kind: 'rule_file',
      path: '/repo/CLAUDE.md',
      contentHash: 'c0ffee'.repeat(11).slice(0, 64),
    },
    reason: planted('Overall'),
    instructions: [
      {
        quote: planted('First'),
        reason: planted('Reason one'),
        adherence: 'violated',
        evidence: [[2]],
        cause: planted('Cause one'),
        suggestion: { change: planted('Change one'), reason: planted('Why one') },
      },
      {
        quote: planted('Second'),
        reason: planted('Reason two'),
        adherence: 'violated',
        evidence: [[7]],
        cause: planted('Cause two'),
        suggestion: { change: planted('Change two'), reason: planted('Why two') },
      },
    ],
  };
}

describe('maskResult', () => {
  it('T10.32 masks the five text fields of a Skill result', () => {
    expect(maskResult(skillResult())).toStrictEqual({
      ...skillResult(),
      reason: masked('Reason'),
      quote: masked('Quote'),
      cause: masked('Cause'),
      suggestion: { change: masked('Change'), reason: masked('Why') },
    });
  });

  it('T10.33 masks the five text fields of a Subagent result', () => {
    expect(maskResult(subagentResult())).toStrictEqual({
      ...subagentResult(),
      reason: masked('Reason'),
      quote: masked('Quote'),
      cause: masked('Cause'),
      suggestion: { change: masked('Change'), reason: masked('Why') },
    });
  });

  it('T10.34 masks the reason of a Rule File result and the text fields of each instruction', () => {
    const input = ruleFileResult();
    expect(maskResult(input)).toStrictEqual({
      ...ruleFileResult(),
      reason: masked('Overall'),
      instructions: [
        {
          quote: masked('First'),
          reason: masked('Reason one'),
          adherence: 'violated',
          evidence: [[2]],
          cause: masked('Cause one'),
          suggestion: { change: masked('Change one'), reason: masked('Why one') },
        },
        {
          quote: masked('Second'),
          reason: masked('Reason two'),
          adherence: 'violated',
          evidence: [[7]],
          cause: masked('Cause two'),
          suggestion: { change: masked('Change two'), reason: masked('Why two') },
        },
      ],
    });

    const coAuthor: RuleFileResult = {
      target: {
        kind: 'rule_file',
        path: '/repo/AGENTS.md',
        contentHash: 'c0ffee'.repeat(11).slice(0, 64),
      },
      reason: 'Kept.',
      instructions: [
        {
          quote: 'End commits with Co-Authored-By: Claude <noreply@anthropic.com>',
          reason: 'Kept at [4].',
          adherence: 'followed',
          evidence: [[4]],
        },
      ],
    };
    const out = maskResult(coAuthor) as RuleFileResult;
    expect(out.instructions[0]?.quote).toBe('End commits with Co-Authored-By: Claude <****>');
  });

  it('T10.35 leaves targets, labels, evidence, cannotJudgeCause and failure as given', () => {
    const plantedName = `${EMAIL}-${sk(40)}`;
    const failedSkill: SkillResult = {
      target: { kind: 'skill', name: plantedName },
      reason: GRADER_FAILED_REASON,
      invocation: 'cannot_judge',
      execution: 'cannot_judge',
      evidence: [],
      cannotJudgeCause: 'grader_failed',
      failure: `quote: ${sk(40)} ${EMAIL}`,
    };
    expect(maskResult(failedSkill)).toStrictEqual(failedSkill);

    const skill = { ...skillResult(), target: { kind: 'skill' as const, name: plantedName } };
    const outSkill = maskResult(skill) as SkillResult;
    expect(outSkill.target).toStrictEqual({ kind: 'skill', name: plantedName });
    expect(outSkill.invocation).toBe('used_as_needed');
    expect(outSkill.execution).toBe('not_followed');
    expect(outSkill.evidence).toStrictEqual([[3], [4, 1]]);

    const subagent = {
      ...subagentResult(),
      target: { kind: 'subagent' as const, name: plantedName },
    };
    expect((maskResult(subagent) as SubagentResult).target).toStrictEqual({
      kind: 'subagent',
      name: plantedName,
    });

    const plantedTarget = {
      kind: 'rule_file' as const,
      path: `/home/${EMAIL}/${sk(40)}/CLAUDE.md`,
      contentHash: sk(40),
    };
    const rule: RuleFileResult = {
      ...ruleFileResult(),
      target: plantedTarget,
      instructions: [
        {
          quote: 'Ask when unsure.',
          reason: 'Nothing to judge.',
          adherence: 'cannot_judge',
          evidence: [],
          cannotJudgeCause: 'insufficient_evidence',
        },
      ],
    };
    const outRule = maskResult(rule) as RuleFileResult;
    expect(outRule.target).toStrictEqual(plantedTarget);
    expect(outRule.instructions).toStrictEqual(rule.instructions);

    const failedRule: RuleFileResult = {
      target: plantedTarget,
      reason: GRADER_FAILED_REASON,
      instructions: [],
      cannotJudgeCause: 'grader_failed',
      failure: `instructions[0].quote: ${EMAIL}`,
    };
    expect(maskResult(failedRule)).toStrictEqual(failedRule);
  });

  it('T10.36 adds no key for an absent optional field', () => {
    const skill: SkillResult = {
      target: { kind: 'skill', name: 'alpha-tool' },
      reason: planted('Reason'),
      invocation: 'used_as_needed',
      execution: 'followed',
      evidence: [[1]],
    };
    const outSkill = maskResult(skill);
    expect(outSkill).toStrictEqual({ ...skill, reason: masked('Reason') });
    expect(Object.keys(outSkill)).toEqual(Object.keys(skill));

    const subagent: SubagentResult = {
      target: { kind: 'subagent', name: 'explorer' },
      reason: planted('Reason'),
      invocation: 'used_as_needed',
      execution: 'done_well',
      evidence: [[1]],
    };
    const outSubagent = maskResult(subagent);
    expect(outSubagent).toStrictEqual({ ...subagent, reason: masked('Reason') });
    expect(Object.keys(outSubagent)).toEqual(Object.keys(subagent));

    const instruction = {
      quote: planted('Quote'),
      reason: planted('Reason'),
      adherence: 'followed' as const,
      evidence: [[1]],
    };
    const rule: RuleFileResult = {
      target: {
        kind: 'rule_file',
        path: '/repo/CLAUDE.md',
        contentHash: 'c0ffee'.repeat(11).slice(0, 64),
      },
      reason: 'Kept.',
      instructions: [instruction],
    };
    const outRule = maskResult(rule) as RuleFileResult;
    expect(outRule.instructions).toStrictEqual([
      { ...instruction, quote: masked('Quote'), reason: masked('Reason') },
    ]);
    expect(Object.keys(outRule.instructions[0] ?? {})).toEqual(Object.keys(instruction));
  });

  it('T10.37 keeps the key order of the result, each instruction and each suggestion', () => {
    for (const input of [skillResult(), subagentResult()]) {
      const out = maskResult(input) as SkillResult;
      expect(Object.keys(out)).toEqual(Object.keys(input));
      expect(Object.keys(out.suggestion ?? {})).toEqual(Object.keys(input.suggestion ?? {}));
    }
    const input = ruleFileResult();
    const out = maskResult(input) as RuleFileResult;
    expect(Object.keys(out)).toEqual(Object.keys(input));
    expect(Object.keys(out.target)).toEqual(Object.keys(input.target));
    input.instructions.forEach((instruction, i) => {
      const outInstruction = out.instructions[i];
      expect(Object.keys(outInstruction ?? {})).toEqual(Object.keys(instruction));
      expect(Object.keys(outInstruction?.suggestion ?? {})).toEqual(
        Object.keys(instruction.suggestion ?? {}),
      );
    });
  });

  it('T10.38 does not mutate the input', () => {
    for (const input of [skillResult(), subagentResult(), ruleFileResult()]) {
      const before = structuredClone(input);
      maskResult(input);
      expect(input).toStrictEqual(before);
    }
  });

  it('T10.39 returns a result with no match and grader_failed results equal to the input', () => {
    const clean: SkillResult = {
      target: { kind: 'skill', name: 'alpha-tool' },
      reason: 'Loaded at [3], then not followed.',
      invocation: 'used_as_needed',
      execution: 'not_followed',
      evidence: [[3]],
      quote: 'Run the tests first.',
      cause: 'The step was easy to skip.',
      suggestion: { change: 'Move the step to the top.', reason: 'It is read first.' },
    };
    const failedSkill: SkillResult = {
      target: { kind: 'skill', name: 'alpha-tool' },
      reason: GRADER_FAILED_REASON,
      invocation: 'cannot_judge',
      execution: 'cannot_judge',
      evidence: [],
      cannotJudgeCause: 'grader_failed',
      failure: 'model call failed',
    };
    const failedRule: RuleFileResult = {
      target: {
        kind: 'rule_file',
        path: '/repo/CLAUDE.md',
        contentHash: 'c0ffee'.repeat(11).slice(0, 64),
      },
      reason: GRADER_FAILED_REASON,
      instructions: [],
      cannotJudgeCause: 'grader_failed',
      failure: 'instructions: empty',
    };
    for (const input of [clean, failedSkill, failedRule]) {
      expect(maskResult(input)).toStrictEqual(structuredClone(input));
    }
  });
});
