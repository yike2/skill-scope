# How we used Claude Code to build Skill Scope

Evidence from the local Claude Code Session logs of this repo (391 log files, 2026-11-19 to 2026-12-15). Excerpts are shortened, translated to English where the original was not, and masked (no emails, tokens, keys, names or home paths). Dates are UTC.

Counting method: a script read every `tool_use` block in those logs and counted `Agent`/`Task` calls by `subagent_type`, `Skill` calls by skill name, and `mcp__fixtures-db__*` calls by tool. The logs stay on the developer's machine, so the counts cannot be rerun from this repo. The page was scanned for emails, tokens, keys, names and home paths before commit, and reviewed by the team.

## Totals

| Kind     | Name                                                                                            | Calls     |
| -------- | ----------------------------------------------------------------------------------------------- | --------- |
| Subagent | `reviewer` (custom, `.claude/agents/`)                                                          | 252       |
| Subagent | `general-purpose`                                                                               | 209       |
| Subagent | `test-writer` (custom)                                                                          | 125       |
| Subagent | `security-reviewer` (custom)                                                                    | 90        |
| Subagent | `planner` (custom)                                                                              | 74        |
| Subagent | `implementer` (custom)                                                                          | 69        |
| Subagent | all types                                                                                       | about 850 |
| Skill    | `grilling` (supermatt and mattpocock variants)                                                  | 13        |
| Skill    | `feature` (project skill, `.claude/skills/feature/`)                                            | 10        |
| Skill    | `archify`                                                                                       | 5         |
| Skill    | `resolving-merge-conflicts`                                                                     | 5         |
| Skill    | `update-config`                                                                                 | 5         |
| Skill    | others (`writing-for-agents`, `pr`, `code-review`, `using-git-worktrees`, `writing-plans`, ...) | the rest  |
| Skill    | all                                                                                             | about 55  |
| MCP      | `fixtures-db` (`query` 21, `get_table_schema` 16, `list_tables` 4)                              | 41        |

## Subagents

### 1. `reviewer` finds a false positive in the plan (issue #101)

