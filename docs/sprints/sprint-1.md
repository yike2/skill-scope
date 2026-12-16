# Sprint 1

**Dates:** Nov 18 – Dec 8, 2026 (milestone [Sprint 1](https://github.com/yike2/skill-scope/milestone/1))
**Team:** yike2, Zhimin Gan

## Planning

### Goal

Grade a developer's real Claude Code Sessions end to end from the command line: read the Session logs, grade how Skills, Subagents and Rule Items were used, store the Evaluation Results locally and print a report. Build it on a shared Claude Code setup and a CI pipeline from day one.

### Order of work

The order follows the dependencies between the parts:

1. CLAUDE.md, Claude Code setup and CI/CD
2. Session Readers (adapters), Grader and report
3. CLI and local store
4. Benchmark

### Split

- **yike2:** monorepo, CLAUDE.md, CI pipeline, CLI and local store
- **Zhimin Gan:** Session Readers, Rule Items, core pipeline, Grader, report, benchmark, Claude review in CI

### Issues

The owner of each issue is the author of the pull request that closed it.

**1. Claude Code setup and CI/CD**

| #   | Issue                                                              | Owner      | Estimate |
| --- | ------------------------------------------------------------------ | ---------- | -------- |
| #1  | pnpm monorepo skeleton with lint, format and test tooling          | yike2      | 3 points |
| #2  | CLAUDE.md and Claude Code project settings                         | yike2      | 3 points |
| #3  | Initial CI pipeline for lint, typecheck, test and audit            | yike2      | 2 points |
| #14 | Override cross-spawn to fix high and critical audit findings       | Zhimin Gan | —        |
| #38 | Shared Claude Code setup for the team                              | Zhimin Gan | —        |
| #48 | Import .ts files directly, drop the resolve hooks                  | Zhimin Gan | —        |
| #66 | Claude code review on every pull request                           | Zhimin Gan | 1 point  |
| #68 | Claude review posts no comments                                    | Zhimin Gan | —        |
| #70 | Pick the latest stable dependency version instead of two weeks old | Zhimin Gan | —        |
| #71 | Claude review only when a pull request opens or is marked ready    | Zhimin Gan | —        |

**2. Session Readers, Grader and report**

| #   | Issue                                                                    | Owner      | Estimate |
| --- | ------------------------------------------------------------------------ | ---------- | -------- |
| #8  | Claude Code and Antigravity Session Readers that parse one Session       | Zhimin Gan | 5 points |
| #9  | Local Grader producing Evaluation Results                                | Zhimin Gan | 5 points |
| #10 | Show Evaluation Results per Skill, Subagent and Rule File                | Zhimin Gan | 3 points |
| #12 | Split Rule Files into Rule Items                                         | Zhimin Gan | 3 points |
| #13 | Pipeline that runs selection → Session Reader → Grader → storage adapter | Zhimin Gan | 3 points |
| #16 | Select the Sessions to grade from the listed logs                        | Zhimin Gan | 3 points |
| #19 | List local Claude Code Session logs                                      | Zhimin Gan | 1 point  |
| #28 | Match Skill bodies to their own call when Skills are called in parallel  | Zhimin Gan | —        |
| #30 | Grade Sessions from their logs by hand, with no Session-start hook       | Zhimin Gan | 1 point  |
| #46 | The Session Reader gives each listed Session's id                        | Zhimin Gan | 1 point  |

**3. CLI and local store**

| #   | Issue                                                 | Owner | Estimate                  |
| --- | ----------------------------------------------------- | ----- | ------------------------- |
| #40 | CLI and local store (parent issue)                    | yike2 | 9 points (sum of #41–#44) |
| #41 | Design docs for the local store and the CLI           | yike2 | 1 point                   |
| #42 | SQLite storage adapter                                | yike2 | 3 points                  |
| #43 | grade command                                         | yike2 | 3 points                  |
| #44 | report command                                        | yike2 | 2 points                  |
| #53 | Strip terminal control characters from printed output | yike2 | 1 point                   |

**4. Benchmark**

| #   | Issue                                               | Owner      | Estimate |
| --- | --------------------------------------------------- | ---------- | -------- |
| #11 | Measure Grader accuracy, time and spend on Sessions | Zhimin Gan | 3 points |

## Standups

Async standups are posted in [GitHub Discussions](https://github.com/yike2/skill-scope/discussions).

## Retrospective

### yike2 on Zhimin Gan

**What went well**

- **The grading core was ready to build on.** The Session Readers for Claude Code and Antigravity (#8), the Grader (#9), the report (#10) and the core pipeline (#13) gave my CLI and local store a clear storage adapter interface to plug into.
- **Numbers instead of guesses.** The benchmark (#11) measured the Grader's accuracy, time and spend on real and deliberately bad Sessions.
- **Claude review on every pull request.** The review workflow (#66) gave both of us a C.L.E.A.R. review on each PR, and the follow-ups (#68, #71) fixed it quickly when it posted nothing or ran too often.
- **Kept CI green.** The cross-spawn override (#14) cleared a high-severity audit finding that blocked CI.
- **Simpler design.** The PRD change in #30 (grade from logs, no Session-start hook) removed a whole piece of setup for users.

**What could be better**

- **Estimates and assignees.** Several issues (#14, #28, #38, #48, #68, #70, #71) had no estimate or assignee, so the plan was hard to track.

**Suggestions for Sprint 2**

- Add an assignee and an estimate to every issue when it is created.

### Zhimin Gan on yike2

**What went well**

- **A solid start for both of us.** The monorepo skeleton (#1), CLAUDE.md and the shared Claude Code settings (#2), and the first CI pipeline (#3) were in place on day one, so every later change had lint, typecheck, tests and audit from the start.
- **The local side of grading.** The SQLite storage adapter (#42), the `grade` and `report` commands (#43, #44) and their design docs (#41) turned my grading core into something a user can actually run.
- **Security in the CLI.** Stripping terminal control characters from printed output (#53) closed a terminal-injection risk early.

**What could be better**

- **Large pull requests.** The store and CLI changes (#41–#44) came as large pull requests, which made them harder to review together.

**Suggestions for Sprint 2**

- Split work into smaller pull requests.
