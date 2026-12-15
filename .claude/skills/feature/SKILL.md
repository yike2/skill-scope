---
name: feature
description: Skill Scope's development workflow, from GitHub issue to merged PR (subagent-driven TDD, branch names, commit format, staging, PR body, merging). Use when building a feature or fixing a bug in this repo, and before creating a branch, committing, opening a PR or merging here.
argument-hint: <issue-number>
---

# Feature workflow

This file is the only source for how changes are made in Skill Scope. The checks follow the Definition of Done in `CLAUDE.md`.

Every change is tracked by a GitHub issue. For a feature or bug fix, follow the whole workflow; for any other change (docs, chore, ci), follow Branches, Commits, Staging, Pull requests and Merging.

## Start

1. Take the issue number from `$ARGUMENTS`. If it is empty, ask the user which issue to build.
2. Run `gh issue view <issue#>`. If the issue does not exist or is closed, stop and tell the user.
3. Create the branch for the issue (see Branches) and begin at step 1.

## Roles

You are the parent agent: you orchestrate and talk to the user. Planning, writing tests, implementing and reviewing each run in a **new subagent**, so every review comes from an agent that did not write the work. To fix work after a review, or to re-review after a fix, continue the original subagent (`SendMessage`) instead of starting a new one.

Each role is a project agent in `.claude/agents/`; start it with the Agent tool and that name as `subagent_type`:

| Agent                                  | Steps      |
| -------------------------------------- | ---------- |
| `planner`                              | 2          |
| `test-writer`                          | 4, 6       |
| `implementer`                          | 8          |
| `reviewer` (no Edit or Write)          | 3, 5, 7, 8 |
| `security-reviewer` (no Edit or Write) | 8          |

Every subagent brief contains:

- the issue number, title and body
- the outputs approved in earlier steps, by file path
- `CLAUDE.md`, `GLOSSARY.md`, this file, and the module's doc in `docs/tech/` when one exists
- for a change to the pages or components of `apps/web`, the `web-design` skill (`.claude/skills/web-design/SKILL.md`)
- the step it runs, what to produce and where to write it

Step outputs go in `.feature/<issue#>/` (git-ignored): `scope.md`, `plan.md`, `test-cases.md`.

## Steps

```mermaid
flowchart TD
  start(["Issue"]) --> s1[1 Explore with the user]
  s1 --> s2[2 Plan]
  s2 --> s3{3 Plan review}
  s3 -- findings --> s2
  s3 -- clean --> u1{{User approves plan}}
  u1 --> s4[4 Test case list]
  s4 --> s5{5 Test case list review}
  s5 -- findings --> s4
  s5 -- clean --> u2{{User approves test case list}}
  u2 --> s6[6 Test files and stub, red]
  s6 --> s7{7 Test review}
  s7 -- findings --> s6
  s7 -- clean --> c1[commit test]
  c1 --> s8[8 Implement]
  s8 --> r8{Code review and Definition of Done}
  r8 -- findings or failing check --> s8
  r8 -- clean and green --> c2[9 commit feat, then refactor]
  c2 --> done([Report to the user])
```

Diamonds are reviews by a new subagent that did not write the work, and hexagons wait for the user.

1. **Explore**: run the `grilling` or `brainstorming` skill with the user until no open question is left. Write the decisions and what is out of scope to `scope.md`.
2. **Plan**: a new `planner` writes `plan.md`, including every doc that must change, section by section.
3. **Plan review**: a new `reviewer` reviews the plan; the planner applies the fixes; the user reviews and approves.
4. **Test case list**: a new `test-writer` writes `test-cases.md`, one description per test case, including items that should be filtered out (see Testing strategy in `CLAUDE.md`).
5. **Test case list review**: a new `reviewer` reviews the list; its author applies the fixes until the review is clean; the user reviews and approves the test case descriptions.
6. **Test files**: a new `test-writer` writes the test files from the list, plus a stub with the planned signature that throws `not implemented`, so `pnpm typecheck` passes. Red means every new test fails and none fails for another reason (import, syntax, helper).
7. **Test review**: a new `reviewer` reviews the test files; the test author applies the fixes; commit `test(...)` with the tests and the stub.
8. **Implement**: a new `implementer` implements; a new `reviewer` and a new `security-reviewer` review the code; the implementer applies the fixes until both reviews are clean and all Definition of Done checks in `CLAUDE.md` are green.
9. **Commit**: `feat(...)`, then `refactor(...)` if the review led to one.

The commits in steps 7 and 9 need no extra approval. Push and merge still do.

The run is done when step 9 is committed and every Definition of Done check passes. Report the commits, the check results and what still needs the user (push, PR).

## Branches

`<type>/<issue#>-<slug>`, e.g. `chore/1-monorepo-skeleton`, `docs/2-claude-md`.

## Commits

Format: `type(scope): summary (#issue)`

- `type` is one of: `feat`, `fix`, `docs`, `test`, `refactor`, `chore`, `ci`.
- `scope` is required (e.g. `repo`, `claude`, `core`, `session-reader`, `grader`).
- The title is at most 72 characters and has exactly one issue number.
- Example: `chore(repo): pnpm monorepo skeleton with lint, format and test tooling (#1)`
- TDD order for feature work: `test(...)` with failing tests → `feat(...)` with the minimum implementation → `refactor(...)`. Fixing a wrong test is its own `test(...)` commit.

## Staging

- Stage files by name. Never `git add -A` or `git add .`.
- Check what's staged before committing: `git diff --cached --stat`.

## Benchmark

- `pnpm benchmark` runs only when the user asks for it. Neither CI nor an agent starts it on its own: it calls the model, and a full run costs about 13% of a 5-hour limit.
- When a change can alter Evaluation Results (the Session Reader, the Grader code, the Grader prompts or schemas, or the Grader model), tell the user and let them decide whether to run it.
- After a run, put its summary in the PR's Checks section and compare its per-label table with the last PR summary that has one. A gap of a few labels is noise; do not repeat runs to average it out.
- Never change a label in `packages/benchmark/set/expected.json` to match a run. A wrong label is fixed in its own `test(benchmark)` commit that gives the reason.
- Details: `docs/tech/benchmark.md`.

## Pull requests

PRs target `main`. Claude reviews a PR when it is opened or marked ready for review (`.github/workflows/claude-review.yml`), not on every push; to review again after fixes, convert it to a draft and mark it ready. The body uses these sections:

```md
## Summary

What changed and why.

## Commits

One line per commit.

## Checks

format:check, lint, typecheck, test:unit (coverage), web build, pnpm audit, security checklist, benchmark (when the user ran it).

## Out of scope

What this PR deliberately does not do.

## AI Disclosure

- Tool: e.g. Claude Code (model)
- Approx. % AI-generated:
- Human review: what was reviewed and changed by hand

Closes #N (or: Part of #N)
```

## Merging

Merge with a merge commit (no squash, no rebase), so the test → feat → refactor history survives. A merge to `main` deploys production (`docs/dev/deploy.md`).
