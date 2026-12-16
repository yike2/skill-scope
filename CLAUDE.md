# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Context imports

- @docs/prd.md: product requirements, user stories, constraints (run modes, where grading runs, what may leave the machine, when grading starts), scope and what is out of scope.
- @GLOSSARY.md: the project's terms. Use them, and avoid the alternatives it lists ("Session" not
  "transcript", "Grader" not "judge", "Evaluation Result" not "score").
- @docs/dev/security.md: OWASP Top 10:2025 as it applies to Skill Scope, plus the review checklist.

Skill Scope evaluates how **Skills**, **Subagents** and **Rule Files** (down to each instruction in them) perform in _real_ coding-agent Sessions.

## Core principles: KISS and YAGNI

These come first. When another rule or a skill pulls toward more, they win.

- **KISS**: choose the simplest design that meets the current task. Plain functions and data over
  classes, layers and patterns; one obvious way over a configurable one.
- **YAGNI**: build only what the current task and its tests require. Add options, extension
  points, abstractions and generalisations (other agents, the daemon, the server) only when a task
  asks for them.
- In review, code the task does not need is a finding, and removing it is the fix.

## Tech stack

- TypeScript (strict, `NodeNext` modules), Node 22 (`.nvmrc`)
- pnpm 9.15.9 workspace over `packages/*` and `apps/*` (pinned via `packageManager`)
- Vitest with v8 coverage (React Testing Library in jsdom for components), ESLint (flat config), Prettier
- Local store: SQLite through Node's built-in `node:sqlite` (`packages/store`)
- Server store: Postgres through `pg`, with SQL migrations run by `node-pg-migrate` (`apps/web/migrations/`)
- CLI: the `skill-scope` command (`packages/cli`), run by Node from TypeScript source through the root `skill-scope` script
- Web: Next.js 16 with React 19, shadcn components and Tailwind 4 (`apps/web`, `docs/tech/web.md`); Playwright E2E in Chromium
- Runtime WebSocket: `ws` in `apps/web/server.ts`, the custom Node server around Next.js (`docs/tech/web.md` 3.2, 4.1)
- Deployment: the `apps/web` Docker image with Docker Compose on a VPS behind the server's Caddy edge proxy, from GitHub Actions (`docs/dev/deploy.md`)

## Commands

```sh
pnpm install             # also points git at .githooks/ (Gitleaks pre-commit); install gitleaks first: https://github.com/gitleaks/gitleaks#installing
pnpm format:check        # prettier --check .   (pnpm format to write)
pnpm lint                # eslint . (flat config)
pnpm typecheck           # pnpm -r typecheck → tsc --noEmit in each package
pnpm test:unit           # vitest run --coverage, from the root
pnpm audit --audit-level high
pnpm benchmark           # Grader benchmark over packages/benchmark/set; calls the model, only when the user asks
pnpm mutation            # Stryker mutation testing of the main flow's pure logic (stryker.config.json); local only, not CI
pnpm fixtures-db         # builds .mcp-fixtures.db from the Session Reader fixtures for the fixtures-db MCP server
pnpm skill-scope grade                  # grades recent Sessions into ~/.skill-scope/skill-scope.db; haiku by default; calls the model
pnpm skill-scope report                 # prints the Evaluation Results in ~/.skill-scope/skill-scope.db as Markdown
pnpm skill-scope connect --server <url>  # authorizes this machine in the browser (or reads a token with --with-token or from stdin) and saves it in ~/.skill-scope/config.json
pnpm skill-scope daemon                  # stays connected to the server; grades and uploads when a run is started on the web page; calls the model
pnpm skill-scope --help                 # usage of the skill-scope command
pnpm --filter @skill-scope/web dev     # runs the web UI at http://localhost:3000 over the mock API (USE_MOCK=1, no database)
pnpm --filter @skill-scope/web migrate # applies apps/web/migrations to DATABASE_URL
pnpm --filter @skill-scope/web seed    # writes the test accounts into a DATABASE_URL on this machine, outside production
pnpm --filter @skill-scope/web dev:server  # migrate, seed, then server.ts in dev mode; needs DATABASE_URL and AUTH_SECRET (openssl rand -base64 32)
pnpm --filter @skill-scope/web build   # CI runs this and the E2E below for apps/web
pnpm --filter @skill-scope/web exec node server.ts   # serves the build plus the Runtime WebSocket on PORT (default 3000)
pnpm --filter @skill-scope/web e2e     # Playwright E2E: runs dev:server against TEST_DATABASE_URL (test-db below); first: pnpm --filter @skill-scope/web exec playwright install chromium
pnpm --filter @skill-scope/web test-db # test Postgres (Docker) on 127.0.0.1:55432; then TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/postgres pnpm test:unit

pnpm exec vitest run packages/core/src/select-sessions.test.ts   # single file
pnpm exec vitest run -t "SEL-01"                                 # single test by name
```

There is no build step: packages export their TypeScript source directly
(`"exports": { ".": "./src/index.ts" }`) and each package only has a `typecheck` script. Two
exceptions: Next.js builds `apps/web` (`next build`, also run in CI), and esbuild bundles
`packages/cli` into one file, only for the release tarball (`pnpm build:cli`,
`docs/tech/cli.md` 1.2).

## Coding conventions

- Relative imports name the `.ts` file (`./x.ts`), so Node runs the source with no build step or
  loader; type-only imports must use `import type` (`verbatimModuleSyntax`).
- In `apps/web`, relative imports name the `.ts`/`.tsx` file too. The `@/*` alias is used only by
  the shadcn CLI and the files it generates (added with the command in the `components/ui/` row
  of `docs/tech/web.md` 4.1).
