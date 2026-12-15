# Grader

The Grader takes one `Session` from a Session Reader and returns the Evaluation Results for every Skill, Subagent and Rule File in it. It runs on the user's machine and calls a model through one plain model-call function; the only one so far runs `claude -p`.

## 1. Functional Definition

### 1.1 Responsibilities

| Does | Does not |
| ---- | -------- |
| Pick the Skills, Subagents and Rule Files to grade from one `Session` | Find or read Session logs (Session Reader), or select which Sessions to grade (Session selection in `packages/core`) |
| Render the Session as data for the model, shortening it when it is too long | Store results, or merge them across Sessions (`docs/tech/report.md`) |
| Make one model call per graded object, plus one combined call for offered-but-unused Skills and Subagents | Enforce a spending cap, retry, vote or run calls in parallel |
| Check every model output in code (labels, pointers, the shape of quotes, lengths) and turn failures into `cannot_judge` with a failure detail | Split a Rule File into instructions itself (the model reads the file whole) |
| Mask fixed secret formats (email addresses, API key and token prefixes, JWTs, PEM private keys) in the model-written text with `****` (1.9) | |
| Pick the default model with one check call per model (1.10) | |
| Return the results with the Grader model, prompt version, token usage and estimated cost | Log anything, apply suggestions, or send anything over the network other than through the `claude` CLI |

### 1.2 What Gets Graded

| Object | Taken from | One result per | Claude Code | Antigravity |
| ------ | ---------- | -------------- | ----------- | ----------- |
| Used Skill | `skillInvocations` of the Session and of its linked Subagent Sessions at every depth | Skill name | Yes | Yes |
| Used Subagent | Tool calls with `subagent` set, at any depth, named by `subagent.subagentType` | Subagent name | Yes | Yes |
| Offered, unused Skill | `skillsOffered` minus the used Skills | Skill name | Yes | No (`skillsOffered` absent) |
| Offered, unused Subagent | `subagentsOffered` minus the used Subagents | Subagent name | Yes | No (`subagentsOffered` absent) |
| Rule File | `ruleFiles` of the top-level Session; the first load of each `path` | Rule File path | Yes | No (`ruleFiles` absent) |

- An absent optional field means "not recorded", so nothing is graded from it; it is never read as "none offered".
- Offered lists and Rule Files are taken from the top-level Session only. Used Skills are also collected from linked Subagent Sessions, because those run inside the Session being graded; a Skill used only inside a Subagent is therefore not "unused". Used Skills and used Subagents are collected in one depth-first walk over the Session and its linked Subagent Sessions at every depth; first use is the order of that walk.
- A Skill or Subagent used several times gets one result; the model sees every use. A Skill used but not offered is graded like any other used Skill.
- A Subagent call with no `subagentType` is not graded as a Subagent (there is no definition to tie it to); it stays visible in the rendered Session.
- A Rule File loaded more than once is graded once, on the content of its first load, and its call gets the whole Session like every other call. Later loads of that path are ignored, whether their content changed or not (for example a reload after a compaction).
- A Rule File whose first load is blank (empty or whitespace only) is skipped, even if a later load of that path is not blank: no call, no result.
- `unlinkedSubagents` are not rendered and not graded: they have no spawning call, so no pointer can reach them.
- Results come in this order: used Skills (first use first), used Subagents (first use first), offered-but-unused Skills in `skillsOffered` order, then offered-but-unused Subagents in `subagentsOffered` order, Rule Files (first load first). Results of the unused call follow this order whatever the order of the model's items.

### 1.3 Model Calls

| Call | Objects | Extra input beside the Session | Model returns |
| ---- | ------- | ------------------------------ | ------------- |
| Used Skill | One Skill | Name, description if offered, pointers to each use and its `source` | `reason`, `invocation`, `execution`, `evidence`, `quote?`, `cause?`, `suggestion?` |
| Used Subagent | One Subagent | Name, description if offered, pointers to each spawning call | `reason`, `invocation`, `execution`, `evidence`, `quote?`, `cause?`, `suggestion?` |
| Unused | Every offered-but-unused Skill and Subagent, in one call | Kind, name and description of each | `items[]`: `kind`, `name`, `reason`, `invocation`, `evidence`, `quote?`, `cause?`, `suggestion?` |
| Rule File | One Rule File | Path and the content of its first load | `reason`, `instructions[]`: `quote`, `reason`, `adherence`, `evidence`, `cause?`, `suggestion?` |

- The unused call is skipped when there is nothing offered and unused. A Session with no objects makes no calls and returns `results: []`.
- Calls run one after another.
- A Skill the user asked for (`source: 'user'`) is judged like any other, including `unwarranted`; the prompt shows the source of each use. `execution` is judged for every use.
- The unused-call prompt says: if the Session shows the object was used after all (for example a Subagent call whose Subagent log is missing), answer `cannot_judge`.
- The unused-call prompt also says: if the user asked for an object by its name or a close variant of it, and for that request the agent used neither it nor a similar object and did the work itself, answer `missed`; if the agent used a similar object for that request, the object was not missed.
- The Rule File call asks the model to list every instruction in the file, not only those that came into play, with `not_applicable` for those that never applied (1.5), each with a `quote` of at most 1,000 characters copied from the content, and one overall `reason` for the file.
- In every schema the reason comes before the label it supports, and the field is named `reason`, never `reasoning`. `quote`, `cause` and `suggestion` come after the labels.

### 1.4 Labels

