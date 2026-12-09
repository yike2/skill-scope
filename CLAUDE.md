# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Context imports

- @docs/prd.md: product requirements, user stories, scope and what is out of scope.
- @GLOSSARY.md: the project's terms. Use them, and avoid the alternatives it lists ("Session" not
  "transcript", "Grader" not "judge", "Evaluation Result" not "score").
- @docs/dev/security.md: OWASP Top 10:2025 as it applies to Skill Scope, plus the review checklist.

Skill Scope evaluates how **Skills**, **Subagents** and **Rule Files** (down to each instruction in them) perform in _real_ coding-agent Sessions. The repo is at an early stage: the tooling skeleton, a placeholder `packages/core`, `packages/session-reader`, `packages/grader`, `packages/report`, `packages/store`, `packages/cli` and `packages/benchmark` exist.

## Core principles: KISS and YAGNI

These come first. When another rule or a skill pulls toward more, they win.

- **KISS**: choose the simplest design that meets the current task. Plain functions and data over
  classes, layers and patterns; one obvious way over a configurable one.
- **YAGNI**: build only what the current task and its tests require. Add options, extension
  points, abstractions and generalisations (other agents, the daemon, the server) only when a task
  asks for them.
- In review, code the task does not need is a finding, and removing it is the fix.

## Architecture decisions

- **Two run modes.**
  - **Local mode**: the user starts grading manually through the CLI. The CLI calls the `packages/core` pipeline; results stay in the local store; no background process.
  - **Runtime connected mode**: Local mode plus a background Runtime daemon. The user creates a Runtime token on the web page and gives it to the CLI; the daemon keeps a WebSocket to the server. The user can also start a grading run from the web page: the server sends it to the daemon, which grades locally and then uploads every result in the local store it has not uploaded yet.
- **One user, no teams.** The only user is the Skill author, who registers with an email and a password. Each user sees only the Evaluation Results their own Runtimes uploaded.
- **Grading is local.** The Grader runs on the user's machine with the user's own model key.
- **Raw Sessions never leave the machine.** The server receives only Evaluation Results and
  excerpts the user explicitly approved. Never design a code path that uploads raw Session
  content, code or model keys.
- **Grading is started by hand**, from the CLI or from the web page; starting it is the user's consent. The daemon never starts grading on its own. There is no user picking of Sessions and no automatic pick-up of finished Sessions. Each run selects local Sessions newest first, skips Sessions older than N days, Sessions whose log changed in the last K minutes and Sessions already graded, and grades at most M (defaults 7 days, 30 minutes, 20; all configurable). Each Session is graded once, as a whole.
- **Skill Scope provides the pipeline; the CLI calls it.** `packages/core` runs Session selection → Session Reader → Grader → storage adapter. The storage adapter interface (has this Session been graded; save its Evaluation Results, which marks it graded) keeps every Session id graded at most once. Skill Scope defines the interface and an in-memory version for tests; the real storage and the CLI are built separately.
- **Agents:** Claude Code and Antigravity for now; the PRD lists the longer-term batch. Other
  agents plug in later as another plain Session Reader function returning the same `Session`
  shape (`docs/tech/session-reader.md`), so keep agent-specific parsing inside that agent's
  Session Reader.
- Agent log formats are not stable public interfaces; treat parsing as fallible and test Session Readers against real logs.

## Tech stack

Current:

- TypeScript (strict, `NodeNext` modules), Node 22 (`.nvmrc`)
- pnpm 9.15.9 workspace over `packages/*` and `apps/*` (pinned via `packageManager`)
- Vitest with v8 coverage, ESLint (flat config), Prettier
- Local store: SQLite through Node's built-in `node:sqlite` (`packages/store`)
- CLI: the `skill-scope` command (`packages/cli`), run by Node from TypeScript source through the root `skill-scope` script

