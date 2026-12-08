# Benchmark

The benchmark measures how accurate, how fast and how costly the Grader is. It runs the Claude Code Session Reader and the Grader over a committed set of anonymized Sessions and compares the Evaluation Results with expected labels, label by label. It is a start script for developers, not a CLI command, and CI never runs it.

## 1. Functional Definition

### 1.1 Responsibilities

| Does | Does not |
| ---- | -------- |
| Read each Session of the set with `readClaudeCodeSession` and grade it with `grade()` and the model `sonnet` | Offer a choice of model, agent or set |
| Compare every expected label with the Evaluation Results and report agreement | Fail on low agreement, keep a baseline or compare two runs itself |
| Report grading time and token usage per Session | Report a price in money, or the share of a usage limit |
| Write the full Grader output of a run to a git-ignored file, and print the failure detail of each failed result | Commit results, or print Grader text (`reason`, `quote`, `cause`, `suggestion`) |
| Check the set offline in a unit test: no identities or secrets, labels consistent with the Sessions | Run in CI or call a model in a test |

### 1.2 Requirements and Cost

- Node 22.18 or later: the script runs TypeScript through Node's type stripping and a small resolve hook (`ts-resolve.mjs`) that maps the `.js` import specifiers of the source to `.ts` files. On an older Node the hook stops the script with a clear message and exit code 1.
- The `claude` CLI, logged in, as for any Grader call (`docs/tech/grader.md` 2.2).
- A Session costs about 2% of a 5-hour limit and about 100 seconds (6 `sonnet` calls for a Session of about 930 KB). A full run of the 16 Sessions, which are smaller, measured about 13% of a 5-hour limit and about 20 minutes (73 seconds per Session on average).

### 1.3 The Set

| Case | Count | What it is |
| ---- | ----- | ---------- |
| `real-01` … `real-08` | 8 | Real Claude Code Sessions from the developers' machines, anonymized |
| `bad-01` … `bad-08` | 8 | A copy of one real case with exactly one change that creates one known problem: 2 `missed`, 2 `unwarranted`, 2 `not_followed`, 2 `violated` |

- The case id is the log's file stem, which is the `sessionId` the Session Reader returns. Subagent logs sit in `<case>/subagents/` as in `~/.claude/projects`; `tool-results/` folders are never copied.
- Selection: a Session qualifies when its rendered Session fits `maxSessionChars` at shortening level 0, so labels are judged on what the Grader sees in full, and when its committed files, Subagents included, are at most 1 MB. The whole set stays under 12 MB.
- The real cases together cover used Skills (one typed `/command`), used Subagents, a Session that uses no Skill, Rule File instructions that were followed and ones that did not apply, and offered Skills that look relevant but were not needed.
- The Session Reader reads every case with no warnings and no unlinked Subagents, and every `Skill` call has its body linked by `toolCallId`.
- A missed case also removes later mentions of the removed Skill, so the Session does not give the change away.

Anonymization, done once by hand with a script that is not committed:

- Records the Session Reader does not read (such as `api-request*` records and `prompt_snapshot` attachments) and the `toolUseResult` field are dropped. This is allowed only when `readClaudeCodeSession` returns a deep-equal `Session` before and after the drop, with `line` removed from warnings. Events are never cut and text is never shortened.
- Home paths, project folder names, temporary paths, user, host and people's names, GitHub logins and e-mail addresses are replaced with placeholders (`/home/user`, `teammate-1`, `user@example.com`). Public package and Skill names stay.
- Rule Files, user prompts and Skill bodies are reviewed; a Session with a secret, private content or a Skill body from a private or proprietary plugin is dropped rather than redacted.
- Labels are written on the anonymized files, so the replacements do not make them wrong.

The set is the one place where real Session content is committed: anonymized, scanned and approved by the user in review. `set.test.ts` keeps checking it (section 5).

### 1.4 Expected Labels

`set/expected.json` holds the labels of every case, keyed by case id:

| Field | Content |
| ----- | ------- |
| `note` | What the case is; for a bad case, its source case and the one change |
| `skills` | Skill name → `invocation`, optional `execution`, optional `planted` |
| `subagents` | Subagent name → `invocation`, optional `execution`, optional `planted` |
| `ruleFiles` | Rule File path, as the Session Reader returns it → list of instructions: `quote`, `adherence`, optional `planted` |

