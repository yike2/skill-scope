# Skill Scope

Skill Scope shows how your **Skills**, **Subagents** and **Rule Files** (down to each instruction in a `CLAUDE.md` or `AGENTS.md`) perform in your _real_ coding-agent Sessions: whether a Skill is used when it should be, which rules never come into play, and which ones the agent keeps breaking. Grading runs on your machine through your own Claude Code; raw Sessions and code never go to the Skill Scope server.

Terms such as Session, Grader and Evaluation Result are defined in [GLOSSARY.md](GLOSSARY.md); the product requirements are in [docs/prd.md](docs/prd.md).

Demo video (8 min) and Claude Code usage evidence: [deliverables/README.md](deliverables/README.md).

## Status

| Works today                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `skill-scope grade` reads recent Claude Code Sessions, grades them with a model and stores the Evaluation Results in a local SQLite store                                                              |
| `skill-scope report` prints the Evaluation Results as Markdown                                                                                                                                         |
| The web UI (Next.js) shows the Evaluation Results per Skill, Subagent and Rule File, over the server API with real accounts (a mock API with test accounts under `USE_MOCK=1` for local development)   |
| `npm install -g <release tarball>` installs the `skill-scope` command                                                                                                                                  |
| `skill-scope connect` and `skill-scope daemon` grade when you start grading from the web page and upload the results                                                                                   |
| The public server runs at https://skill-scope.94.72.126.118.sslip.io, deployed on every merge to `main`, with one shared preview of the latest pull request ([docs/dev/deploy.md](docs/dev/deploy.md)) |

## Quick start

The full user docs (install, connect, grade, the web UI, the CLI reference, labels, privacy) are at https://skill-scope.94.72.126.118.sslip.io/docs.