- `noUncheckedIndexedAccess` is on: indexed reads are `T | undefined`, so handle the undefined case.
- New packages: name `@skill-scope/<name>`, `"type": "module"`, `"private": true`, a
  `tsconfig.json` extending `../../tsconfig.base.json`, and a `typecheck` script so
  `pnpm -r typecheck` picks it up.
- Tests live next to source as `src/**/*.test.ts` (`apps/web/components/**/*.test.tsx` for
  components); Vitest runs once from the root `vitest.config.ts`.
- Dependencies are pinned to exact versions (no `^`/`~`). Tooling run across the whole repo
  (TypeScript, ESLint, Prettier, Vitest) lives in the root `devDependencies`; a tool only one
  package uses lives in that package's `devDependencies`. When adding or bumping one, pick the
  latest stable release (no beta, rc or canary; `pnpm view <pkg> dist-tags`) that fits the peer
  ranges of the packages in use: TypeScript is held at 6.0.x because typescript-eslint 8.72.1
  requires `<6.1.0`.
- Prettier: single quotes, print width 100.
- Agent-specific log parsing stays inside that agent's Session Reader, which returns the shared `Session` shape (`docs/tech/session-reader.md`). Agent log formats are not stable public interfaces: treat parsing as fallible and test Session Readers against real logs.

## Testing strategy

- **Strict TDD.** Commit the failing tests first, then the minimum implementation that makes them
  pass, then refactor. The history should read `test(...)` → `feat(...)` → `refactor(...)`.
- Unit, integration and component tests (React Testing Library in jsdom) with Vitest; Playwright E2E for `apps/web` in `apps/web/e2e/`, run in CI and by hand.
- Property tests with fast-check (`*.property.test.ts`) for pure functions where a missed edge case leaks data or breaks output; bound each with `numRuns` (200) so `pnpm test:unit` stays fast.
- To check a page by hand during development, start the web UI first (`pnpm --filter @skill-scope/web dev`), then open it with the `playwright` MCP server in `.mcp.json` (needs `sh`), which reaches any `http` port on `localhost` and `127.0.0.1` only, blocks other origins and saves its snapshots and screenshots in `.playwright-mcp/`. Its browser comes from `pnpm --filter @skill-scope/web exec playwright install chromium`; the first start may download another Chromium build if the revisions differ. It does not replace the E2E.
- Coverage minimum is 70% for lines, functions, branches and statements, enforced in
  `vitest.config.ts`; `pnpm test:unit` fails below it.
- **Never change a test to make it pass.** If a test is wrong, fixing it is its own `test(...)`
  commit with the reason in the message.
- Test data must include items that should be filtered out, not only the happy path: e.g. Sessions that are too old, already graded or changed too recently, Skills that were never relevant, instructions in a Rule File that don't apply, malformed log lines, excerpts the user did not approve.

## Feature workflow

Load the `feature` skill (`.claude/skills/feature/SKILL.md`) before building a feature, fixing a bug, creating a branch, committing, opening a PR or merging. It is the only source for the workflow, branch names, commit format, staging, PR body and merging. Users start it with `/feature <issue#>`.

Load the `web-design` skill (`.claude/skills/web-design/SKILL.md`) before building, restyling or reviewing a page or component in `apps/web`. It holds the UI rules.

Load `lucian-uxui` (`.claude/skills/lucian-uxui/`) only together with `web-design`, whose section 1 says how it may be used.

## Do's and don'ts

Do:

- Show a plan and wait for approval before editing files.
- List unclear points as open questions instead of inventing answers.
- Keep changes scoped to the task and the files it names.
- Use the glossary terms in code, comments, docs and commit messages.

Don't:

- Read or print `.env` files, tokens, model keys or other secrets.
- Skip the Gitleaks pre-commit hook (`git commit --no-verify`); a false positive goes into `.gitleaks.toml` with a reason.
- Work around the permission rules in `.claude/settings.json` (shared; personal overrides go in
  the git-ignored `.claude/settings.local.json`).
- Commit, push or merge without explicit approval (except the Feature workflow commits).
- Edit `docs/` or `GLOSSARY.md` unless the task is about them. `docs/`, `GLOSSARY.md`,
  `pnpm-lock.yaml` and the copied `.claude/skills/lucian-uxui/` are excluded from Prettier and
  ESLint on purpose: never reformat them.
- Scaffold new packages or apps, or add deployment config, unless the task asks.
- Write anything in the repo in a language other than English.

## Definition of Done

- [ ] `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, `pnpm --filter @skill-scope/web build` and `pnpm --filter @skill-scope/web e2e` pass
- [ ] Coverage is at least 70%
- [ ] `pnpm audit` reports no high or critical issues
- [ ] The checklist in `docs/dev/security.md` has been reviewed for the change
- [ ] If the change can alter Evaluation Results, the user was told so and decided whether to run `pnpm benchmark` (`.claude/skills/feature/SKILL.md`)
- [ ] Every doc that describes the change is updated and matches the code (Keeping docs in sync)
- [ ] CI is green (`.github/workflows/ci.yml`)

## Keeping docs in sync

- **One home per fact.** Each rule, decision, term and design lives in one file: product scope, user stories and constraints in `docs/prd.md`, terms in `GLOSSARY.md`, repo-wide rules in this file, how changes are made in `.claude/skills/feature/SKILL.md`, security in `docs/dev/security.md`, a module's design in `docs/tech/<module>.md`. Other files link to that home instead of restating it.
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
- `docs/dev/`: security (`security.md`) and deployment (`deploy.md`).
- `docs/sprints/`: sprint planning and retrospectives, one file per sprint.