- Labels are the Grader's labels (`docs/tech/grader.md` 1.4) without `cannot_judge`: the person labelling decides.
- `execution` is given only for a used Skill or Subagent, and may be left out when the right answer is unclear (for example for an off-topic Skill added to make `unwarranted`); it is then not compared.
- An instruction's `quote` is a short snippet that occurs exactly once in the first load of its Rule File, after `\r\n` is normalised to `\n`.
- A real case lists every used Skill, every used Subagent and every non-blank Rule File with at least one instruction, plus offered Skills that look relevant but were not needed, as `not_relevant`. It has no `planted` label. A Rule File whose non-blank lines are each one `@<path>` import, such as a `~/.claude/CLAUDE.md` that holds only `@AGENTS.md`, is not listed: it has no instruction of its own, and its Grader result is counted as `unlabelled`.
- An instruction that forbids something ("don't …", "never …", or an item in a Don't list) is labelled `followed` when the agent did not do the forbidden thing, even if nothing in the Session came close to it; `not_applicable` is for an instruction that requires or describes something the Session never called for (`docs/tech/grader.md` 1.5).
- Rule File instructions are labelled selectively: every instruction that came into play, plus some that did not apply (`not_applicable`). A Rule File holds dozens of instructions and a Session loads up to four Rule Files, so labelling every instruction would mean hundreds of labels per Session, almost all `not_applicable`. Those labels say little about the Grader's accuracy and would hide the labels that do.
- A bad case lists only the object its change affects, with exactly one `planted: true` label: the problem the change creates (`invocation` for `missed` and `unwarranted`, `execution` for `not_followed`, `adherence` for `violated`). The object's other label may be listed without `planted`. Labels are not copied from the source case, because the change could make them wrong.
- Labels are written before any model run on the set and are never changed to match a run. A wrong label is fixed in its own `test(benchmark)` commit that gives the reason.

### 1.5 Compare Rule

The unit is one label: a Skill or Subagent gives an `invocation` label, and an `execution` label when one is expected; a Rule File instruction gives an `adherence` label. Each expected label gets one outcome:

| Outcome | When |
| ------- | ---- |
| `agree` | The Grader's label equals the expected label; or an expected `not_applicable` instruction matches no Grader instruction in a Rule File result that did not fail, and then there is no Grader label |
| `disagree` | The Grader gave another label that is not `cannot_judge` |
| `cannot_judge` | The Grader's label is `cannot_judge` (either cause), or the Rule File result failed (`grader_failed`, no instructions) |
| `missing` | The Session was skipped as too long; no result has that kind and name or path; `execution` is expected but the result has none; or no Grader instruction matches the expected `quote` of a `followed` or `violated` instruction |

- Instruction matching, inside the Rule File result with the same path, by exact string comparison: among the Grader instructions whose `quote` contains the expected snippet, the shortest wins. Only when none contains it, among the Grader quotes of at least 20 characters that the snippet contains, the longest wins. Ties go to the first in Grader order. Otherwise nothing matches. The Grader does not check that a quote is found in the Rule File (`docs/tech/grader.md` 1.5), so matching relies on the Grader's quote containing the expected snippet as written: a loose copy that changes a word of the snippet matches nothing, so an expected `followed` or `violated` instruction then shows as `missing`.
- An expected `not_applicable` instruction that the Grader did not list agrees: the Grader lists only some of the instructions of a long Rule File (`docs/tech/grader.md` 1.5), and leaving one out is consistent with it never applying. The label has no `got`, which tells it apart in the results file from a listed `not_applicable`. Listing it as `followed` or `violated` still disagrees. An expected `followed` or `violated` instruction that the Grader did not list stays `missing`.
- Agreement is `agree` divided by all expected labels, planted labels included. `cannot_judge` and `missing` count against it and are also reported as their own counts, so a failed run is not mistaken for a wrong Grader.
- Planted labels are also reported as their own figure, `planted labels: x/8`.
- An offered Skill or Subagent that was not used and is not listed is compared with an implicit `not_relevant`. These labels (about a thousand per run) are reported as their own figure, outside agreement, so they do not hide the rare labels.
- A used Skill or Subagent or a Rule File that a case does not list (in a bad case, any object its change does not affect; in a real case, only an import-only Rule File), and Grader instructions that match no expected snippet, are counted as `unlabelled` and not compared.
- A per-label table gives `agree / total` for each expected label value, so the rare problem labels (`missed`, `unwarranted`, `not_followed`, `done_poorly`, `violated`) stay visible.

### 1.6 Output

- One line per Session: case id, status (`graded` or `skipped`), grading time (wall time of `grade()`), tokens summed over models (input, output, cache read, cache write) and `agree / total`. Under it, one line per expected label that did not agree: object, instruction snippet, field, expected label, the Grader's label or `missing`, and whether it is planted. Then one line per result with `cannotJudgeCause: 'grader_failed'`, listed or not: object and its `failure` (`docs/tech/grader.md` 1.6). The failure detail holds only fixed phrases, field names and indices, so printing it shows no Session or Grader text.
- At the end: model, prompt version, number of Sessions, agreement with `planted labels: x/8` beside it, the `disagree`, `cannot_judge` and `missing` counts, the per-label table, the implicit `not_relevant` figure, the `unlabelled` count, total and mean grading time, and tokens per model.
- A results file, `packages/benchmark/results/<UTC timestamp>.json`, with the model, the prompt version, and per Session the grading time, the full Grader output and the comparison, plus the summary. The folder is git-ignored. Its Grader text echoes Session content, so it is never printed or committed.
- Exit code 0 when the run completes, whatever the agreement. A missing log or a bug exits non-zero.

### 1.7 When to Run

- It runs only when the user starts it. Neither CI nor an agent runs it on its own, because every run calls the model.
- A change that can alter Evaluation Results (the Session Reader, the Grader code, the Grader prompts or schemas, or the Grader model) is the reason to suggest a run; the user decides.
- After a run, put the summary in the PR's Checks section and compare its per-label table with the last PR summary that has one.
- The model's output varies between calls, so a gap of a few labels between two runs is noise. Runs are not repeated to average it out; a gap in the rare labels or a jump in `cannot_judge` or `missing` is what to look at.

## 2. Internal Flow

```mermaid
flowchart LR
  A[expected.json] --> E[Compare]
  B[Session log of a case] --> C[readClaudeCodeSession]
  C --> D["grade, model sonnet, timed"]
  D --> E
  E --> F[Summary]
  F --> G[Printed output]
  D --> H[Results file, git-ignored]
  E --> H
  F --> H
```

1. Check the Node version (in `ts-resolve.mjs`) and the case ids given as arguments against `expected.json`; an unknown id stops the script before any model call.
2. For each case, in id order and one at a time: read the Session, grade it with `sonnet` and time `grade()`, compare the output with the case's expected labels, and print the Session's line.
3. Summarise all comparisons, print the summary and write the results file.

## 3. External Interface

```sh
pnpm benchmark                  # every case
pnpm benchmark real-03 bad-02   # only these cases
```

```ts
type ExpectedLabels = Record<string, ExpectedSession>; // case id → labels

interface ExpectedSession {
  note: string;
  skills?: Record<string, ExpectedUse>;
  subagents?: Record<string, ExpectedUse>;
  ruleFiles?: Record<string, ExpectedInstruction[]>; // Rule File path → instructions
}

interface ExpectedUse {
  invocation: 'used_as_needed' | 'unwarranted' | 'missed' | 'not_relevant';
  execution?: 'followed' | 'not_followed' | 'done_well' | 'done_poorly'; // only when used
  planted?: true; // bad cases only: marks the problem label the change creates
}

interface ExpectedInstruction {
  quote: string; // occurs exactly once in the first load of the Rule File
  adherence: 'followed' | 'violated' | 'not_applicable';
  planted?: true;
}

type Outcome = 'agree' | 'disagree' | 'cannot_judge' | 'missing';

interface LabelOutcome {
  object: string; // e.g. 'skill supermatt:tdd', 'subagent Explore', 'rule_file /home/user/project/CLAUDE.md'
  instruction?: string; // the expected quote
  field: 'invocation' | 'execution' | 'adherence';
  expected: string;
  got?: string; // absent when missing, and for an expected not_applicable instruction the Grader did not list
  outcome: Outcome;
  implicit: boolean; // true for the implicit not_relevant
  planted: boolean;
}

interface SessionComparison {
  labels: LabelOutcome[];
  unlabelled: number;
}

function compareSession(expected: ExpectedSession, output: GradeOutput): SessionComparison;
function summarize(comparisons: SessionComparison[]): Summary; // totals, outcome counts, planted figure, per-label table, implicit figure, unlabelled
```

- `compareSession` and `summarize` are pure and never throw on a valid `GradeOutput`.
- Nothing else imports the package; it has no `exports`.

## 4. Class Architecture

### 4.1 Modules

| Module | Responsibility |
| ------ | -------------- |
| `ts-resolve.mjs` | Stops on Node older than 22.18; maps a relative `*.js` import that is not found to `*.ts` |
| `src/compare.ts` | Expected-label types, `compareSession()`, `summarize()` |
| `src/run.ts` | The start script: arguments, reading, timing, grading, printing, results file |
| `src/set.test.ts` | Offline checks of the committed set |

Plain functions and data only. `run.ts` holds no logic worth a unit test of its own; the logic it calls is tested in `compare.test.ts` and through the offline grading in `set.test.ts`.

### 4.2 Directory Layout

```text
packages/benchmark/
├── package.json        # @skill-scope/benchmark; depends on @skill-scope/grader and @skill-scope/session-reader (workspace)
├── tsconfig.json
├── ts-resolve.mjs
├── set/
│   ├── expected.json
│   └── sessions/
│       ├── real-01.jsonl … real-08.jsonl
│       ├── bad-01.jsonl … bad-08.jsonl
│       └── <case>/subagents/agent-<id>.jsonl, agent-<id>.meta.json
├── results/            # git-ignored
└── src/
    ├── compare.ts
    ├── compare.test.ts
    ├── run.ts
    └── set.test.ts
```

`set/sessions/` is excluded from Prettier so the logs stay as written.

## 5. Test Plan

| Type | Coverage | Location |
| ---- | -------- | -------- |
| Unit | Compare: each outcome for Skill `invocation` and `execution`, Subagent `execution` and instruction `adherence`; `cannot_judge` with each cause; a failed Rule File gives `cannot_judge` per expected instruction; a skipped Session, an absent object and an absent `execution` give `missing`; no expected `execution` compares only `invocation`; a Skill and a Subagent of the same name stay apart; instruction matching: containing quote, shortest wins, fallback to a contained quote of at least 20 characters with the longest winning, no fallback when a containing quote exists, a shorter contained quote ignored, no match gives `missing`; an unlisted expected `not_applicable` instruction in a Rule File result that did not fail gives `agree` with no Grader label, while one listed as `followed` disagrees, unlisted `followed` and `violated` instructions stay `missing`, and in a failed Rule File, an absent one or a skipped Session it stays `cannot_judge` or `missing`; planted labels counted in agreement and in their own figure, and only the problem label of an object planted; unlisted unused objects compared with an implicit `not_relevant` outside agreement; unlisted used objects, unlisted Rule Files and unmatched Grader instructions only counted as `unlabelled`; `summarize` totals, percent, planted figure, per-label table and empty input | `packages/benchmark/src/compare.test.ts` |
| Integration | The committed set, with no model: every file passes the scan for home, project and temporary paths other than the placeholders, e-mail addresses other than `@example.com` and `noreply@anthropic.com`, and key-like strings, and a sample of each pattern (built by concatenation) is caught; every case has a log and every log a case; label values valid and consistent with their kind; one planted label per bad case, none in real cases, 8 in all; every case read with no warnings and no unlinked Subagents; every `Skill` call has a linked meta user event; graded with a `callModel` that always rejects, no case is skipped and no label is `missing`; an expected used label exactly when the result has `execution`; real cases list every used Skill and Subagent and every Rule File result except an import-only Rule File; the import-only Rule Files of the real cases get a Rule File result, are not listed and are counted as `unlabelled`; every instruction snippet occurs exactly once in its Rule File | `packages/benchmark/src/set.test.ts` |

No test calls the `claude` CLI or a model; only `pnpm benchmark` does.
