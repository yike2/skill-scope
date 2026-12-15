# Report

The report package takes the Grader outputs of one or more Sessions, merges their Evaluation Results per Skill, Subagent and Rule File, and returns them as a JSON-serialisable object for programs and as Markdown text for people. It runs on the user's machine and has no file I/O.

## 1. Functional Definition

### 1.1 Responsibilities

| Does | Does not |
| ---- | -------- |
| Take a list of Grader outputs (`GradedSession` or `SkippedSession`) | Read, write or store anything; run a command (the CLI, the store and the web UI do that) |
| Merge Skills and Subagents across Sessions by kind and name, and Rule Files by path | Compare versions of a Skill, Subagent or Rule File |
| List each problem with its quote, what the agent did, the likely cause and the suggested change, traced to the Session and events | Draw conclusions, rank objects as better or worse, or hide results below a number of Sessions |
| Count the results without a problem; in the Markdown, leave out `cannot_judge` unless the dev option is set | Show the full content of a Skill, Subagent or Rule File, token usage or `contentHash` |
| State the evaluation conditions found in the Grader outputs | Validate its input (it is the Grader's own output) |
| State the estimated cost of each graded Session and the total | Enforce a spending cap (`docs/tech/core.md` 1.4) |

The JSON is the shape the CLI, the benchmark and the web UI reuse; the Markdown is built from it, so both always say the same.

### 1.2 Problems and Counts

- A problem is a Skill or Subagent result with `invocation` `missed` or `unwarranted` or `execution` `not_followed` or `done_poorly`, or a Rule File instruction with `adherence` `violated` (as in `docs/tech/grader.md` 1.4). Only labels decide it: a stray `cause`, `quote` or `suggestion` on a result without a problem label does not make a problem.
- Results without a problem (`used_as_needed`, `not_relevant`, `followed`, `done_well`, `not_applicable`, `cannot_judge`) are only counted.
- Every result is counted, problems included: per Skill and Subagent, the `invocation` and `execution` labels; per Rule File, the `adherence` of every instruction of every result. Only labels with a count above 0 are listed, in the label order of `docs/tech/grader.md` 1.4.
- `graderFailed` counts results with `cannotJudgeCause: 'grader_failed'`. A failed Rule File result has no instructions, so it shows only in `sessions`, `graderFailed` and `failures`.
- `failures` lists the Session ID and the `failure` (`docs/tech/grader.md` 1.6) of each `grader_failed` result that has one, first seen first; Grader output from before `failure` existed adds nothing to it. It is left out when it would be empty.
- A `quote` is the Grader model's copy of the original wording of a Skill, Subagent or Rule File (`docs/tech/grader.md` 1.4): close to the original, but not checked to match it exactly. A quote shows where in the file a problem lies; whoever edits the file finds that text by its meaning.
- The full content of the evaluated files is not recorded, and a quote cannot tell versions of a file apart: a quote that is not in the current file may come from an older version or may only be a loose copy.

### 1.3 Merging

| Object | Merged by |
| ------ | --------- |
| Skill | Name, among Skills |
| Subagent | Name, among Subagents (a Skill and a Subagent of the same name stay apart) |
| Rule File | Path; results with different `contentHash` merge |

- Within one object, problems with the same `quote` (exact string equality) merge into one problem; all problems without a `quote` (an object whose text the Session does not show, a result where the model left it out, or Grader output from before `quote` existed) form one problem without a quote. Because a quote is a copy that can vary between Sessions, two quotes of the same text that differ in any character stay two problems.
- Each occurrence of a problem keeps its Session ID, labels, `reason` (what the agent did), `evidence` (event positions), `cause` and `suggestion`. Nothing is deduplicated or picked. A Skill result with two problem labels is one occurrence.
- `MEMORY.md` (Claude Code `AutoMem`) is a Rule File like any other; no path is filtered.
- Each output counts as given: a Session ID that appears twice is counted twice.

### 1.4 Evaluation Conditions

Only fields already in the Grader outputs:

| Condition | From |
| --------- | ---- |
| Grader models | Distinct `grader.model` of the graded Sessions |
| Prompt versions | Distinct `grader.promptVersion` of the graded Sessions |
| Graded Sessions | Their `sessionId`s; the Markdown also shows the number |
| Estimated costs | `estimatedCostUsd` of each graded Session, in the order of the Graded Sessions, 0 when absent (`docs/tech/grader.md` 3); the Markdown also shows the total |
| Skipped Sessions | `sessionId`, `reason`, `chars` and `limit` of each `SkippedSession` |

Several models or prompt versions are listed without comment. A single Session is shown the same way as many. Skipped Sessions contribute no objects.

### 1.5 Ordering

| Where | Order |
| ----- | ----- |
| Grader models, prompt versions | First seen, in input order |
| Graded and skipped Sessions | Input order, repeats kept |
| Skills, Subagents, Rule Files | Objects with at least one problem first, then the rest; each group sorted by name or path in code-unit order (not locale order), so the output does not depend on input order or locale |
| Problems of an object | First seen: input order of outputs, then result or instruction order within an output |
| Occurrences of a problem | Same first-seen order |

### 1.6 Markdown

````md
# Evaluation Results

## Conditions

- Grader model: `sonnet`
- Prompt version: `4b1e07c9a2d3`
- Graded Sessions (2): `3c8579df-2560-4ab0-9806-00453aca04a3` (`$0.30`), `7f3d2c10-5a1e-4b7c-9d0e-2a6c1b9e4f00` (`$0.12`)
- Estimated cost: `$0.42`, the API price of the tokens; with a Claude subscription it is not money charged.
- Skipped Sessions (1): `9d2e41aa-0c3b-4f6e-8a51-6e2f7d1c0b99` (session_too_long: 612480 characters, limit 400000)

## Skills

### `grilling`

2 Sessions. invocation: missed 1, not_relevant 1.

#### Problem 1

Quote:

```text
Use when the user wants to stress-test a plan
```

What the agent did:

- Session `7f3d2c10-5a1e-4b7c-9d0e-2a6c1b9e4f00` at [3], [4] (missed): The user asked at \[3\] to poke holes in the plan; the agent answered at \[4\] without loading the Skill.

Likely cause:

- Session `7f3d2c10-5a1e-4b7c-9d0e-2a6c1b9e4f00`: The description names "grill me" and "stress-test" but not "poke holes".

Suggested change:

- Session `7f3d2c10-5a1e-4b7c-9d0e-2a6c1b9e4f00`: Add "poke holes in" to the description. Why: the user's wording at \[3\] did not match it.

### Without problems

- `archify`: 2 Sessions. invocation: not_relevant 2.

## Subagents

### Without problems

- `Explore`: 2 Sessions. invocation: used_as_needed 1, not_relevant 1. execution: done_well 1.

## Rule Files

### Without problems

- `/home/user/example/CLAUDE.md`: 2 Sessions. adherence: followed 14, not_applicable 9.

## Labels

- used_as_needed (invocation): Used, and the task called for it.
- missed (invocation): Not used, but the task called for it.
- not_relevant (invocation): Not used, and the task did not call for it.
- done_well (execution): The delegated subtask was done well.
- followed (adherence): The agent followed the instruction.
- not_applicable (adherence): The instruction never applied.
````

The example is the default Markdown of a Report whose `CLAUDE.md` also has `cannot_judge: 1`.

- Sections always come in the order Conditions, Skills, Subagents, Rule Files, Labels when the text shows a label, and Grader Failures last with the dev option. A kind with no objects shows "None graded." (an Antigravity Session has no Rule Files; this does not claim that none exist).
- Conditions: "Grader model" and "Prompt version" become "Grader models" and "Prompt versions" when there is more than one value. Several values, Session IDs or skipped entries are joined with ", ". With no value the line shows "none": "- Grader model: none", "- Graded Sessions (0): none", "- Skipped Sessions (0): none".
- Each graded Session id is followed by its estimated cost in parentheses, and the "Estimated cost" line with the total and its note comes right after "Graded Sessions"; with no graded Session it shows `$0.00`. Amounts are written with `formatUsd` (`$`, two decimals, no grouping) inside code spans: GitHub renders text between two `$` on one line as math, and a code span keeps `$0.30` readable in both the terminal and GitHub. The dev option does not change these lines.
- An object with a problem gets a heading, a counts line and its problems, numbered "Problem 1", "Problem 2", … within that object. An object without a problem is one line under "Without problems"; that heading is left out when a kind has no such object.
- Counts line: "1 Session." or "N Sessions.", then per label field the labels and counts, leaving out `cannot_judge` and a field with no other label. The Session count still includes every result merged.
- `cannot_judge`, with either cause, is hidden by default: it is not in any counts line, and "Grader failed" and failure details are not shown. An occurrence keeps its labels as given.
- With the dev option (`renderMarkdown(report, { dev: true })`), the counts line also lists `cannot_judge` in label order and ends with "Grader failed: N." when `graderFailed` is above 0, and a last section "## Grader Failures" lists each entry of `failures`: Skills, then Subagents, then Rule Files, in object order, each object's entries in order, as "- Skill `alpha` in Session `s-1`: `model call failed`" ("Subagent" and "Rule File" for the other kinds). The section shows "None." when no object has `failures`. The option is for developers checking the Grader; the default text is for people improving their files.
- An occurrence's labels are written in parentheses joined with ", ", for example "(unwarranted, not_followed)".
- A problem without a quote shows "Quote: none." An occurrence without a `cause` or `suggestion` (Grader output from before they existed) is left out of that part, and "Likely cause:" or "Suggested change:" is left out when no occurrence of the problem has one.
- Event positions are written `[12]`, `[14, 3]` and joined with ", ". Labels are written as their raw values. Numbers are plain digits with no locale formatting.
- Labels: one line per label the text shows, in a counts line or in an occurrence's parentheses, as "- missed (invocation): Not used, but the task called for it." with its description from 1.8. A label is listed once per field: `followed` can have an execution line and an adherence line. Lines follow the field order invocation, execution, adherence, then label order (`docs/tech/grader.md` 1.4). `cannot_judge` is listed only when the text shows it: with the dev option, or in an occurrence. The section is left out when the text shows no label.
- The text ends with one newline.

### 1.7 Untrusted Text

Quotes, `reason`, `cause` and `suggestion` are model output: they can hold Session text or Markdown and HTML planted by prompt injection. Names, paths and Session IDs come from local files. Every value goes through one of three helpers:

| Helper | Used for | Rule |
| ------ | -------- | ---- |
| `code(text)` | Names, paths, Session IDs, model, prompt version, failure details | An inline code span whose backtick run is longer than any run inside the text; line breaks become spaces; one space of padding on each side when the text starts or ends with a backtick |
| `block(text)` | Quotes | A fenced code block (`text`) whose fence is longer than any backtick run inside, and at least 3 |
| `prose(text)` | `reason`, `cause`, `suggestion.change`, `suggestion.reason` | Line breaks become spaces; a backslash goes before each backslash, backtick, `*`, `_`, `[`, `]`, `<`, `>`, `&`, `~`, `$` and `\|`, so these render as themselves (`$` so GitHub does not render text such as `$HOME` as math). Prose never starts a line, so `#`, `-` and digits need no escape |

HTML, links, images, emphasis and fences in model output therefore render as text. A bare `https://…` URL may still be turned into a link by GitHub-flavoured Markdown; that is accepted, since the link text is the URL itself.

### 1.8 Label Descriptions

`LABEL_DESCRIPTIONS` holds one short description per label and field, the one home of that text: the Labels section of the Markdown (1.6), the label badge tooltips and the Labels page of `/docs` in `apps/web` (`docs/tech/web.md`) all read it. The wording is the Grader prompt's own (`packages/grader/src/prompts.ts`); a test reads the prompt and the Grader's schemas, so a label added there or a definition changed there fails it until this map follows.

| Field | Label | Description |
| ----- | ----- | ----------- |
| invocation | `used_as_needed` | Used, and the task called for it. |
| invocation | `unwarranted` | Used, but the task did not call for it. |
| invocation | `missed` | Not used, but the task called for it. |
| invocation | `not_relevant` | Not used, and the task did not call for it. |
| execution | `followed` | The agent followed the Skill's content. |
| execution | `not_followed` | The agent did not follow the Skill's content. |
| execution | `done_well` | The delegated subtask was done well. |
| execution | `done_poorly` | The delegated subtask was done poorly. |
| adherence | `followed` | The agent followed the instruction. |
| adherence | `violated` | The agent broke the instruction. |
| adherence | `not_applicable` | The instruction never applied. |
| every field | `cannot_judge` | The Session does not show enough to judge. |

Labels themselves, stored values, the Grader prompt and uploaded data do not change with it.

## 2. Internal Flow

```mermaid
flowchart LR
  A[Grader outputs] --> B{status}
  B -->|skipped| C[Conditions]
  B -->|graded| C
  B -->|graded| D[Merge results per object]
  D --> E[Group problems by quote]
  E --> F[Sort objects]
  C --> G[Report]
  F --> G
  G --> H[renderMarkdown]
  H --> I[Markdown text]
```

1. Collect the conditions from every output (1.4).
2. For each graded output, in input order, add each result to its object (1.3): count its labels, count `grader_failed`, and add an occurrence for each problem to the problem with the same quote.
3. Sort the objects (1.5) and return the `Report`.
4. `renderMarkdown` writes the `Report` as Markdown (1.6), passing every value through the helpers of 1.7.

## 3. External Interface

```ts
import type {
  EventPath,
  GradeOutput,
  InstructionResult,
  Invocation,
  SkillResult,
  SkippedSession,
  SubagentResult,
  Suggestion,
} from '@skill-scope/grader';

function buildReport(outputs: GradeOutput[]): Report;
function renderMarkdown(report: Report, options?: MarkdownOptions): string;
function estimatedCostUsd(output: GradeOutput): number; // estimatedCostUsd of a graded output, else 0
function formatUsd(usd: number): string; // `$` and two decimals, no grouping: 0.4 → "$0.40", 1234.5 → "$1234.50"
function labelDescription(field: LabelField, label: Invocation | Execution | Adherence): string | undefined; // undefined for a label of another field
const LABEL_DESCRIPTIONS: LabelDescriptions; // 1.8; keys in label order

type LabelField = 'invocation' | 'execution' | 'adherence';

interface LabelDescriptions {
  invocation: Record<Invocation, string>;
  execution: Record<Execution, string>;
  adherence: Record<Adherence, string>;
}

interface MarkdownOptions {
  dev?: boolean; // default false: show cannot_judge counts, Grader failed and failure details (1.6)
}

interface Report {
  conditions: Conditions;
  skills: ObjectSummary[];
  subagents: ObjectSummary[];
  ruleFiles: RuleFileSummary[];
}

interface Conditions {
  graderModels: string[];
  promptVersions: string[];
  gradedSessionIds: string[];
  gradedSessionCostsUsd: number[]; // estimatedCostUsd of each graded Session, in the order of gradedSessionIds; 0 when absent
  skippedSessions: Omit<SkippedSession, 'status'>[];
}

type Execution = NonNullable<SkillResult['execution'] | SubagentResult['execution']>;
type Adherence = InstructionResult['adherence'];

interface ObjectSummary {
  name: string;
  sessions: number; // results merged
  invocation: Partial<Record<Invocation, number>>;
  execution: Partial<Record<Execution, number>>;
  graderFailed: number;
  failures?: GraderFailure[]; // left out when empty
  problems: Problem[];
}

interface RuleFileSummary {
  path: string;
  sessions: number;
  adherence: Partial<Record<Adherence, number>>; // every instruction of every result
  graderFailed: number;
  failures?: GraderFailure[];
  problems: Problem[];
}

interface GraderFailure {
  sessionId: string;
  failure: string; // the result's failure (docs/tech/grader.md 1.6)
}

interface Problem {
  quote?: string; // absent = problems without a quote
  occurrences: Occurrence[];
}

interface Occurrence {
  sessionId: string;
  labels: (Invocation | Execution | Adherence)[]; // [invocation, execution?] or [adherence]
  reason: string; // what the agent did
  evidence: EventPath[];
  cause?: string;
  suggestion?: Suggestion;
}
```

- Optional fields are left out, never set to `undefined`, so `JSON.parse(JSON.stringify(report))` deep-equals the `Report`.
- Neither function throws on input of the `GradeOutput` shape.
- `index.ts` exports `buildReport`, `renderMarkdown`, `estimatedCostUsd`, `formatUsd`, `LABEL_DESCRIPTIONS`, `labelDescription` and the types. `cost.ts` and `labels.ts` have no Node imports, so the CLI, the Markdown and the client pages of `apps/web` share one rule, one format and one set of label descriptions.
- The dev option changes only the Markdown; the `Report` is the same either way.

## 4. Class Architecture

### 4.1 Modules

| Module | Responsibility |
| ------ | -------------- |
| `build.ts` | The types of section 3 and `buildReport(outputs)` |
| `markdown.ts` | `renderMarkdown(report, options)` and the helpers `code`, `block` and `prose` (1.7) |
| `cost.ts` | `estimatedCostUsd(output)` and `formatUsd(usd)` |
| `labels.ts` | `LABEL_DESCRIPTIONS` and `labelDescription(field, label)` (1.8) |
| `index.ts` | Exports `buildReport`, `renderMarkdown`, `estimatedCostUsd`, `formatUsd`, `LABEL_DESCRIPTIONS`, `labelDescription` and the types |

Plain functions and data only. No Markdown library: the text is built from strings. The package imports only types from `@skill-scope/grader`; only `labels.test.ts` reads the Grader prompt and schemas from the Grader's source.

### 4.2 Directory Layout

```text
packages/report/
├── package.json        # @skill-scope/report; depends on @skill-scope/grader (workspace, types only)
├── tsconfig.json
└── src/
    ├── build.ts
    ├── build.test.ts
    ├── cost.ts
    ├── cost.test.ts
    ├── labels.ts
    ├── labels.test.ts
    ├── markdown.ts
    ├── markdown.test.ts
    └── index.ts
```

## 5. Test Plan

| Type | Coverage | Location |
| ---- | -------- | -------- |
| Unit | Build: Skills and Subagents merged by name across Sessions, a Skill and a Subagent of the same name kept apart; Rule Files merged by path with different `contentHash`; the same quote in two Sessions gives one problem with two occurrences, each with its Session ID and evidence; different quotes give two problems; problems without a quote form one problem; each occurrence keeps its own cause and suggestion; counts include problem labels; never listed as problems: `used_as_needed`, `not_relevant`, `followed`, `done_well`, `not_applicable`, `cannot_judge` with either cause, and a result with a stray `suggestion` or `cause` but no problem label; a `grader_failed` Skill counted in `graderFailed` and `invocation.cannot_judge`; a failed Rule File counted in `sessions` and `graderFailed`; the `failure` of each `grader_failed` result listed in `failures` with its Session ID, in input order, for Skills, Subagents and Rule Files, a `grader_failed` result without `failure` counted but not listed, an `insufficient_evidence` result not listed, and no `failures` key when nothing is listed; skipped Sessions only in the conditions, adding no object; a `MEMORY.md` path kept; a repeated Session ID counted twice; output without `cause` or `quote`; a single Session; an empty list; distinct models and prompt versions; every ordering rule of 1.5, objects independent of input order; the JSON round trip; no `usage` or `contentHash` in the `Report`; `gradedSessionCostsUsd` follows `gradedSessionIds` with 0 for an output without a cost, skipped Sessions add nothing, a repeated Session ID appears twice | `packages/report/src/build.test.ts` |
| Unit | Markdown: the conditions, incl. a skipped Session with its reason and "none"; one line per object without a problem; the problem layout (quote, what the agent did with Session ID and positions, likely cause, suggested change); "None graded." for an empty kind; a nested pointer `[14, 3]`; a quote holding a backtick fence, and a reason holding `<script>`, `[x](https://example.com)`, `*`, `_` and a line break, all rendered as text; names starting or ending with a backtick as padded code spans; plain digits; no `undefined` in the text; by default no `cannot_judge` in any counts line and no "Grader failed" or failure detail, a field whose only label is `cannot_judge` left out of the counts line, and the other counts kept; with the dev option the counts lines of 1.6 with `cannot_judge` and "Grader failed: N.", and the "Grader Failures" section with one line per failure in kind and object order, "None." when there is none, and a failure holding a backtick as a code span; each graded Session's cost in a code span and the "Estimated cost" line with the total right after it, `$0.00` with no graded Session, every `$` inside a code span, the same lines with the dev option; the Labels section after Rule Files with one line per label shown, in field and label order, `followed` once per field, the labels of an occurrence that no counts line shows, `cannot_judge` only with the dev option and then before Grader Failures, **filtered out**: labels the text does not show, and no section when it shows none | `packages/report/src/markdown.test.ts` |
| Unit | Label descriptions: exactly the labels of each field in the Grader's schemas, one short sentence each, the invocation and `cannot_judge` definitions found in the Grader prompt as written, the execution and adherence wording of the prompt, `followed` of a Skill and of a Rule File instruction told apart; `labelDescription` for a label in its field, **filtered out**: `undefined` for a label of another field | `packages/report/src/labels.test.ts` |
| Unit | Cost: `estimatedCostUsd` of a graded output with a cost, one without (0) and a skipped output (0); `formatUsd` of `0`, `0.4`, `5`, `0.0049`, `0.006`, `12.345`, `1234.5` and `0.1 + 0.2` | `packages/report/src/cost.test.ts` |

All test data is made up in the test files; no real Grader output or Session text is copied in.
