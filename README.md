# Skill Scope

Skill Scope shows how your **Skills**, **Subagents** and **Rule Files** (down to each instruction in a `CLAUDE.md` or `AGENTS.md`) perform in your _real_ coding-agent Sessions: whether a Skill is used when it should be, which rules never come into play, and which ones the agent keeps breaking. Grading runs on your machine, and raw Sessions and code never leave it.

Terms such as Session, Grader and Evaluation Result are defined in [GLOSSARY.md](GLOSSARY.md); the product requirements are in [docs/prd.md](docs/prd.md).

## Status

| Works today                                                                                                                                                                                            | Planned                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `skill-scope grade` reads recent Claude Code Sessions, grades them with a model and stores the Evaluation Results in a local SQLite store                                                              |                                                                                                               |
| `skill-scope report` prints the Evaluation Results as Markdown                                                                                                                                         |                                                                                                               |
| The web UI (Next.js) shows the Evaluation Results per Skill, Subagent and Rule File, over the server API with real accounts (a mock API with test accounts under `USE_MOCK=1` for local development)   | Grading Sessions of more agents (an Antigravity Session Reader exists; the CLI reads only Claude Code so far) |
| `npm install -g <release tarball>` installs the `skill-scope` command                                                                                                                                  |                                                                                                               |
| `skill-scope connect` and `skill-scope daemon` grade when you start grading from the web page and upload the results                                                                                   |                                                                                                               |
| The public server runs at https://skill-scope.94.72.126.118.sslip.io, deployed on every merge to `main`, with one shared preview of the latest pull request ([docs/dev/deploy.md](docs/dev/deploy.md)) |                                                                                                               |

## Quick start

Needs Node 22.22.2 or later and the [Claude Code](https://docs.claude.com/en/docs/claude-code) CLI. Linux and macOS only; Windows and Alpine (BusyBox `env`) are not supported.

```sh
npm install -g https://github.com/yike2/skill-scope/releases/download/v0.1.0/skill-scope-0.1.0.tgz
skill-scope grade --model sonnet   # grades recent Sessions into ~/.skill-scope/skill-scope.db; calls the model
skill-scope report                 # prints the Evaluation Results as Markdown
```

To grade when you start it from the web page, connect the machine, then keep the daemon running:

```sh
skill-scope connect --server https://skill-scope.94.72.126.118.sslip.io   # or your own server's URL; authorize this machine in the browser it opens
skill-scope daemon
```

On a machine with no browser, create a token on the Runtimes page and run `skill-scope connect --server <url> --with-token`, pasting the token when it asks for it.

To check the download first, get the `.tgz` and its `.sha256` from the [Release](https://github.com/yike2/skill-scope/releases/tag/v0.1.0), then:

```sh
sha256sum -c skill-scope-0.1.0.tgz.sha256   # on macOS: shasum -a 256 -c skill-scope-0.1.0.tgz.sha256
npm install -g ./skill-scope-0.1.0.tgz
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

Requires Node 22 (`.nvmrc`), pnpm 9.15.9 and [Gitleaks](https://github.com/gitleaks/gitleaks#installing) (the pre-commit hook scans for secrets).

```sh
pnpm install
pnpm skill-scope grade --model sonnet   # the CLI from source
pnpm skill-scope report
pnpm --filter @skill-scope/web dev      # web UI at http://localhost:3000 (mock API)
pnpm --filter @skill-scope/web dev:server   # against the real server; needs DATABASE_URL and AUTH_SECRET (openssl rand -base64 32)
```

Every command, including tests, lint and the E2E tests, is listed in [CLAUDE.md](CLAUDE.md#commands).

Changes follow the feature workflow in [.claude/skills/feature/SKILL.md](.claude/skills/feature/SKILL.md): one GitHub issue per change, strict TDD (failing tests committed before the implementation), subagent reviews and a pull request reviewed by Claude in CI. Security rules and the review checklist are in [docs/dev/security.md](docs/dev/security.md).