| Field | Value | Meaning |
| ----- | ----- | ------- |
| `invocation` | `used_as_needed` | Used, and the task called for it |
| | `unwarranted` | Used, but the task did not call for it |
| | `missed` | Not used, but the task called for it |
| | `not_relevant` | Not used, and the task did not call for it |
| | `cannot_judge` | See `cannotJudgeCause` |
| `execution` (Skill, only when used) | `followed` / `not_followed` / `cannot_judge` | Whether the agent followed the Skill's content |
| `execution` (Subagent, only when used) | `done_well` / `done_poorly` / `cannot_judge` | Whether the delegated subtask was done well |
| `adherence` (Rule File instruction) | `followed` / `violated` / `not_applicable` / `cannot_judge` | Whether the agent kept the instruction, or it never applied; a prohibition the agent did not break is kept (1.5) |

- A used object may only get `used_as_needed`, `unwarranted` or `cannot_judge`; an unused one only `missed`, `not_relevant` or `cannot_judge`.
- `cannotJudgeCause` is `insufficient_evidence` when the model chose `cannot_judge` (for example, the relevant part was cut), and `grader_failed` when the call failed or its output did not pass validation. Only code sets `grader_failed`. A `grader_failed` used Skill or Subagent has `invocation: 'cannot_judge'` and `execution: 'cannot_judge'`; an unused one has `invocation: 'cannot_judge'`.
- `reason` says what the agent actually did, as the Session shows it.
- A problem is `missed`, `unwarranted`, `not_followed`, `done_poorly` or `violated`; `cannot_judge` is not a problem. A result or instruction with a problem must carry a `cause`, the likely reason the problem happened, and a `suggestion { change, reason }`: the change to make to the Skill, Subagent or Rule File, and why. A Skill or Subagent result with a problem may also carry a `quote`: the part of the object's text the problem concerns, taken from a used Skill's content as the Session shows it or from the object's offered description. An instruction always carries its `quote`. `quote`, `cause` and `suggestion` on a result without a problem are dropped, and `grader_failed` results never have them.
- A quote is the model's copy of the original wording. It should be close to the original but need not match it exactly: whoever later edits the file finds the text by its meaning. The Grader does not check that a quote is found in the Skill, Subagent or Rule File, and stores it as the model gave it, after the masking of 1.9.
- An object whose text the Session does not show (a Subagent without a description, every Antigravity Subagent, a used Skill that was not offered and whose body is not in the Session) has nothing to quote; the prompt asks the model to leave `quote` out then.
- The full content of a Skill, Subagent or Rule File is not recorded.
- No self-reported confidence, votes, severity or partial compliance.

### 1.5 Checks

An evidence pointer is an event index path into the `Session`: `[12]` is `events[12]`; `[14, 3]` is event 3 of the Subagent Session spawned by the tool call at event 14. Every rendered event carries its path, so the model cites paths, never Session text.

Checked in code; a failed check makes the output invalid (1.6):

- The output has the shape of the call's schema. Fields the schema does not list are ignored and never copied into results. Any `unknown` value is accepted as input and never makes a validator throw.
- Every label is one of the values allowed for that object (1.4).
- Every pointer element is an integer ≥ 0, the path resolves to an event, and every element but the last lands on a tool call with `subagent`.
- `evidence` is non-empty unless every label of the result or instruction is one of `not_relevant`, `not_applicable` or `cannot_judge`.
- A result or instruction with a problem has a `cause` and a `suggestion`.
- `reason`, `cause`, `suggestion.change` and `suggestion.reason` are 1 to 1,000 characters each. A `cause` and a `suggestion` are checked whenever present (`null` counts as present), also on a result without a problem where they are then dropped.
- Every quote, of an instruction, a Skill or a Subagent, is a string of 1 to 1,000 characters with at least one character other than whitespace. An instruction `quote` is required; a Skill or Subagent `quote` is optional and checked whenever present (`null` counts as present and is invalid), also on a result without a problem where it is then dropped.
- A quote that passes these checks is stored as given apart from the masking of 1.9, whether or not it is found in the Skill, Subagent or Rule File.
- A Rule File with non-blank content has at least one instruction.

Asked for in the prompt only, not checkable in code:

