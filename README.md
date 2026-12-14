# Skill Scope

Skill Scope shows how your **Skills**, **Subagents** and **Rule Files** (down to each instruction in a `CLAUDE.md` or `AGENTS.md`) perform in your _real_ coding-agent Sessions: whether a Skill is used when it should be, which rules never come into play, and which ones the agent keeps breaking. Grading runs on your machine, and raw Sessions and code never leave it.

Terms such as Session, Grader and Evaluation Result are defined in [GLOSSARY.md](GLOSSARY.md); the product requirements are in [docs/prd.md](docs/prd.md).

## Status

| Works today                                                                                                                               | Planned                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `skill-scope grade` reads recent Claude Code Sessions, grades them with a model and stores the Evaluation Results in a local SQLite store | The Runtime daemon, which grades when you start it from the web page and uploads the results                                  |
| `skill-scope report` prints the Evaluation Results as Markdown                                                                            | The server API over Postgres with real accounts (#74)                                                                         |
| The web UI (Next.js) shows the Evaluation Results per Skill, Subagent and Rule File, over a mock API with test accounts                   | Deployment, and grading Sessions of more agents (an Antigravity Session Reader exists; the CLI reads only Claude Code so far) |

## Quick start

Requires Node 22 (`.nvmrc`), pnpm 9.15.9 and [Gitleaks](https://github.com/gitleaks/gitleaks#installing) (the pre-commit hook scans for secrets).

```sh
pnpm install
pnpm skill-scope grade --model sonnet   # grades recent Sessions into ~/.skill-scope/skill-scope.db; calls the model
pnpm skill-scope report                 # prints the Evaluation Results as Markdown
pnpm --filter @skill-scope/web dev      # web UI at http://localhost:3000 (mock API)
```

Every command, including tests, lint and the E2E tests, is listed in [CLAUDE.md](CLAUDE.md#commands).

## Architecture

```mermaid
flowchart LR
  author([Skill author])

  subgraph machine [User machine]
    agent[Coding agent] -->|writes| logs[(Session logs)]
    cli[skill-scope CLI] -->|grade by hand| reader[Session Reader]
    daemon[Runtime daemon]:::planned -.->|grade, started on the web| reader
    logs -->|reads| reader
    reader -->|Session| grader[Grader]
    grader -->|results| lstore[(Local store, SQLite)]
    lstore -.->|not yet uploaded| daemon
  end

  model[Model provider]
  grader <-->|prompt / response| model

  subgraph server [Server]
    webui[Web UI] <-->|API| api[Server API]:::planned
    api -.-> rstore[(Results store, Postgres)]:::planned
  end

  author -->|grade, report| cli
  author -->|uses| agent
  author -->|view, start grading| webui
  daemon <-.->|WebSocket: start run, upload| api

  classDef planned stroke-dasharray: 4 4
```

Dashed parts are planned. Only Evaluation Results and excerpts the user approved ever reach the server. The full diagram is [docs/archify/skill-scope-architecture](docs/archify/skill-scope-architecture/index.html), and each module's design is in [docs/tech/](docs/tech/).

## Repository

| Path                      | Contents                                              |
| ------------------------- | ----------------------------------------------------- |
| `packages/core`           | Session selection and the grading run                 |
| `packages/session-reader` | Reads each agent's Session logs into one shared shape |
| `packages/grader`         | Grades a Session with the model                       |
| `packages/store`          | Local SQLite store                                    |
| `packages/report`         | Builds the report from stored Evaluation Results      |
| `packages/cli`            | The `skill-scope` command                             |
| `packages/benchmark`      | Grader benchmark over an anonymized Session set       |
| `apps/web`                | Web UI and server (Next.js)                           |

## Development

Changes follow the feature workflow in [.claude/skills/feature/SKILL.md](.claude/skills/feature/SKILL.md): one GitHub issue per change, strict TDD (failing tests committed before the implementation), subagent reviews and a pull request reviewed by Claude in CI. Security rules and the review checklist are in [docs/dev/security.md](docs/dev/security.md).