Needs Node 22.22.2 or later and the [Claude Code](https://docs.claude.com/en/docs/claude-code) CLI. Linux and macOS only; Windows and Alpine (BusyBox `env`) are not supported.

```sh
npm install -g https://github.com/yike2/skill-scope/releases/download/v0.2.0/skill-scope-0.2.0.tgz
skill-scope grade                  # grades recent Sessions into ~/.skill-scope/skill-scope.db; haiku by default; calls the model. Without --model, each run first makes one small check call (two if haiku is refused), not counted in the estimated cost.
skill-scope report                 # prints the Evaluation Results as Markdown
```

To grade when you start it from the web page, connect the machine, then keep the daemon running:

```sh
skill-scope connect --server https://skill-scope.94.72.126.118.sslip.io   # or your own server's URL; authorize this machine in the browser it opens
skill-scope daemon
```

On a machine with no browser, create a token on the Runtimes page and run `skill-scope connect --server <url> --with-token`, pasting the token when it asks for it.

To check the download first, get the `.tgz` and its `.sha256` from the [Release](https://github.com/yike2/skill-scope/releases/tag/v0.2.0), then:

```sh
sha256sum -c skill-scope-0.2.0.tgz.sha256   # on macOS: shasum -a 256 -c skill-scope-0.2.0.tgz.sha256
npm install -g ./skill-scope-0.2.0.tgz
```

To upgrade, run the install command of the new Release; do not use `npm update -g` (the npm registry's `skill-scope` package is not this one).

## Architecture

```mermaid
flowchart LR
  author([Skill author])

  subgraph machine [User machine]
    agent[Coding agent] -->|writes| logs[(Session logs)]
    cli[skill-scope CLI] -->|grade by hand| reader[Session Reader]
    daemon[Runtime daemon] -->|grade, started on the web| reader
    logs -->|reads| reader
    reader -->|Session| grader[Grader]
    grader -->|results| lstore[(Local store, SQLite)]
    lstore -->|not yet uploaded| daemon
  end

  model[Model provider]
  grader <-->|prompt / response| model

  subgraph server [Server]
    webui[Web UI] <-->|API| api[Server API]
    api --> rstore[(Results store, Postgres)]
  end

  author -->|grade, report| cli
  author -->|uses| agent
  author -->|view, start grading| webui
  daemon <-->|WebSocket: start run, upload| api
```

Only Evaluation Results and excerpts the user approved ever reach the server. The full diagram is [docs/archify/skill-scope-architecture](docs/archify/skill-scope-architecture/index.html), and each module's design is in [docs/tech/](docs/tech/).

## Repository

| Path | Contents |
| ------------------------- |
| `packages/core` | Session selection and the grading run |
| `packages/session-reader` | Reads each agent's Session logs into one shared shape |
| `packages/grader` | Grades a Session with the model |
| `packages/store` | Local SQLite store |
| `packages/report` | Builds the report from stored Evaluation Results |
| `packages/cli` | The `skill-scope` command |
| `packages/benchmark` | Grader benchmark over an anonymized Session set |
| `apps/web` | Web UI and server (Next.js) |
| `deliverables` | Demo video link and Claude Code usage evidence |

## Development

Requires Node 22 (`.nvmrc`), pnpm 9.15.9 and [Gitleaks](https://github.com/gitleaks/gitleaks#installing) (the pre-commit hook scans for secrets).

```sh
pnpm install
pnpm skill-scope grade                  # the CLI from source
pnpm skill-scope report
pnpm --filter @skill-scope/web dev      # web UI at http://localhost:3000 (mock API)
pnpm --filter @skill-scope/web dev:server   # against the real server; needs DATABASE_URL and AUTH_SECRET (openssl rand -base64 32)
```

Every command, including tests, lint and the E2E tests, is listed in [CLAUDE.md](CLAUDE.md#commands).

Changes follow the feature workflow in [.claude/skills/feature/SKILL.md](.claude/skills/feature/SKILL.md): one GitHub issue per change, strict TDD (failing tests committed before the implementation), subagent reviews and a pull request reviewed by Claude in CI. Security rules and the review checklist are in [docs/dev/security.md](docs/dev/security.md).

Sprint planning, retrospectives and the link to our async standups are in [docs/sprints/](docs/sprints/).

## Testing

- **Unit and integration tests:** Vitest, run with `pnpm test:unit`, which also writes the coverage report. CLAUDE.md sets a 70% floor; CI on `main` measured about 95% of lines and 92% of branches on Dec 15, 2026. The server's integration tests need the test database (`pnpm --filter @skill-scope/web test-db`); see [CLAUDE.md](CLAUDE.md#commands).
- **End-to-end tests:** Playwright in Chromium, run with `pnpm --filter @skill-scope/web e2e`, and in CI on every pull request.
- **Property-based tests:** fast-check, in the `*.property.test.ts` files: the upload allowlist, CLI arguments, grading, masking and the copy prompt.
- **Mutation testing:** Stryker, run with `pnpm mutation`, on the main flow's pure logic (the files listed in [stryker.config.json](stryker.config.json)).

Features are built test-first: the failing tests are committed before the implementation, then a refactor commit.

## Claude Code setup

This repository is built with Claude Code, and its setup is shared in the repository:

- **Project memory:** [CLAUDE.md](CLAUDE.md) holds the stack, conventions, architecture decisions, testing strategy and OWASP notes, and `@imports` the product requirements and security docs.
- **Skills** in [.claude/skills/](.claude/skills/): `feature` (the issue → TDD → pull request workflow), `web-design` (how the web app's pages are built with shadcn, Tailwind and the app's tokens) and `lucian-uxui` (design ideas from the Lucian UX/UI Prompt library, used only together with `web-design`).
- **Hooks** in [.claude/settings.json](.claude/settings.json): a PostToolUse hook lints every edited file, and a Stop hook checks that docs stay in sync with the change.
- **MCP servers** in [.mcp.json](.mcp.json): `fixtures-db`, a SQLite database built from the Session Reader test fixtures (`pnpm fixtures-db`; no real Session is read), and `playwright`, for checking pages in a browser.
- **Subagents** in [.claude/agents/](.claude/agents/): planner, test-writer, implementer, reviewer and security-reviewer, which the `feature` skill uses to drive each change.
- **Review in CI:** Claude reviews every pull request with the C.L.E.A.R. framework, and the feature workflow requires an AI disclosure in every pull request.