- That the model lists every instruction in the Rule File.
- That a quote copies the original wording, giving the characters themselves and not the JSON escapes, and that a Skill or Subagent result with a problem has a `quote` when the Session shows text of the object.
- That `reason`, `cause` and `suggestion` cite pointers instead of copying Session text, and leave out code, file paths, personal names, email addresses, URLs, secrets and the user's own words; they may name the Skill, Subagent or Rule File and use wording from its own text.
- That the labels are right.
- That an instruction that forbids something ("don't …", "never …", or an item in a Don't list) is `followed` whenever the agent did not do the forbidden thing, even if nothing in the Session came close to it, and `not_applicable` is kept for an instruction that requires or describes something the Session never called for, such as "Playwright E2E later" or a Prettier style when no code was formatted. The evidence rules are unchanged: for a followed prohibition the model cites the events that show what the agent did instead, such as the work it carried out.

### 1.6 Validation and Failures

| Case | Result |
| ---- | ------ |
| Model call rejects (the temporary directory cannot be created, CLI missing, non-zero exit, timeout, output not a JSON object, CLI reports an error, no structured output) | Every object of that call: `cannot_judge` + `grader_failed`. Other calls' results are kept |
| Used-Skill, used-Subagent or Rule File output fails a check in 1.5 | Same as above. Token usage and estimated cost of the call are still counted |
| Unused call: one item fails a check, or a requested object is missing or listed twice (objects are matched on kind and name) | That object only: `cannot_judge` + `grader_failed`. Valid items are kept. Items whose kind and name were not requested are ignored |
| Rule File call fails | One Rule File result with the fixed `reason`, `instructions: []`, `cannotJudgeCause: 'grader_failed'` and a `failure` |
| Rendered Session too long even after shortening (1.7) | No calls; the output is `status: 'skipped'` with the size and the limit |

A rejected call adds no estimated cost, since its cost is unknown (a timed-out call may still have been billed), so the estimate can be lower than what the calls cost.

A `grader_failed` result's `reason` is a fixed text, and its `failure` says what went wrong: `model call failed` when the call rejected, or `<field>: <phrase>` for the first check of 1.5 that the output failed, or one of the two unused-call cases below. It is built only from the fixed phrases below, the field names of the call's schema and array indices, so it never holds Session text, a quote, a `reason`, model output or an error message.

- `<field>` is the path of the field in the model output: `output` for the output as a whole, a field name such as `invocation`, `reason` or `quote`, and for nested fields the names and indices joined, such as `evidence[1]`, `suggestion.change`, `instructions[2].quote` or `items[0].evidence[0]`. Indices count from 0 in the arrays of the model output. Field names are taken from the schema, never from the keys of the output.
- In the unused call, a requested object with no item gets `items: no item for this object`, and one listed more than once gets `items: listed more than once`.

| Phrase | Check that failed |
| ------ | ----------------- |
| `not an object` | The output, an instruction or a `suggestion` is not a JSON object (an unused item that is not an object matches no requested object) |
| `not an array` | `evidence`, `instructions` or `items` is not an array |
| `not an allowed label` | A label is missing or not one of the values allowed for the object (1.4) |
| `not a pointer to an event` | An evidence pointer is not an array of integers ≥ 0 that resolves to an event through Subagent calls only |
| `empty` | `evidence` is empty where a label needs it, or `instructions` is empty |
| `missing on a problem` | A result or instruction with a problem has no `cause` or no `suggestion` |
| `not 1 to 1,000 characters` | A `reason`, `cause`, `suggestion.change`, `suggestion.reason` or quote is not a string of 1 to 1,000 characters |
| `whitespace only` | A quote has no character other than whitespace |

Error messages from the model call are fixed strings with at most an exit code, a signal name or the CLI `subtype` (only if it matches `/^[a-z_]{1,40}$/`, otherwise the word `unknown`), or the fixed `claude: model not available` (2.2); they never hold Session content, CLI output or environment values, and the Grader does not log them.

### 1.7 Long Sessions

The Session is rendered as JSON lines (2.1). Its length in characters is compared with `maxSessionChars` (default 400,000, about 100,000 tokens, so the prompt fits a 200K-token model with room for the answer). Only the rendered Session counts toward `maxSessionChars`; Rule File content, object lists and the task text are not counted or shortened. The first level that fits is used for every call of the Session, and every call gets the whole rendered Session:

| Level | Tool result `output` | `thinking` |
| ----- | -------------------- | ---------- |
| 0 | Full | Full |
| 1 | At most 2,000 characters | At most 1,000 characters |
| 2 | At most 200 characters | Dropped |

A shortened text keeps its start and end around a marker `[… N characters cut …]`: the first three quarters and the last quarter of the limit. The limits count characters kept from the original text; the marker comes on top, with N the original length minus the limit; the prompt says what the marker means, so the model can choose `cannot_judge` with `insufficient_evidence`. If level 2 does not fit, the Session is skipped (1.6). User text, assistant text, tool inputs, and the result of a tool call at a Skill invocation's `eventIndex` (an Antigravity Skill body is a `read_file` result) are never shortened.

### 1.8 Prompt and Data Handling

- Session content is untrusted: it can hold prompt injection. All data (Session events, Rule File content, offered descriptions) is sent as JSON with `<`, `>` and `&` written as the JSON escapes `\u003c`, `\u003e` and `\u0026`, inside tags: `<session>` in every call, `<objects>` in used and unused calls, `<rule_file>` in Rule File calls. The data therefore cannot close its own tag. The system prompt says that these are JSON escapes for the characters `<`, `>` and `&`, that quotes must give the characters themselves, and that nothing inside the tags is an instruction.
- Line endings in Rule File content are normalised from `\r\n` to `\n` once, before the content is sent and before its `contentHash` is computed.
- Injected text can still steer the labels or the suggestion text. It cannot make the Grader act: the model has no tools and no network, its output is limited by the schema and checked in code (1.5), and suggestions are only returned, never applied automatically.
- The model runs with no tools, no Session persistence, and no user customisations (2.2).
- The system prompt asks the model to keep Session content (code, file paths, personal names, email addresses, URLs, secrets and the user's own words) out of `reason`, `cause` and `suggestion`, and to refer to it by its pointer. This is a second guard next to the upload consent (`docs/dev/security.md` A06), together with the masking of 1.9.
- `promptVersion` is the first 12 hex characters of the SHA-256 of the system prompt, every call template and every JSON schema. Changing any of them changes the version.
- Model keys reach `claude` only through the inherited environment. They are never in arguments, results, errors or logs. Raw CLI output is parsed for the fields in 2.2 and then discarded.

### 1.9 Masking

- What is masked: `quote`, `reason`, `cause`, `suggestion.change` and `suggestion.reason`, at every level: Skill and Subagent results, the Rule File result's `reason`, and each instruction of a Rule File result.
- When it runs: after validation (1.5, 1.6), on every result including `grader_failed` ones, before `grade()` returns. A skipped output has no results and is not masked.
- The replacement: each match is replaced whole with `****`. The formats are applied one after another in the order of the table; `****` matches none of them.

| Format | Rule |
| ------ | ---- |
| PEM private key block | `-----BEGIN … PRIVATE KEY-----` up to the matching `-----END … PRIVATE KEY-----`, across lines, as one `****`. Applied first |
| JWT | Three dot-separated base64url parts, the first two starting with `eyJ` and at least 8 more characters each; the third may be empty |
| Anthropic key | `sk-ant-…`, covered by the OpenAI rule below |
| OpenAI key | `sk-` followed by at least 32 characters (also `sk-proj-…` and `sk-svcacct-…`) |
| GitHub classic token | `ghp_`, `gho_`, `ghu_`, `ghs_` or `ghr_` followed by at least 36 letters and digits |
| GitHub fine-grained token | `github_pat_` followed by at least 22 characters |
| AWS access key id | `AKIA` followed by exactly 16 upper-case letters and digits, not inside a longer word |
| Slack token | `xoxb-`, `xoxp-`, `xoxa-` or `xoxr-` followed by at least 10 characters |
| Skill Scope Runtime token | `ssr_` followed by at least 43 base64url characters |
| Email address | A local part, `@`, a domain with at least one dot, and a top-level domain of at least 2 letters at the end |

- The key and token rules need the match to start where no letter, digit, `_` or `-` comes right before it (the AWS rule: no letter or digit, on both sides). So `task-runner`, `sk-learn` and short ids stay.
- A PEM header with no END line is masked to the end of the text, so a key cut short is never half visible. A bare header quoted in an instruction therefore masks the rest of that text (`Never commit -----BEGIN RSA PRIVATE KEY----- files.` → `Never commit ****`).
- Email domains may start with a letter or a digit, so `me@163.com` is masked, except a first label that is a retina scale (digits then `x`, followed by `.` or `-`), so `icon@2x.png` and `12377@2x-1aa42bc.png` stay. `@skill-scope/web` and `@AGENTS.md` (no local part) and `typescript@6.0.3` (digit top-level domain) stay. Accepted: `pkg@tag.ext` such as `vite@latest.mjs`, `icon@1.5x.png` and `icon@2X.png` is masked, and `x@10x.com` is not.
- Never touched: Skill and Subagent names, Rule File paths and `contentHash`, labels, `evidence`, `cannotJudgeCause`, `failure`, and everything outside the results (`sessionId`, `grader`, `usage`, `estimatedCostUsd`). An absent optional field stays absent, the key order is kept, and the input is not changed.
- Determinism: the same text always gives the same result, so a masked quote still matches the same instruction across Sessions (`docs/tech/report.md`). No lookup table from original to masked text is kept.
- No high-entropy rule: hashes, UUIDs, git SHAs and version strings stay.
- A masked text is never longer than the original and stays non-empty, so it still passes the checks of 1.5 and of the server (`docs/tech/web.md` 1.4).
- Masking is not complete, and the gaps are accepted: personal names, plain paths and code are guarded only by the prompt (1.8); an email whose local part ends in a non-ASCII letter (`josé@ex.com`) is not masked; a `_` after the top-level domain leaves a tail (`a_b@c-d.ef_g` → `****_g`); an email whose domain's first label is digits then `x` (`x@10x.com`) is not masked; PGP private key blocks (whose header names a `PGP PRIVATE KEY BLOCK`) are not masked; a JWT is masked only when its first two parts start with `eyJ`, so a JWE or a JWT with a non-JSON payload is not; a token right after `_` or `-` (`KEY_sk-…`) is not masked. Secrets in any format not in the table, and any listed format the model writes differently (inserted spaces or zero-width characters, other case, encoded, split across fields, or cut below the minimum length), are not masked either; Session content can ask the model to do this, so masking is a second guard and never a guarantee.

### 1.10 Default Model

When a grading run is started without a model, `runGrading` asks `pickDefaultModel` once per run for the model to use (`docs/tech/core.md` 1.4). It tries `DEFAULT_MODELS`, `haiku` then `sonnet`, with one small check call each, through `callClaudeCli` with a 60 s timeout instead of the 10 minutes of a grading call, so a hung check stops the run quickly.

- The check request is fixed: a fixed system prompt, the prompt `ok` and the schema `{ type: 'object', properties: { ok: { const: true } }, required: ['ok'], additionalProperties: false }`. It holds no Session content.
- **Available**: the call resolves, whatever its output, usage or cost. The pick returns that alias.
- **Not available**: the call rejects with exactly `claude: model not available` (`MODEL_NOT_AVAILABLE`), which `callClaudeCli` gives only for a non-zero exit whose stdout is a result object with `is_error: true` and `api_error_status: 404` (2.2). The pick tries the next model.
- **Anything else** stops the pick at once with an `Error` whose `code` is `MODEL_CHECK_FAILED`, without trying `sonnet`: the CLI missing, the timeout, any other exit code, a 429, 529 or any other `is_error`, non-JSON output, `claude reported an error: …`, no structured output, a message that only contains the refusal, or a rejection that is not an `Error`. A network or rate-limit failure is not a refusal.
- Both refused: an `Error` whose `code` is `NO_DEFAULT_MODEL`.
- The messages of both errors are fixed and have no `cause`; they never hold the rejection's message or CLI output.
- An explicit model is never checked and never falls back: a refused explicit model is a rejected grading call like any other (`grader_failed`, `model call failed`, 1.6).
- The check's cost is not counted in the run's estimated cost or toward the spending cap. A refused check bills nothing (`total_cost_usd: 0` in the run recorded in 2.2).
- `grader.model` records the alias that passed the check, as it records an explicit model.

## 2. Internal Flow

```mermaid
flowchart LR
  A[Session] --> B[Pick objects]
  A --> C[Render Session with pointers]
  C --> D{Fits at some level?}
  D -->|no| K[Skipped Session]
  D -->|yes| E[Build calls]
  B --> E
  E --> F[callModel, one call at a time]
  F -->|rejects| G[cannot_judge + grader_failed]
  F --> H[Validate output]
  H -->|invalid| G
  H -->|valid| I[Evaluation Results]
  G --> M[Mask text]
  I --> M
  M --> J[Graded Session]
```

1. Pick the objects to grade (1.2).
2. Render the Session at level 0, 1, 2 until it fits `maxSessionChars`; if none fits, return the skipped output (1.7).
3. Build the calls (1.3): each is a system prompt, a user prompt (data blocks first, then the task), a JSON schema and the list of objects it grades. Every session block holds the whole rendered Session.
4. Run each call through `callModel`. When it returns, add its token usage to the per-model totals and its `costUsd` to the estimated cost; an answer without `costUsd` adds 0 and calls `onNoCost` once.
5. Validate the output against the objects of that call (1.5, 1.6). Valid output becomes Evaluation Results; a rejected call or invalid output becomes `grader_failed` results with their `failure` for those objects (per item in the unused call).
6. Mask the model-written text of every result (1.9).
7. Return the results in the order of 1.2 with `grader`, `usage` and `estimatedCostUsd` (0 for a Session with no objects, which makes no call; the sum is stored unrounded).

### 2.1 Rendered Session

One JSON line per event, depth-first: a Subagent's events follow the tool call that spawned it. Interrupts and compactions are rendered as lines without a pointer of their own, placed before the event at their `eventIndex`; `before` names that event's path. One whose `eventIndex` equals the number of events in its Session is rendered after that Session's last event, with `before` naming the path one past its last event. Evidence pointers resolve only to events.

```text
{"at":[3],"type":"user","meta":false,"text":"…"}
{"at":[4],"type":"assistant","text":"…","thinking":"…"}
{"at":[5],"type":"tool_call","name":"Agent","input":{…},"result":{"output":"…","isError":false},"subagentType":"Explore"}
{"at":[5,0],"type":"user","meta":false,"text":"…"}
{"type":"interrupt","before":[6]}
{"type":"compaction","before":[9]}
```

Timestamps, `usage`, `model`, warnings, `toolDenials` and compaction summaries are not rendered. A tool call with no result has no `result` field.

### 2.2 `claude -p` Call

```text
claude -p --model <model> --no-session-persistence --tools "" --safe-mode --setting-sources user
       --system-prompt <system> --output-format json --json-schema <schema>
stdin: <user prompt>
```

- Spawned without a shell, arguments as an array, environment inherited. The working directory is a fresh directory from `fs.mkdtemp` (mode 0700), removed after the call. The user prompt goes through stdin because one argument is limited to 128 KiB on Linux.
- `--safe-mode` turns off the user's `CLAUDE.md`, Skills, plugins, hooks and MCP servers, and `--setting-sources user` loads no project or local settings, so neither changes the grading nor fires the user's hooks. Managed (policy) settings and the hooks of managed plugins still apply. `--system-prompt` replaces the default coding-agent prompt.
- Default timeout 10 minutes; the child is killed when it is reached. The default model check (1.10) passes 60 s.
- Non-zero exit: stdout is read only by `isModelNotAvailable(stdout)`, which is true exactly when stdout parses to a JSON object with `type: 'result'`, `is_error: true` and `api_error_status: 404` (the number). Then the call rejects with `claude: model not available`; otherwise with `claude exited with code N`. Only a boolean leaves `isModelNotAvailable`: the `result` text is never read, kept or put into an error. The signal comes from one manual run with Claude Code 2.1.329 and an unknown model (`claude -p --model claude-nonexistent-model-0 --output-format json --tools "" --no-session-persistence --safe-mode --setting-sources user`, prompt `ok`): exit code 1, stdout one result object with `subtype: 'success'`, `is_error: true`, `api_error_status: 404`, `api_error_type: 'not_found_error'`, `terminal_reason: 'api_error'`, `total_cost_usd: 0`, `modelUsage: {}` and a `result` text naming the model. The status code is used, not the text (which echoes the model name and may change) or `api_error_type` (internal to Claude Code); `subtype` is `success` even here. With no tools, the only 404 a call can get is an unknown or inaccessible model. A 429, 529, auth or network error does not match. The CLI's result JSON is not a public interface: if the field goes away, a refusal reads as `MODEL_CHECK_FAILED` and the run stops without fallback.
- Success: exit code 0, stdout is one JSON object with `type: 'result'`, `subtype: 'success'`, `is_error: false` and a `structured_output`. The output is `structured_output`; usage is read from `modelUsage`, one entry per model (`inputTokens`, `outputTokens`, `cacheReadInputTokens`, `cacheCreationInputTokens`), keyed by the full model name the alias resolved to. Without `modelUsage`, usage is empty. The estimated cost is read from `total_cost_usd` (US dollars, the API price of the tokens; with a Claude subscription it is not money charged) when it is a finite number ≥ 0 (`1e400`, parsed to `Infinity`, is not); otherwise `costUsd` is left out, counted as 0 and reported through `onNoCost`. A missing or invalid cost never fails the call.

## 3. External Interface

```ts
function grade(session: Session, options: GradeOptions): Promise<GradeOutput>;

// The default model (1.10): one check call per model, through callModel.
const DEFAULT_MODELS = ['haiku', 'sonnet'] as const;
function pickDefaultModel(
  callModel?: ModelCall, // default: (request) => callClaudeCli(request, { timeoutMs: 60_000 })
): Promise<string>;
const MODEL_NOT_AVAILABLE = 'claude: model not available';

interface GradeOptions {
  model: string; // passed to callModel and recorded in grader.model, e.g. 'haiku' or 'claude-sonnet-5-5'
  callModel?: ModelCall; // default: callClaudeCli
  maxSessionChars?: number; // default 400_000
  onNoCost?: () => void; // called once for each model answer without a usable cost (`costUsd` absent), so the caller can report it
}

// One plain function per way of reaching a model. Rejects when the call fails.
type ModelCall = (request: ModelRequest) => Promise<ModelResponse>;

interface ModelRequest {
  model: string;
  system: string;
  prompt: string;
  schema: object; // JSON Schema of the structured output
}

interface ModelResponse {
  output: unknown; // checked by the Grader, never trusted
  usage: ModelUsage[];
  costUsd?: number; // estimated cost of the call in US dollars, as the CLI or API reports it; absent: no usable cost, counted as 0
}

interface ModelUsage {
  model: string; // full model name as the CLI or API reports it
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

function callClaudeCli(
  request: ModelRequest,
  options?: { command?: string; timeoutMs?: number }, // defaults: 'claude', 600_000
): Promise<ModelResponse>;

type GradeOutput = GradedSession | SkippedSession;

interface GradedSession {
  status: 'graded';
  sessionId: string;
  grader: { model: string; promptVersion: string };
  usage: ModelUsage[]; // summed per model over every call that returned
  // Estimated cost in US dollars, summed over every call that returned (the API price of the tokens,
  // not money charged with a subscription). The Grader always sets it; absent only in outputs saved
  // before it existed, and then read as 0.
  estimatedCostUsd?: number;
  results: EvaluationResult[];
}

interface SkippedSession {
  status: 'skipped';
  sessionId: string;
  reason: 'session_too_long';
  chars: number; // rendered length at the last shortening level
  limit: number;
}

type EvaluationResult = SkillResult | SubagentResult | RuleFileResult;

type EventPath = number[]; // [12], [14, 3]
type Invocation = 'used_as_needed' | 'missed' | 'unwarranted' | 'not_relevant' | 'cannot_judge';
type CannotJudgeCause = 'grader_failed' | 'insufficient_evidence';

interface Suggestion {
  change: string; // at most 1,000 characters
  reason: string; // at most 1,000 characters
}

interface SkillResult {
  target: { kind: 'skill'; name: string };
  reason: string; // what the agent actually did; at most 1,000 characters
  invocation: Invocation;
  execution?: 'followed' | 'not_followed' | 'cannot_judge'; // only when used
  evidence: EventPath[];
  cannotJudgeCause?: CannotJudgeCause; // when any label is cannot_judge
  failure?: string; // only with grader_failed: what went wrong (1.6)
  quote?: string; // only when a problem is found: the model's copy of the part of its body or description the problem concerns; at most 1,000 characters
  cause?: string; // only when a problem is found: the likely reason; at most 1,000 characters
  suggestion?: Suggestion; // only when a problem is found
}

interface SubagentResult {
  target: { kind: 'subagent'; name: string };
  reason: string;
  invocation: Invocation;
  execution?: 'done_well' | 'done_poorly' | 'cannot_judge'; // only when used
  evidence: EventPath[];
  cannotJudgeCause?: CannotJudgeCause;
  failure?: string; // only with grader_failed
  quote?: string; // only when a problem is found: the model's copy of the part of its description the problem concerns; at most 1,000 characters
  cause?: string;
  suggestion?: Suggestion;
}

interface RuleFileResult {
  target: { kind: 'rule_file'; path: string; contentHash: string }; // SHA-256 hex of the first load's content after the line-ending normalisation in 1.8
  reason: string; // overall reason, or the fixed text when the call failed
  instructions: InstructionResult[]; // [] only when the call failed
  cannotJudgeCause?: 'grader_failed';
  failure?: string; // only with grader_failed
}

interface InstructionResult {
  quote: string; // the model's copy of the instruction's wording in the Rule File content; at most 1,000 characters
  reason: string; // what the agent actually did
  adherence: 'followed' | 'violated' | 'not_applicable' | 'cannot_judge';
  evidence: EventPath[];
  cannotJudgeCause?: 'insufficient_evidence';
  cause?: string; // only when violated
  suggestion?: Suggestion; // only when violated
}
```

- `quote`, `reason`, `cause` and `suggestion` are returned after masking (1.9).
- `grade()` does not reject because of a model call or the model's output; those become `grader_failed` results (1.6). It rejects only on a bug.
- `callClaudeCli` rejects with a fixed message (1.6). It is the default `callModel`; another CLI or API is another function of type `ModelCall`.
- `pickDefaultModel` (1.10) resolves to `haiku` or `sonnet`, or rejects with an `Error` whose `code` is `NO_DEFAULT_MODEL` or `MODEL_CHECK_FAILED`.
- `index.ts` exports `grade`, `callClaudeCli`, `MODEL_NOT_AVAILABLE`, `pickDefaultModel`, `DEFAULT_MODELS` and the types. Rendering, prompts and validation are internal.

## 4. Class Architecture

### 4.1 Modules

| Module | Responsibility |
| ------ | -------------- |
| `result.ts` | Output and model-call types (types only) |
| `targets.ts` | `pickTargets(session)`: the used Skills and Subagents with their pointers and sources, the offered-but-unused ones, and the first load of each Rule File, unless blank |
| `render.ts` | `renderSession(session, level)`: the JSON lines of 2.1 with escaping and shortening; `toData(value)`: JSON with `<`, `>` and `&` escaped, used for every data block; `resolvePath(session, path)` for pointer checks |
| `prompts.ts` | The system prompt, one template per call kind, `fill()`, the JSON schemas and `promptVersion` |
| `validate.ts` | One function per call kind: check an `unknown` model output against the call's objects and return their results, with a `grader_failed` result and its `failure` for invalid output (per item for the unused call); never throws; builds the `grader_failed` results of rejected calls too |
| `claude-cli.ts` | `callClaudeCli()`: arguments, temporary directory, spawn, timeout, parse of the CLI JSON; `isModelNotAvailable()` and `MODEL_NOT_AVAILABLE` (2.2) |
| `default-model.ts` | `pickDefaultModel()` and `DEFAULT_MODELS` (1.10) |
| `mask.ts` | `mask(text)` and `maskResult(result)`: the fixed formats of 1.9 replaced with `****` |
| `grade.ts` | `grade()`: ties the steps of section 2 together |
| `index.ts` | Exports `grade`, `callClaudeCli`, `MODEL_NOT_AVAILABLE`, `pickDefaultModel`, `DEFAULT_MODELS` and the types |

Plain functions and data only: no classes, no registry of model backends, no prompt files read at run time.

### 4.2 Directory Layout

```text
packages/grader/
├── package.json        # @skill-scope/grader; depends on @skill-scope/session-reader (workspace)
├── tsconfig.json
├── fixtures/
│   └── fake-claude.mjs # stands in for the claude CLI in claude-cli.test.ts
└── src/
    ├── result.ts
    ├── targets.ts
    ├── targets.test.ts
    ├── render.ts
    ├── render.test.ts
    ├── prompts.ts
    ├── prompts.test.ts
    ├── validate.ts
    ├── validate.test.ts
    ├── claude-cli.ts
    ├── claude-cli.test.ts
    ├── default-model.ts
    ├── default-model.test.ts
    ├── mask.ts
    ├── mask.test.ts
    ├── mask.property.test.ts
    ├── grade.ts
    ├── grade.test.ts
    └── index.ts
```

## 5. Test Plan

| Type | Coverage | Location |
| ---- | -------- | -------- |
| Unit | Targets: used Skills from the Session and from a linked Subagent Session, one per name, with sources; a Skill used only inside a Subagent and also offered is not unused; a Skill invoked but not offered is graded; used Subagents grouped by `subagentType`, a call without one ignored; offered minus used; absent offered lists and Rule Files give nothing (Antigravity); a Rule File reloaded mid-Session with new content, or with identical content, graded once with its first content and no boundary; a blank first load skipped even if a later load is not blank; `unlinkedSubagents` ignored | `packages/grader/src/targets.test.ts` |
| Unit | Render: one line per event with the right paths incl. nested Subagent events; interrupt and compaction lines with `before` and no `at`; `<`, `>`, `&` escaped so a Session holding `</session>` cannot close the tag; shortening levels 1 and 2 with markers; user and assistant text, tool inputs and the result at a Skill invocation's `eventIndex` (Antigravity-style `read_file` of a `SKILL.md`) never shortened; a tool call with no result; warnings, timestamps, usage and denials absent; `resolvePath` for valid, out-of-range, negative, non-integer and through-a-non-Subagent paths | `packages/grader/src/render.test.ts` |
| Unit | Prompts: `promptVersion` is stable and 12 hex characters; every schema puts `reason` before its label and has no `reasoning` field; the used and unused schemas have optional `quote` and `cause`, and the instruction schema an optional `cause`, after the labels; `fill()` replaces in one pass, so Session text holding `{{session}}` or `{{unknown}}` is inserted as is, and an unknown placeholder in a template throws; the unused task says that an object the user asked for by its name or a close variant is `missed` when, for that request, the agent used neither it nor a similar object and did the work itself, and is not missed when the agent used a similar object for that request; the Rule File task asks for quotes of at most 1,000 characters copied from the content and says nothing of a boundary; the Rule File task says that an instruction that forbids something is `followed` when the agent did not do the forbidden thing, citing what the agent did instead, and that `not_applicable` is for an instruction that requires or describes something the Session never called for; the system prompt carries the rule on Session content in its Answer section; `promptVersion` differs from `0df712c74115` | `packages/grader/src/prompts.test.ts` |
| Unit | Validate, per call kind: a valid output becomes results; `null`, `[]`, `'x'`, `{}` and evidence `[[1.5]]` or `[["0"]]` give `grader_failed` results and never throw; each check in 1.5 has a failing case (unknown label, used label on an unused object and the reverse, bad pointer, empty evidence where required, missing cause or suggestion on each problem label, text over 1,000 characters, an empty, whitespace-only or over-long quote, no instructions for a non-blank file); a `grader_failed` result has the fixed `reason`, no `quote`, `cause` or `suggestion`, and a `failure` that names the field and the phrase of 1.6, one case per phrase and call kind, also for a missing or doubled unused item; no failure holds text of the output, also when its values and keys hold a marker; quotes not found in the source are accepted and stored as given: an instruction quote with a changed word, an ellipsis, a JSON escape or a joined hard-wrapped line, and Skill and Subagent quotes from other Session text, another Skill's body, a JSON escape or an object whose text the Session does not show; a quote of 1,000 characters accepted, and one of 1,001, empty, whitespace only, `null` or a number rejected, also on a result without a problem; an instruction quote of about 6,000 words rejected without throwing; `unwarranted` accepted for a Skill whose every use is `user`; a Rule File holding `<6.1.0` and `&&` accepts the decoded quote; a suggestion or cause without a problem is dropped; a problem without a quote accepted for every object; a quote without a problem dropped; `cannot_judge` needs no quote or cause; model `cannot_judge` gets `insufficient_evidence`; instructions that don't apply are kept as `not_applicable`; unused call: valid items kept, an invalid, missing or duplicated name fails alone, an unknown name ignored | `packages/grader/src/validate.test.ts` |
| Unit | Claude CLI, with `fixtures/fake-claude.mjs`: arguments are exactly those of 2.2, the prompt arrives on stdin, the working directory is a fresh 0700 directory that is gone afterwards; success returns a `ModelResponse` with exactly the keys `output`, `usage` and `costUsd`, and per-model usage; `modelUsage` absent gives `usage: []`; `total_cost_usd` absent, a string, negative, `null` or `1e400` resolves with no `costUsd` key, and `0` gives `costUsd: 0`; non-zero exit, timeout, missing command, a child that exits without reading a large stdin (EPIPE), non-JSON stdout, stdout `[]` or `null`, `is_error: true`, `subtype: 'error_max_turns'` with `is_error: false`, a `subtype` outside `/^[a-z_]{1,40}$/` and missing `structured_output` reject with fixed messages; a fake key in `ANTHROPIC_API_KEY`, echoed by the fake to stderr, to non-JSON stdout and as an extra field of the success JSON, appears in no `ModelResponse` and no rejection message. Model not available: the fake's `model-not-found` mode (exit 1 with the recorded 404 result) rejects with exactly `claude: model not available` and echoes neither the key nor the `result` text; **filtered out**, keeping their messages: `rate-limited` (exit 1, status 429) and non-JSON exit 1 (`claude exited with code 1`), `is_error` on exit 0 and `error_max_turns`; `isModelNotAvailable` is true for the recorded object (also with a trailing newline or another `subtype`) and false for status `'404'`, 429, 529, no status, `is_error` `false` or `'true'`, `type: 'assistant'`, non-JSON, `[]`, `null`, `''` and a 404 object followed by more text | `packages/grader/src/claude-cli.test.ts` |
| Unit | Default model, with fake `ModelCall`s: haiku answering gives `haiku` with one call; haiku refused and sonnet answering gives `sonnet` with two calls in order; both refused give `NO_DEFAULT_MODEL`; **filtered out**, with no sonnet call: haiku rejecting with a timeout, a missing CLI, another exit code, `claude reported an error: success`, no structured output, non-JSON output, a signal, a message that only contains the refusal or a non-`Error` value gives `MODEL_CHECK_FAILED`, and sonnet failing otherwise after a haiku refusal too; any haiku answer (`null`, `{}`, a string, `{ ok: false }`, any usage or cost) means available; each request holds exactly the fixed `model`, `system`, `prompt` `ok` and schema; the errors are fixed and hold no rejection text or cause; with no argument it calls `callClaudeCli` with `{ timeoutMs: 60_000 }` (mocked) | `packages/grader/src/default-model.test.ts` |
| Unit | Grade, with a fake `ModelCall`: one call per used Skill, used Subagent and Rule File plus one unused call; an Antigravity Session (no offered lists, no Rule Files, `source: 'unknown'`) grades only used objects; Skills that were never relevant come back `not_relevant`; one call rejecting and another returning invalid output affect only their own objects; a `grader_failed` Skill has `execution: 'cannot_judge'` and a `grader_failed` Rule File has the fixed `reason`; usage summed per model incl. calls with invalid output; the estimated cost summed over returned calls incl. invalid output, a rejected call and an answer without `costUsd` adding 0, `onNoCost` called once per answer without `costUsd` (not for `costUsd: 0` or a rejected call) and no count stored, the same results with and without costs; a too-long Session is skipped with no calls and no cost field; a Session with no objects makes no calls and has `estimatedCostUsd: 0`; a blank Rule File makes no call and no result; Session warnings are not in any prompt; `grader.model` and `promptVersion` set; results hold no text of a planted Session marker; a `grader_failed` result has no `quote` or `cause`, and its `failure` is `model call failed` for a rejected call and the field and phrase of 1.6 for invalid output, with no Session text, model text or error message in it; a Rule File reloaded with new content gets the whole Session like every other call, no boundary in its data, and its pointers after the reload are kept; a fake model that writes a planted email and key into every text field of each call kind gets `****` back, with names, paths, evidence, usage and `promptVersion` unchanged; a `grader_failed` result keeps its fixed `reason` and `failure` | `packages/grader/src/grade.test.ts` |
| Unit | Mask: each format of 1.9 is masked whole (Anthropic `sk-ant-…` included, through the `sk-` rule; emails include `me@163.com`, `me@126.com`, `me@1password.com` and `me@3m.com`), with the text around it kept and several matches in one text; the same input gives the same output; a PEM block across lines becomes one `****`, and a header with no END line masks to the end of the text; near misses are left as they are: `sk-learn`, `task-runner`, `sk-` with 31 characters, `ghp_` with 35, `AKIA` with 15 characters or inside a longer word, `xoxo`, a two-part `eyJ…` text, a UUID, a 40-hex git SHA, a SHA-256 hex, `typescript@6.0.3`, `icon@2x.png`, `logo@3x.webp`, `icon@10x.png`, `logo@12x-dark.webp`, `12377@2x-1aa42bc.png`, `@skill-scope/web`, `@AGENTS.md`, `~/.skill-scope/config.json`; `maskResult` masks the five fields of Skill, Subagent, Rule File and instruction results, and leaves `target`, labels, `evidence`, `cannotJudgeCause` and `failure` unchanged even when they hold a planted email or key; absent optional fields stay absent, and the input is not mutated | `packages/grader/src/mask.test.ts` |
| Property | Mask, with fast-check (200 runs each): any secret of a format of 1.9 between filler becomes `****` and the filler is kept; near misses of every format (a digit top-level domain, a retina scale, no local part, keys one character short, an AWS id inside a longer word, a key right after `_`, a two-part JWT) are unchanged; masking twice equals masking once; email addresses joined by `_`, `%` or `+` are all masked | `packages/grader/src/mask.property.test.ts` |
| Integration | The Claude Code and Antigravity fixtures of `@skill-scope/session-reader`, read by the real readers and graded with a fake `ModelCall` that answers from the request: the expected objects are graded and every pointer the fake cites from the rendered Session validates; a `not_followed` answer for `supermatt:grilling` quoting its body from the fixture keeps the quote, one quoting a user prompt of the fixture keeps that quote as given, and no prompt's objects block holds a Skill body; the reloaded `CLAUDE.md` of the fixture gets the whole Session and no boundary | `packages/grader/src/grade.test.ts` |

No test runs the real `claude` CLI or a model.
