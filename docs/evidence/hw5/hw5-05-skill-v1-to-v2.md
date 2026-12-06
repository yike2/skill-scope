# `/open-pr`: v1 → v2

## Why this skill

In HW4, every Claude Code prompt that ended in a pull request repeated the same instructions: the
title format, the PR body sections from `docs/dev/workflow.md`, the AI Disclosure, `Closes` vs
`Part of`, and "show me first, do not create anything yet". `/open-pr` packages those
instructions as one project skill.

## v1 (commit `1661993`)

Planned in plan mode. Before planning, Claude Code searched the official docs through the
`claude-code-docs` MCP server (log `hw5-01-mcp-docs-and-skill-v1.txt`). Design decisions:

- `disable-model-invocation: true`. The docs recommend it for workflows with side effects, so
  only the user can start `/open-pr`; Claude cannot decide on its own to open a PR.
- No `allowed-tools`. The read-only commands are already allowed in `.claude/settings.json`, and
  `gh pr create` stays under the `ask` rule as a second approval gate.
- The skill reads the PR template from `docs/dev/workflow.md` at run time instead of copying it,
  so it follows the doc if the template changes.
- It runs the Definition of Done checks and reports the real results.
- It leaves `TODO` for the AI Disclosure percentage and the human review, and never runs
  `gh pr create` while a `TODO` is left. Claude cannot know how much I edited by hand.
- It shows the full draft and stops until I approve.

## Real task 1: v1 opens PR #24

I ran `/open-pr` on `feat/21-open-pr-skill` to open the PR for the skill itself (log
`hw5-02-open-pr-v1-task1.txt`).

What worked: it ran all five checks with real results (129 tests, coverage numbers), produced a
correctly formatted title and body, chose `Part of #21` with a reason, and stopped at the draft.
At `gh pr create`, the `ask` rule from the shared project settings overrode auto mode and asked
me to confirm.

What did not work:

1. **The base was hard-coded to `main`.** The branch was cut from `hw5-Yike`, so `main..HEAD`
   also listed the #20 commit. Claude noticed and improvised four extra commands (fetching,
   checking where PR #23 was merged) to find the right base. The result was right, but the skill
   did not tell it how, so the next run might not notice.
2. **It compared against a stale local `main`** without fetching first.
3. **`gh pr create --base main` was hard-coded**, so I had to correct the base by hand at the
   approval step.

Claude itself reported finding 1 as "a finding for v2" (`hw5-02-c-v1-finding.png`).

## v2 (commit `8e4a9cc`)

Planned in plan mode, again with the `claude-code-docs` MCP server (log
`hw5-03-open-pr-v2.txt`, plan `hw5-03-skill-v2-plan.md`).

| v1 problem                      | v2 change                                                                                                                                                                                                             |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Base hard-coded to `main`       | Optional argument `/open-pr [base]` via `argument-hint: '[base]'` and `arguments: [base]`                                                                                                                             |
| Wrong base not detected         | New step 4: list `origin/<base>..HEAD` without merges; if any commit subject does not end in `(#N)`, stop, list those commits, suggest the remote branches that contain them, and ask. Runs for an explicit base too. |
| Stale local branch              | Always `git fetch origin` and compare against `origin/<base>`                                                                                                                                                         |
| `--base main` in `gh pr create` | Uses the chosen base and prints `Base: <base>` at the top of the draft                                                                                                                                                |

A detail found through MCP: a named placeholder (`$base`) with no argument expands to an empty
string, while an indexed one (`$0`) stays literal. v2 therefore uses the named form and prints
`Base argument (empty if none was given): "$base"`, so "no base given" is unambiguous.

The v2 changes are explained in a comment on PR #24, pushed to the same PR before merging.

## Real task 2: v2 opens the PR for #22

On `docs/22-hw5-evidence`, cut from `hw5-Yike` (log `hw5-04-open-pr-v2-task2.txt`).

v2 worked as designed. After `git fetch origin` it compared against `origin/main`, found three
commits whose subjects do not end in `(#22)` (`f8e4530` from #20, `1661993` and `8e4a9cc` from
#21), ran `git branch -r --contains`, and stopped to ask, recommending `hw5-Yike`. Unlike v1,
nothing was improvised: every step came from the skill.

Two things to improve next (v3):

- The suggested bases included `feat/21-open-pr-skill`, a remote branch that was already merged
  but not deleted. The skill could skip merged branches, or we delete branches after merging.
- The draft ended with Claude Code's default "Generated with Claude Code" line. The v1 plan had
  dropped it, but the skill never said so, so the default came back. A rule in the skill would
  keep it out.