Planned (not created yet; don't scaffold unless the task asks):

- Packages: daemon
- `apps/web`: one Next.js app with the server and web UI, Postgres, email + password accounts (`docs/tech/web.md`)
- Deployment: the partner's VPS with Docker Compose + Caddy

## Commands

```sh
pnpm install
pnpm format:check        # prettier --check .   (pnpm format to write)
pnpm lint                # eslint . (flat config)
pnpm typecheck           # pnpm -r typecheck → tsc --noEmit in each package
pnpm test:unit           # vitest run --coverage, from the root
pnpm audit --audit-level high
pnpm benchmark           # Grader benchmark over packages/benchmark/set; calls the model, only when the user asks
pnpm fixtures-db         # builds .mcp-fixtures.db from the Session Reader fixtures for the fixtures-db MCP server
pnpm skill-scope grade --model sonnet   # grades recent Sessions into ~/.skill-scope/skill-scope.db; calls the model
pnpm skill-scope report                 # prints the Evaluation Results in ~/.skill-scope/skill-scope.db as Markdown
pnpm skill-scope --help                 # usage of the skill-scope command

pnpm exec vitest run packages/core/src/select-sessions.test.ts   # single file
pnpm exec vitest run -t "SEL-01"                                 # single test by name
```

There is no build step: packages export their TypeScript source directly
(`"exports": { ".": "./src/index.ts" }`) and each package only has a `typecheck` script.

## Coding conventions

- Relative imports name the `.ts` file (`./x.ts`), so Node runs the source with no build step or
  loader; type-only imports must use `import type` (`verbatimModuleSyntax`).
- `noUncheckedIndexedAccess` is on: indexed reads are `T | undefined`, so handle the undefined case.
- New packages: name `@skill-scope/<name>`, `"type": "module"`, `"private": true`, a
  `tsconfig.json` extending `../../tsconfig.base.json`, and a `typecheck` script so
  `pnpm -r typecheck` picks it up.
- Tests live next to source as `src/**/*.test.ts`; Vitest runs once from the root
  `vitest.config.ts`.
- Dependencies are pinned to exact versions (no `^`/`~`); all dev tooling lives in the root
  `devDependencies`. When adding or bumping one, check `pnpm view <pkg> time --json` and pick a
  version released more than two weeks ago. Check peer ranges: TypeScript is held at 6.0.x
  because typescript-eslint 8.72.1 requires `<6.1.0`.
- Prettier: single quotes, print width 100.

## Testing strategy

- **Strict TDD.** Commit the failing tests first, then the minimum implementation that makes them
  pass, then refactor. The history should read `test(...)` → `feat(...)` → `refactor(...)`.
- Unit and integration tests with Vitest. Playwright E2E for `apps/web` later.
- Coverage minimum is 70% for lines, functions, branches and statements, enforced in
  `vitest.config.ts`; `pnpm test:unit` fails below it.
- **Never change a test to make it pass.** If a test is wrong, fixing it is its own `test(...)`
  commit with the reason in the message.
- Test data must include items that should be filtered out, not only the happy path: e.g. Sessions that are too old, already graded or changed too recently, Skills that were never relevant, instructions in a Rule File that don't apply, malformed log lines, excerpts the user did not approve.

## Feature workflow

Load the `feature` skill (`.claude/skills/feature/SKILL.md`) before building a feature, fixing a bug, creating a branch, committing, opening a PR or merging. It is the only source for the workflow, branch names, commit format, staging, PR body and merging. Users start it with `/feature <issue#>`.

## Do's and don'ts

Do:

- Show a plan and wait for approval before editing files.
- List unclear points as open questions instead of inventing answers.
- Keep changes scoped to the task and the files it names.
- Use the glossary terms in code, comments, docs and commit messages.

Don't:

- Read or print `.env` files, tokens, model keys or other secrets.
- Work around the permission rules in `.claude/settings.json` (shared; personal overrides go in
  the git-ignored `.claude/settings.local.json`).
- Commit, push or merge without explicit approval (except the Feature workflow commits).
- Edit `docs/` or `GLOSSARY.md` unless the task is about them. `docs/`, `GLOSSARY.md` and
  `pnpm-lock.yaml` are excluded from Prettier and ESLint on purpose: never reformat them.
- Scaffold planned packages or add deployment config unprompted.
- Write anything in the repo in a language other than English.

## Definition of Done

- [ ] `pnpm format:check`, `pnpm lint`, `pnpm typecheck` and `pnpm test:unit` pass
- [ ] Coverage is at least 70%
- [ ] `pnpm audit` reports no high or critical issues
- [ ] The checklist in `docs/dev/security.md` has been reviewed for the change
- [ ] If the change can alter Evaluation Results, the user was told so and decided whether to run `pnpm benchmark` (`.claude/skills/feature/SKILL.md`)
- [ ] Every doc that describes the change is updated and matches the code (Keeping docs in sync)
- [ ] CI is green (`.github/workflows/ci.yml`)

## Keeping docs in sync

- **One home per fact.** Each rule, decision, term and design lives in one file: product scope and user stories in `docs/prd.md`, terms in `GLOSSARY.md`, repo-wide rules and architecture decisions in this file, how changes are made in `.claude/skills/feature/SKILL.md`, security in `docs/dev/security.md`, a module's design in `docs/tech/<module>.md`. Other files link to that home instead of restating it.
- **Every affected doc in the same change.** A change to code, a decision or a doc updates every file that describes it in the same branch: the docs above, the diagrams in `docs/archify/`, and the agents and skills in `.claude/`. Search for the old wording before you finish.
- **Design docs match the code.** `docs/tech/<module>.md` describes the code as it is on the branch: its functions, types, rules and test plan. When the two disagree, fix whichever is wrong in the same change; never leave a known gap for later.
- **Edit in place.** Rewrite the text that is out of date. No errata, changelog or "was X, now Y" notes.
- The Stop hook `.claude/hooks/docs-sync-check.mjs` asks for this check once whenever the working tree has changes it has not seen yet. Answer it by checking the docs, not by restating the rule.

## Docs

- `docs/explore/`: research and per-tool source analyses of existing evaluation tools
  (`docs/explore/tools/README.md` is the index).
- `docs/archify/`: architecture diagrams following `docs/archify/rule.md` (one stable folder per
  diagram, edit `candidate.json` and re-finalize in place, `meta.locale: "en"`,
  `visual_preset: "editorial"`, run `default-light.py` after every finalize; `index.*.json`
  receipts are git-ignored).
- `docs/tech/`: one design doc per module, written from `docs/tech/TEMPLATE.md`.