- Date: 2026-12-14. Issue [#101](https://github.com/yike2/skill-scope/issues/101) (tell the Grader to keep Session content out of its written text), PR [#103](https://github.com/yike2/skill-scope/pull/103).
- User asked: "Do 101 first."
- Call: `Agent` with `subagent_type: reviewer`, description "Review plan for issue 101" (step 3 of the `feature` skill), after the `planner` wrote the plan.
- Result excerpt (C.L.E.A.R. format):

  > **E: Edge cases.** I ran the planned regexes in Node 22.
  > **should-fix**, plan.md:57 (pattern 10, Risks). The email pattern masks ordinary file names in Skill and Rule File wording: `icon@2x.png and logo@3x.webp` becomes `**** and ****` ... Retina asset names really do appear in the benchmark set's Sessions.

- Outcome: the plan was revised and re-reviewed; the shipped email pattern has a lookahead that skips `name@2x.png`-style names (the later code review confirms "the email retina lookahead `(?!\d+x[.-])`"). Merged in PR #103.

### 2. `test-writer` commits red tests before the implementation (issue #101)

- Date: 2026-12-14. Same issue [#101](https://github.com/yike2/skill-scope/issues/101), PR [#103](https://github.com/yike2/skill-scope/pull/103).
- Call: `Agent` with `subagent_type: test-writer`, description "Test case list for issue 101", first for the test case list (reviewed by `reviewer`), then for the failing tests and stub.
- Result excerpt:

  > The tests and the stub are written and the run is red as intended: all 43 new tests fail because of the missing behaviour, and all 161 existing grader tests still pass. ... Both planned signatures throw `new Error('not implemented')`. ... Every key, token, JWT and PEM text is built at runtime from a split prefix plus one repeated character.

- Then `implementer` ("Implement issue 101") made them pass, and `reviewer` plus `security-reviewer` checked the code in parallel ("I found nothing that needs fixing ... only two optional nits").
- Outcome: commits `b20f1ff test(grader): masking and the prompt rule on Session content (#101)` then `e20561a feat(grader): mask secrets and keep Session content out of text (#101)`.

## Skills

### 1. Project skill `feature` started for an issue (issue #57)

- Date: 2026-12-09. Issue [#57](https://github.com/yike2/skill-scope/issues/57) (web design, VPS, one user, no teams, no versions), PR [#63](https://github.com/yike2/skill-scope/pull/63).
- User asked: "57: the docs need changing, and settle the design doc too, especially which APIs the frontend needs."
- Call: `Skill` with `skill: feature`, `args: "57"`. The skill set the branch, had a forked agent update the two `docs/archify/` diagrams, then ran `reviewer` on the docs change.
- Result excerpt (reviewer):

  > I found 3 must-fix, 7 should-fix and a few nits ... **Must-fix 1.** `docs/tech/web.md:58` contradicts `docs/tech/web.md:220` (reconnect) ... **Must-fix 2.** web.md "the server stores the outputs as given" conflicts with store.md 1.5 and "Raw Sessions never leave the machine": nothing stops real data from being uploaded.

- Outcome: fixes in the same branch, e.g. `0d44447 docs(dev): restore per-user security notes for the web (#57)` and `956fb52 chore(claude): reviewer reports in C.L.E.A.R. format (#57)`; merged in PR #63.

### 2. `grilling` settles the Grader design (issue #9)

- Date: 2026-12-06. Issue [#9](https://github.com/yike2/skill-scope/issues/9) (local Grader producing Evaluation Results), PR [#26](https://github.com/yike2/skill-scope/pull/26).
- User asked: "Start grilling."
- Call: `Skill` with `skill: supermatt:grilling`, `args: "Issue #9: local Grader producing Evaluation Results for Skills, Subagents and Rule Items from Sessions"`.
- Questions asked (excerpt): "Q1: which objects does #9 give an Evaluation Result? ... Q2: how does the Grader call the model? It must run locally, with the user's own account ... Q3: a Session may hold dozens of Skills, Subagents and Rule Items. How many items per model call?"
- Answers settled (excerpt): "No Rule Items: analyse the Rule File as a whole, and update the requirements"; "Only `claude -p`, keep an interface"; "One call for each item that was used, one call for all unused ones together"; "For a Rule File, list each instruction involved: followed or broken, with reason and location"; "If a change is needed, give a suggestion and its reason"; "Drop #12".
- Outcome: issue [#12](https://github.com/yike2/skill-scope/issues/12) (split Rule Files into Rule Items) was closed, and the Grader was built to these answers in PR #26.

## MCP servers

The `fixtures-db` MCP server (issue [#38](https://github.com/yike2/skill-scope/issues/38), PR [#39](https://github.com/yike2/skill-scope/pull/39)) serves `.mcp-fixtures.db`, which `pnpm fixtures-db` builds from the Session Reader test fixtures. Both calls below are from one audit Session on 2026-12-07, whose prompt was: "Use only the `fixtures-db` MCP server ... audit how well the fixtures cover the items that should be filtered out that CLAUDE.md's Testing strategy asks test data to include ... Do not write to the database."

### 1. `get_table_schema`

- Call: `mcp__fixtures-db__get_table_schema` with `{"tableName": "sessions"}` (after `list_tables`, and the same for `tool_calls`, `skill_invocations`, `warnings`).
- Result excerpt: columns `session_id` (pk), `agent`, `events`, `warnings`, `input_tokens`, `output_tokens`, `subagents`.
- Used for: learning the shape of the parsed fixtures before writing any SQL.

### 2. `query`

- Call: `mcp__fixtures-db__query` with `SELECT w.session_id, s.agent, w.line, w.reason FROM warnings w LEFT JOIN sessions s USING (session_id) ORDER BY w.session_id, w.line`.
- Result excerpt: 17 warnings, e.g. `{"session_id": "11111111-...", "agent": "claude-code", "reason": "Subagent meta has no toolUseId"}`, `"Subagent has no readable meta file"`.
- Used for: the coverage report, which concluded:

  > | Malformed log lines | `33333333…` (claude-code, 8 warnings) ... | Yes. Covered well. |
  > | Skills that were never relevant | Not covered. ... | Only partly. Relevance is decided by the Grader. |

  and proposed the next fixtures to add (a Session log cut off mid-line, a Session with no Skill calls plus a failed Skill call).

## Raw logs

The raw Session logs stay on the developer's machine under `~/.claude/projects/` and are not committed.
