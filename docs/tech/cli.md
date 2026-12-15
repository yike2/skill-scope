# CLI

`@skill-scope/cli` is the `skill-scope` command. `skill-scope grade` starts a grading run over the user's recent Sessions and saves the Grader's output in the local store. `skill-scope report` prints the Evaluation Results from the local store as Markdown. Both run on the user's machine and send nothing over the network; the Grader's model call is the Grader's own (`docs/tech/grader.md`). For Runtime connected mode, `skill-scope connect` saves the server and a Runtime token, got by authorizing the machine in the browser or read from a prompt or stdin, and `skill-scope daemon` talks to the server (`docs/tech/daemon.md`).

## 1. Functional Definition

### 1.1 Responsibilities

| Does | Does not |
| ---- | -------- |
| Parse and check the command and its options (`node:util` `parseArgs`) | Select, read, grade or store Sessions itself (`@skill-scope/core`, `@skill-scope/store`) |
| `grade`: open the SQLite store, take the grading lock, call `runGrading` once with the spending cap, release the lock, print a summary with the estimated cost and, when stderr is a terminal, a progress line with a text bar per report | Let the user pick Sessions, retry or run Sessions in parallel |
| `report`: open the SQLite store (without the grading lock), call `buildReport` and `renderMarkdown` from `@skill-scope/report`, print the Markdown | Compare versions or filter the report |
| `connect`: check the server URL, get a Runtime token by browser authorization or read one, read the upload consent, save them (`docs/tech/daemon.md` 1.2) | Run as a system service, or upload from `grade` (1.7) |
| `daemon`: stay connected to the server, grade and upload on request (`docs/tech/daemon.md`) | |
| Print the version (`--version`) | |
| Return an exit code (1.6) | |

Starting `grade` is the user's consent to grade the selected Sessions (PRD §5).

### 1.2 Package, How It Is Run and How It Is Shipped

- Package `packages/cli`, name `@skill-scope/cli`, private, like the other packages: in the repo it runs from TypeScript source with no build step. For users it is shipped as one bundled file in a tarball (Shipped, below).
- **Runner: Node itself.** Node 22.18 strips types from `.ts` files, and relative imports name the `.ts` file (CLAUDE.md, Coding conventions), so `node` runs `bin.ts` directly: no build step, no loader and no new dependency. The root `benchmark` script runs the same way.
- A root script runs the entry file:

  ```json
  "skill-scope": "node --disable-warning=ExperimentalWarning packages/cli/src/bin.ts"
  ```

  From a clone, the user runs `pnpm skill-scope grade`, `pnpm skill-scope report`, `pnpm skill-scope connect --server <url>` or `pnpm skill-scope daemon`.
- `--disable-warning=ExperimentalWarning` hides the warning that `node:sqlite` prints on Node 22 (`docs/tech/store.md` 1.2), so stderr holds only the CLI's own output. Both the root script and the shebang of the installed command use it. Trade-off: it hides **every** `ExperimentalWarning` in the process, including those of any other experimental Node API the CLI would use. This is accepted for Sprint 1.
- `engines` in the root `package.json` requires Node `>=22.22.2`, where type stripping, `--disable-warning` and unflagged `node:sqlite` are all available, and which `jsdom` 31, used by the web component tests, needs (`^22.22.2`). The CLI does not check the Node version itself; only `engines` covers older versions, as for the benchmark (`docs/tech/benchmark.md` 1.2).

**Shipped**

- The version's one home is `version` in `packages/cli/package.json` (`0.2.0`). `args.ts` imports that file (`with { type: 'json' }`) and exports it as `VERSION`, which `--version` prints; the bundle inlines it.
- `pnpm build:cli` runs `packages/cli/build.mjs [outDir]` (default `packages/cli/dist`, git-ignored; a relative `outDir` resolves against the cwd). With esbuild (a pinned devDependency of `packages/cli`) it bundles `src/bin.ts`, the workspace packages it uses and `ws` into one ESM file for Node 22, not minified and with no source map, so the shipped file stays readable. Its outputs:
  - `skill-scope.js`, mode `0755`, which starts with a three-line banner:
    ```js
    #!/usr/bin/env -S node --disable-warning=ExperimentalWarning
    import { createRequire } from 'node:module';
    const require = createRequire(import.meta.url);
    ```
    The shebang hides the `node:sqlite` warning (below). The other two lines give the CommonJS `ws` code a real `require` for Node built-ins inside an ESM bundle; without them the bundle fails at start (`Dynamic require of "events" is not supported`). `ws`'s optional `bufferutil` and `utf-8-validate` stay `require` calls inside `ws`'s own `try`, so `ws` uses its JS code when they are absent.
  - `ws-LICENSE`, the licence of `ws`, whose MIT terms ask for the notice in copies.
  - `package.json`: name `skill-scope` (so `npm pack` names the tarball `skill-scope-<version>.tgz`), `version` from `packages/cli/package.json`, a description, `"type": "module"`, `bin` `skill-scope` → `skill-scope.js`, `engines.node` from the root `package.json`, and `files` with the two files above. It has no `dependencies`, no `scripts` (so no install script runs) and no `license` field (the repo has no licence file).
- **Why a shebang flag.** esbuild hoists `import … from 'node:sqlite'` to the top of the ESM bundle, so Node loads it, and queues the warning, before any code in the bundle runs. Filtering the warning in code would race with that or need `node:sqlite` loaded lazily in `packages/store`; re-spawning `node` with the flag adds a second process; `NODE_OPTIONS` or `NODE_NO_WARNINGS` would have to be set by the user. The shebang is one line, with the same flag and trade-off as the root script.
- **Platforms.** Linux and macOS only. `env -S` needs GNU coreutils 8.30 or later (Debian 10, Ubuntu 18.10 and later) or the BSD `env` of macOS. Windows is not supported, and neither is Alpine or any other system whose `env` is BusyBox's (no `-S`; `node:22-alpine` included). `node skill-scope.js` run by hand does not read the shebang and prints the warning. npm only warns on an `engines` mismatch; on an older Node the command fails at start.
- **Release.** `.github/workflows/release.yml` runs on a pushed `v*` tag, in two jobs. `build` (read-only) checks the tagged commit is on `main` and that the tag is `v` plus the version in `packages/cli/package.json`, runs `pnpm audit --audit-level high`, installs with `pnpm install --frozen-lockfile --ignore-scripts` (no cache), runs `pnpm build:cli` and `npm pack ./packages/cli/dist`, installs the tarball and runs it as CI does (5), checking that `skill-scope --version` prints the version, writes `skill-scope-<version>.tgz.sha256` (the `sha256sum -c` format) and uploads both files as a workflow artifact. `publish` has no checkout or install: it downloads the artifact and creates the GitHub Release with both files. Whoever pushes the tag first checks that CI on `main` is green. Nothing is published to the npm registry. Its security is in `docs/dev/security.md` A03.
- **Install.** `npm install -g https://github.com/yike2/skill-scope/releases/download/v<version>/skill-scope-<version>.tgz`. The current command is `INSTALL_COMMAND` in `apps/web/src/install-command.ts`, which the web pages show (`docs/tech/web.md` 4.1). It names the latest tagged Release, so it can lag `version` between a bump and its tag. Upgrade by installing the new Release URL, not with `npm update -g`.

### 1.3 Commands and Options

```text
skill-scope grade [--model <name>] [--days <n>] [--skip-changed-within <minutes>] [--limit <n>] [--max-cost <usd>] [--db <path>]
skill-scope report [--db <path>]
skill-scope connect --server <url> [--name <name>] [--with-token]
skill-scope daemon
skill-scope <command> --help
skill-scope --version
```

The first argument is the command. The rest goes to `parseArgs` with `strict: true` and `allowPositionals: false`, so an unknown option, a positional or a missing option value is a usage error.

**`grade`**

| Option | Default | Passed as | Valid values |
| ------ | ------- | --------- | ------------ |
| `--model <name>` | `haiku`, or `sonnet` when haiku is not available (`pickDefaultModel`, `docs/tech/grader.md` 1.10) | `runGrading({ model })` only when given, then `grade(session, { model, onNoCost })` | Non-empty string, such as `haiku` or `sonnet` |
| `--days <n>` | `7` | `days` | Integer ≥ 1 |
| `--skip-changed-within <minutes>` | `30` | `skipChangedWithinMinutes` | Integer ≥ 0 |
| `--limit <n>` | `20` | `limit` | Integer ≥ 1 |
| `--max-cost <usd>` | `5` | `maxCostUsd` | A positive number with at most two decimals (`/^\d+(\.\d{1,2})?$/`, above 0) |
| `--db <path>` | `defaultStorePath()`: `~/.skill-scope/skill-scope.db` | `openSqliteStorage(path)` | Non-empty string |
| `-h`, `--help` | | Prints the usage to stdout, exit 0 | |

- The defaults are the PRD's (US1, §5): the last 7 days, skip logs changed in the last 30 minutes, at most 20 Sessions per run. The CLI always passes all three values to `runGrading`, so its defaults table is the one the user sees.
- Without `--model`, the run uses `haiku`, or `sonnet` when the user's Claude Code refuses haiku as not available; when both are refused it stops with exit 1 and grades nothing (1.6). The model is picked once per run, right before the first Session is graded, so a run that grades nothing makes no check call (`docs/tech/core.md` 1.4). Starting `grade` is the consent to spend; the default is the cheapest model and the cap still applies. The check calls (one, or two when haiku is refused) are billed but not counted in the estimated cost or toward the cap (`docs/tech/grader.md` 1.10); the usage note says so. A given `--model`, `haiku` included, never falls back.
- `--max-cost` caps the estimated cost of one `grade` run, in US dollars; without it the cap is $5 (`DEFAULT_MAX_COST_USD` in `args.ts`, which the daemon also passes for every web-started run, `docs/tech/daemon.md` 1.5). The estimated cost is the API price of the tokens as `claude -p` reports it; with a Claude subscription it is not money charged. Once the run's estimated cost reaches the cap, no new Session starts (`docs/tech/core.md` 1.4); the Session in progress finishes, so a run can go over the cap by at most one Session's cost. `0`, `0.00`, `-1`, `1e3`, `.5`, `5.`, `5.123`, `$5`, `+5`, ` 5`, `5 `, `0x10`, `Infinity`, `NaN`, `1,5`, an empty value and a value too large to be finite are rejected. `--max-cost -1` as two arguments is refused by `parseArgs` as a missing value. The usage text ends the grade options with this note, followed by the sentence "Without --model, each run first makes one small check call (two if haiku is refused), not counted in the estimated cost."
- An integer is written in plain decimal digits (`/^\d+$/`), within `Number.MAX_SAFE_INTEGER`. `1.5`, `-1`, `1e3`, `0x10`, ` 7` and an empty value are rejected. `core` does not check option values (`docs/tech/core.md` 1.1), so the CLI does.

**`report`**

| Option | Default | Passed as | Valid values |
| ------ | ------- | --------- | ------------ |
| `--db <path>` | `defaultStorePath()` | `openSqliteStorage(path)` | Non-empty string |
| `-h`, `--help` | | Prints the usage to stdout, exit 0 | |

**`connect`**

| Option | Default | Passed as | Valid values |
| ------ | ------- | --------- | ------------ |
| `--server <url>` | none: **required** | the URL's origin, to `runConnectCommand` | `https` with no user info, path, query or fragment; `http` only for `localhost`, `127.0.0.1` or `[::1]` |
| `--name <name>` | `defaultRuntimeName()`: this machine's host name, made to fit the Runtime name rule | `{ name }` of `POST /api/authorizations`, browser mode only | Any string, passed as given; the server's rule decides (1 to 100 characters after trimming, no control or format character) |
| `--with-token` | off | `withToken` | A flag with no value: `--with-token=…` is a usage error |
| `-h`, `--help` | | Prints the usage to stdout, exit 0 | |

The mode: on a TTY without `--with-token`, `connect` authorizes the machine in the browser; with `--with-token` on a TTY it reads a token from a hidden prompt; with piped stdin it reads the token from stdin, with or without `--with-token`. The Runtime token is never an argument, so `--token`, `--with-token=<value>` and any positional are usage errors. `--name` outside browser mode (with `--with-token`, or with piped stdin) is a usage error, before anything is read or sent. What `connect` sends, reads, checks and saves is in `docs/tech/daemon.md` 1.2.

**`daemon`**

Takes only `-h`, `--help`. Any other option or positional is a usage error. What it does is in `docs/tech/daemon.md` 1.4–1.6.

`skill-scope --help` or `-h` with no command prints the usage of every command and exits 0. `skill-scope --version` prints the version and a newline to stdout and exits 0; arguments after it are ignored. It is not an option of any command (`grade --version` is an unknown option), and there is no short form (`-v` is an unknown command).

### 1.4 Output of `grade`

- `grade` takes the grading lock of the database (`docs/tech/store.md` 1.7) right after opening the store, before anything is listed, read or graded. When another grading run holds it, `grade` prints `skill-scope: another grading run is using this database` to stderr, exits with 3 and calls nothing else. The message is fixed: it names no pid and no path.
- `report` does not take the lock, so it works while a grading run is going on.

When the lock is taken, stdout holds, in this order:

```text
Saved 3 Sessions (2 graded, 1 skipped).
Failed 2 Sessions:
- 3c8579df-2560-4ab0-9806-00453aca04a3 read_failed
- 7f3d2c10-5a1e-4b7c-9d0e-2a6c1b9e4f00 grade_failed
Not started 2 Sessions, left for a later run:
- 5b1e8f20-7d3c-4a9e-b6f1-0c2d4e6a8b13
- 9d2e41aa-0c3b-4f6e-8a51-6e2f7d1c0b99
Grader model: sonnet (haiku is not available to your Claude Code).
Estimated cost: $5.12 of the $5.00 cap. The run stopped at the cap; the Session in progress finished, so the cost can go over the cap by one Session.
2 model answers gave no cost; counted as $0.00.
```

stderr, only when it is a terminal, while the run goes (here a run of 2):

```text
[----------] 0 of 2
[#####-----] 1 of 2
[##########] 2 of 2
```

- Progress lines print only when stderr is a terminal (`CliIo.stderrIsTTY`, set by `bin.ts`): they are for a person watching. Piped or redirected stderr gets none.
- One line per progress report of `runGrading` (`docs/tech/core.md` 1.4): `[<bar>] <done> of <total>`. The bar is 10 characters: `Math.floor((done * 10) / total)` `#`, then `-` for the rest, so it is full only at `done = total` (`progressLine` in `grade.ts`).
- They come while the run goes, so before the warnings; `UPDATE_HINT` stays the last stderr line. With nothing selected there is none. stdout is the same with or without them.
- Each report is a new line, never an in-place redraw: `main` strips `\r` and ESC from all output (1.6). A line holds only the bar and two numbers, no Session id or path.

stderr, only when there are warnings:

```text
Warnings (2):
- cannot read project folder: EACCES
- /home/user/.claude/projects/-home-user-app/9d2e41aa-0c3b-4f6e-8a51-6e2f7d1c0b99.jsonl: cannot read last-modified time (ENOENT)
```

- "Saved N Sessions" uses `run.saved`; the graded and skipped counts are its `status` values. "Session" is singular for 1. With nothing selected the line is `Saved 0 Sessions.`
- "Failed …" lists `run.failed` newest first, with the Session id and the fixed `reason`; the line and list are left out when nothing failed.
- "Not started …" lists `run.notStarted` newest first, one Session id per line; left out when empty. These Sessions are left for a later run.
- The model line is printed only when the model was picked (no `--model`, and a Session reached the Grader, so `run.model` is set): `Grader model: haiku.`, or `Grader model: <model> (haiku is not available to your Claude Code).` for sonnet. It comes right before the cost line.
- The cost line is always printed, also after `Saved 0 Sessions.`: `Estimated cost: <run.estimatedCostUsd> of the <cap> cap.` When a Session was not started, the sentence "The run stopped at the cap; the Session in progress finished, so the cost can go over the cap by one Session." follows on the same line.
- The no-cost line follows only when `run.answersWithoutCost` is above 0: `N model answers gave no cost; counted as $0.00.` ("1 model answer …" for 1).
- A run that stopped at the cap is not a failure: it exits 0 unless a Session failed.
- A warning is printed as `- <path>: <reason>` when it has a `path` (selection warning) and `- <reason>` otherwise (listing warning, which has no path). Warnings are printed as `runGrading` returns them.
- Session paths and ids come from local file names; they are printed because the user needs them to find the Session.

### 1.5 Output of `report`

- A store with at least one output: `renderMarkdown(buildReport(await storage.list()))` to stdout, with control characters stripped (1.6). It holds each graded Session's estimated cost and the total, and ends with a short legend of each label it shows and its description (`docs/tech/report.md` 1.6, 1.8). `renderMarkdown` escapes only Markdown (`docs/tech/report.md` 1.7).
- The CLI calls `renderMarkdown` without options, so it prints the default text: no `cannot_judge` in any counts line, no "Grader failed: N." and no "Grader Failures" section (`docs/tech/report.md` 1.6). The CLI has no option for `{ dev: true }`.
- An empty store: `No graded Sessions yet. Run "skill-scope grade" first.` to stdout, exit 0, instead of an empty report.
- A missing database file is opened (and so created) like any other path, and gives the empty-store message.

### 1.6 Exit Codes and Errors

| Code | When |
| ---- | ---- |
| `0` | `grade` finished with no failed Session (also when nothing was selected or the run stopped at the cap); `report` printed the report or the empty-store message; `connect` saved the config; `--help`; `--version`. `daemon` never returns 0: it runs until stopped |
| `1` | `grade` finished with at least one failed Session; or the store could not be opened, or `acquireGradingLock` (including `SQLITE_BUSY`), `runGrading`, `list` or the report threw. Without `--model`: neither haiku nor sonnet is available (`NO_DEFAULT_MODEL`, its own line below), or the check failed otherwise (`grade failed (MODEL_CHECK_FAILED)`). `connect`: the server could not be reached, the request was denied, expired or already collected, the server gave an unexpected answer, the config could not be written, or the prompt was interrupted with Ctrl-C (`connect failed (ABORT_ERR)`). `daemon`: stopped because the token was refused, the Runtime was revoked or replaced, the config is missing or invalid, or a fatal error |
| `2` | Usage error: no command, an unknown command, an unknown option, a positional, a missing option value, an invalid number, an invalid `--max-cost` or an empty path; for `connect`, a missing or bad `--server`, a token in argv, `--name` with `--with-token` or piped stdin, a Runtime name the server refused, or an input that is not a Runtime token. Nothing is opened, listed or graded |
| `3` | `grade` refused: another grading run holds the grading lock of this database (1.4). Nothing is listed, read or graded |

- A usage error prints one line `skill-scope: <problem>` (for example `skill-scope: --limit must be an integer ≥ 1`) and then the usage, to stderr. The problem text is fixed per check plus the option name; it never echoes the given value.
- When the default model pick finds neither haiku nor sonnet available (an error with `code` `NO_DEFAULT_MODEL`), `grade` prints `skill-scope: neither haiku nor sonnet is available to your Claude Code; choose a model with --model` instead, and exits 1. Nothing is graded or saved.
- A fatal error prints `skill-scope: <command> failed (<code>)` (such as `skill-scope: grade failed (ENOENT)`) to stderr, where `<code>` is the error's string `code` (such as `ENOENT` or `ERR_SQLITE_ERROR`); else the string `code` of its `cause` (`listClaudeCodeSessions` puts the code of an unreadable `~/.claude/projects` there); else `unknown`. The error message itself is not printed. For `grade`, the Sessions saved before the error stay saved.
- `grade` releases the grading lock in a `finally` once it has taken it: after success, after failed Sessions and after a fatal error, before the store is closed.
- The store is always closed before `main` returns, also after an error.
- `bin.ts` sets `process.exitCode`; it does not call `process.exit`, so stdout is flushed.
- `bin.ts` ends every non-zero exit with the fixed line `UPDATE_HINT` (from `args.ts`) and a newline on stderr: `skill-scope: if this keeps failing, check your version with "skill-scope --version" and install the latest release: https://github.com/yike2/skill-scope/releases/latest`. That includes usage errors, `grade` exiting 1 for one failed Session, the held lock, and a `daemon` stopped by revoke (intended). `--help`, `--version` and exit 0 never print it. It is written by `bin.ts`, not `main`, and echoes nothing given by the user.

**Never printed**: Session content (events, user or assistant text, tool input or output), prompts, raw model output, error messages from reading, grading or the store, environment values, model keys, the Runtime token and the device code of a browser authorization. The only model-written text the CLI prints is the Evaluation Results in the `report` Markdown.

**Control characters**: `main` wraps `io.stdout` and `io.stderr`, so everything the CLI prints keeps `\n` and `\t` and has every other C0 control character (`\x00-\x08`, `\x0b-\x1f`, including `\r` and ESC), DEL `\x7f` and every C1 control character (`\x80-\x9f`) removed, and also the bidi controls U+061C, U+200E, U+200F, U+202A–U+202E and U+2066–U+2069. Other Unicode format characters, such as ZWJ and ZWNJ in emoji sequences and some scripts, are kept, so `report` output is unchanged. This keeps text from a Session, the Grader or the server from running escape sequences in the terminal or reordering what it shows.

### 1.7 Not Implemented Yet

- Waiting for a held grading lock, or a lock timeout: a second `grade` stops at once with exit 3 (1.6).

### 1.8 Notes

- `grade` uses `runGrading` from `@skill-scope/core` (`packages/core/src/run-grading.ts`) and `openSqliteStorage` from `@skill-scope/store` (#42, `docs/tech/store.md`); `report` uses `buildReport` and `renderMarkdown` from `@skill-scope/report`.
- `grade` formats amounts with `formatUsd` from `@skill-scope/report`.
- The daemon uses `runGrading` and the store the same way as `grade`, on the default store path (`docs/tech/daemon.md` 1.5).

### 1.9 Install in a Clean Environment

Run on 2026-12-14 from the locally built tarball (`pnpm build:cli`, then `npm pack ./packages/cli/dist`), before the first Release exists. After the `v0.1.0` tag it is repeated with the Release URL and this record is rewritten in place.

- Image `node:22` (`sha256:a9d1a8d55c021ed343f07bf360b214da01a663c00e1ea1ab925e64b296611a31`, Debian 12.15), Node v22.24.0, npm 10.9.9. One non-interactive `docker run --rm` with the tarball mounted read-only; the image was pulled before the run and the pull is not timed.
- A clean container has no Claude login and no Sessions, so the run stops at `grade` with 0 Sessions and no model call.

| Step | Command | Result | Time (wall) |
| ---- | ------- | ------ | ----------- |
| 1 | `npm install -g @anthropic-ai/claude-code` (the precondition) | added 2 packages | 7.4 s |
| 2 | `npm install -g /pkg/skill-scope-0.1.0.tgz` | added 1 package | 0.45 s |
| 3 | `skill-scope --version` | `0.1.0` | 0.06 s |
| 4 | `skill-scope --help` | the usage | 0.07 s |
| 5 | `skill-scope report` | `No graded Sessions yet. Run "skill-scope grade" first.` | 0.10 s |
| 6 | `skill-scope grade --model haiku` | `Saved 0 Sessions.` and `Estimated cost: $0.00 of the $5.00 cap.` | 0.10 s |

Total: 8.2 s, of which installing Skill Scope and running its four commands took 0.8 s. No step printed an `ExperimentalWarning` or any other stderr line besides npm's notice of a newer npm.

## 2. Internal Flow

```mermaid
flowchart LR
  A[argv] --> B{command}
  B -->|none or unknown| U[Usage error: exit 2]
  B -->|grade / report| C[parseArgs strict]
  B -->|connect| CO[parseArgs strict, checkServerUrl]
  CO -->|invalid| U
  CO --> CC{runConnectCommand}
  CC -->|TTY, no --with-token| BA[browser authorization: create, open, poll]
  CC -->|--with-token or piped| TR[read the token]
  BA --> CW[consent, write config]
  TR --> CW
  B -->|daemon| DA[runDaemonCommand]
  C -->|invalid| U
  C --> D[Check values]
  D -->|invalid| U
  D --> E[openSqliteStorage]
  E -->|grade| L{acquireGradingLock}
  L -->|held| R[Refused: exit 3]
  L -->|taken| F[runGrading]
  F --> G[Print summary and warnings, release lock]
  E -->|report| H[list]
  H -->|empty| I[Empty-store message]
  H --> J[buildReport, renderMarkdown]
  G --> K[Close store, exit code]
  R --> K
  I --> K
  J --> K
```

1. Take the command from the first argument; parse and check the rest (1.3). `--help` and `--version` print and return 0 before anything is opened. Any problem is a usage error with exit 2, before anything is opened.
2. Open the store at `--db` or the default path.
3. `grade`: take the grading lock, or print the refusal and return 3 (1.4). Call `runGrading` with the model (only when given), the three limits, the spending cap, the store and, when stderr is a terminal, an `onProgress` that prints a progress line to stderr per report; print the summary (1.4), release the lock in a `finally`, and return 1 if any Session failed, else 0.
4. `report`: `list()` the store and print the empty-store message or the Markdown (1.5), and return 0.
5. On an error in steps 2–4, print the fixed message (1.6) and return 1. Release the lock if `grade` took it, and close the store, in every case.
6. `connect` and `daemon` open no store at start: `connect` gets the token by browser authorization or reads it, reads the consent and writes the config (`docs/tech/daemon.md` 1.2); `daemon` reads the config and connects (`docs/tech/daemon.md` 1.4). A thrown error gives `skill-scope: <command> failed (<code>)` and 1, as in step 5.
7. `bin.ts` sets the exit code and, when it is not 0, writes `UPDATE_HINT` to stderr (1.6).

## 3. External Interface

```ts
import type { RunGradingOptions } from '@skill-scope/core';

/** Runs one command and returns its exit code. Never throws. */
function main(args: string[], io: CliIo): Promise<number>;

interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Whether stderr is a terminal; `bin.ts` passes `process.stderr.isTTY === true`. `grade` prints progress lines only then (1.4). */
  stderrIsTTY?: boolean;
  /** Tests only: replace the grading run's steps and clock (`docs/tech/core.md` 3); also used by the daemon's runs. */
  steps?: Pick<
    RunGradingOptions,
    'listSessions' | 'readSession' | 'gradeSession' | 'pickModel' | 'now'
  >;
  /** Tests only: the input of `connect`. Default: terminalInput(process.stdin). */
  input?: TerminalInput;
  /** Tests only: the wait between reconnects of `daemon` and between polls of `connect`. Default: setTimeout. */
  sleep?: (ms: number) => Promise<void>;
  /** Tests only: how `connect` opens the authorization page. Default: openInBrowser. */
  openBrowser?: (url: string) => void;
  /** Tests only: the clock of `connect`'s polling. Default: Date.now. */
  now?: () => number;
  /** Tests only: how long `daemon` waits for a server ping before it reconnects. Default 70_000. */
  pingTimeoutMs?: number;
}
```

```ts
// bin.ts, the whole file
import { UPDATE_HINT } from './args.ts';
import { main } from './main.ts';

const code = await main(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  stderrIsTTY: process.stderr.isTTY === true,
});
process.exitCode = code;
if (code !== 0) process.stderr.write(`${UPDATE_HINT}\n`);
```

- `stderrIsTTY` is not a test seam: `bin.ts` passes it, and tests set it. `steps`, `input`, `sleep`, `openBrowser`, `now` and `pingTimeoutMs` are test seams; `bin.ts` never passes them, so the real Session Reader, Grader, default model pick, stdin, browser, clock and timers are used.
- The package exports nothing else; it is only run.

## 4. Class Architecture

### 4.1 Modules

| Module | Responsibility |
| ------ | -------------- |
| `bin.ts` | Calls `main` with `process.argv`, the process streams and whether stderr is a terminal, sets `process.exitCode`, writes `UPDATE_HINT` to stderr on a non-zero code |
| `main.ts` | `main()`: strips control characters from all output (1.6), picks the command, turns errors into exit codes, closes the store |
| `args.ts` | `parseArgs` configs per command, value checks, usage text, `VERSION`, `DEFAULT_MAX_COST_USD`, `UPDATE_HINT` |
| `grade.ts` | The `grade` command: the grading lock, `runGrading`, the summary text and the progress lines (`progressLine`) |
| `report.ts` | The `report` command: `list`, the empty-store message, `buildReport` and `renderMarkdown` |
| `connect.ts`, `authorize.ts`, `daemon.ts`, `config.ts`, `terminal.ts`, `allowlist.ts`, `upload.ts`, `grading-request.ts` | The Runtime daemon (`docs/tech/daemon.md` 4.1) |

Plain functions only.

### 4.2 Directory Layout

```text
packages/cli/
├── package.json        # @skill-scope/cli, version 0.2.0; depends on @skill-scope/core, @skill-scope/store, @skill-scope/report, @skill-scope/grader and @skill-scope/session-reader (workspace; the last two for test types), and ws; devDependencies @types/ws and esbuild
├── tsconfig.json
├── build.mjs           # pnpm build:cli: the release bundle (1.2)
├── dist/               # generated by build.mjs, git-ignored
└── src/
    ├── bin.ts
    ├── bin.test.ts
    ├── build.test.ts
    ├── main.ts
    ├── main.test.ts
    ├── args.ts
    ├── args.test.ts
    ├── args.property.test.ts
    ├── grade.ts
    ├── grade.test.ts
    ├── grade.property.test.ts
    ├── report.ts
    ├── report.test.ts
    └── …               # the daemon's modules and tests (docs/tech/daemon.md 4.2)
```

## 5. Test Plan

| Type | Coverage | Location |
| ---- | -------- | -------- |
| Unit | Arguments: `grade` with no `--model` gives no `model`, days 7, skip-changed-within 30, limit 20, max-cost 5 and the default store path; `grade --model m` keeps the model and gives days 7, skip-changed-within 30, limit 20, max-cost 5 and the default store path; each option overrides its default; `--help` and `-h` for each command and with no command; `--version` gives the version kind, also with arguments after it, and the usage names `skill-scope --version`. **Rejected** with exit 2, a `skill-scope: …` line and the usage on stderr: no command, an unknown command, an unknown option, a positional, an option without a value, an empty `--model` or `--db`, `--limit 0`, `--limit 1.5`, `--days -1`, `--days abc`, `--days 1e3`, `--skip-changed-within -5`, the rejected `--max-cost` values of 1.3 (as `--max-cost=<value>`), `--max-cost -1` and `--max-cost` with no value, `-v` (unknown command), `grade --model m --version`, `report --version`, `connect --version` and `daemon --version` (unknown option); `--max-cost` accepts `12.34`, `5`, `0.01`, `5.5` and `007`; the usage names `--max-cost`, its default and the estimate note; the rejected value never appears in the output; the usage shows `[--model <name>]` and the default note; `UPDATE_HINT` is exactly the fixed line of 1.6, printable ASCII, naming `skill-scope --version` and the `releases/latest` URL. `connect --server <url>` gives the origin (https, or http for the three loopback hosts) with `withToken: false` and no `name`; `--with-token` gives `withToken: true`; `--name x` and `--name=x` give the name as given (also with spaces, or empty); `--name` and `--with-token` together parse (connect refuses them); the usage holds the `--name` and `--with-token` lines; `daemon` parses; `--help` for both reads no input and writes no config. **Rejected**: `connect` without `--server`, a non-https non-loopback URL, a path, query, fragment or user info, `--token`, a positional token (also with `--with-token`), `--with-token=<value>`, `--name` with no value, `daemon` with any option or positional, each without echo and with nothing created under HOME | `packages/cli/src/args.test.ts` |
| Property | With fast-check (200 runs each): valid `grade` options in any order round-trip; `--days`, `--limit` and `--skip-changed-within` take only plain integers in range and `--max-cost` only a positive amount with at most two decimals, anything else is a usage error; an unknown option or a positional is refused. `progressLine`: the bar is 10 wide, filled in proportion to done of total, and full only when done equals total | `packages/cli/src/args.property.test.ts`, `packages/cli/src/grade.property.test.ts` |
| Integration | `grade`, through `main` with fake `steps` and a temporary `--db`: the model and the three limits reach `runGrading` and the fake `gradeSession`; saved graded and skipped Sessions, `read_failed` and `grade_failed` Sessions and listing and selection warnings are printed as in 1.4, singular and plural; a run with a failed Session exits 1, one with none exits 0, one with nothing selected prints `Saved 0 Sessions.` and exits 0; a Session saved in one run is not graded in a second run on the same `--db`; a listing rejection and a store that cannot be opened exit 1 with only the error code; a listing rejection whose code is only in `error.cause` prints that code; a usage error calls no step and creates no database file; with the grading lock held by another store on the same `--db`, `grade` exits 3 with the fixed message on stderr and calls no step; after a successful run, a run with a failed Session and a run whose listing rejects, the lock is free (a new store's `acquireGradingLock` returns `true`); a lock row holding the pid of a child process that has exited is taken over and the run grades; fixed markers in fake Session text, fake model output and fake error messages never appear in stdout or stderr; a failed Session id and a warning path holding escape sequences print without control characters, a failed Session id holding the bidi controls prints without them, and one holding ZWJ and ZWNJ prints with them kept; the cost line follows every summary (`$0.00` with fake outputs without a cost); `--max-cost 3` with costs 2, 2, 2 lists the third under "Not started" with the stopped sentence, never reads it and exits 0; a run over the cap with nothing left has no stopped sentence; the default $5 cap stops a run; costs under the cap print no "Not started" part; an output without `estimatedCostUsd` counts as 0; `onNoCost` called twice and once prints the plural and singular no-cost line; a stopped run with a failed Session exits 1 and prints Failed before Not started; a not-started Session id holding escape sequences prints without control characters; through the real `grade` of `@skill-scope/grader` with a fake `ModelCall`, the cap stops the run and an answer without `costUsd` prints the no-cost line. The model: without `--model` the fake `pickModel` result reaches every `gradeSession` and `Grader model: haiku.` or the sonnet line comes before the cost line; with `--model haiku` there is no pick and no line; `NO_DEFAULT_MODEL` prints its fixed line, exits 1, frees the lock and saves nothing; `MODEL_CHECK_FAILED` prints `grade failed (MODEL_CHECK_FAILED)`; **filtered out**: a run with only an old, a fresh and an already graded log makes no pick and prints no model line; through the real `pickDefaultModel` and `grade` with a fake `ModelCall` refusing haiku, the stored `grader.model` is `sonnet`. Progress: `progressLine` gives `[----------] 0 of 2`, `[#####-----] 1 of 2`, `[##########] 2 of 2`, 3 and 6 `#` for 1 and 2 of 3, `0 of 1` and `1 of 1`, `19 of 20` not full and `20 of 20` full, always 10 bar characters; with `stderrIsTTY: true` a run of 2 prints exactly those three lines and the same stdout as without; the lines come before `Warnings (…)`; a cap that leaves 1 of 3 prints `0 of 3`, `1 of 3`, then `3 of 3`; a `read_failed` Session advances the line; **filtered out**: `stderrIsTTY` absent or `false` prints no line, nothing selected on a terminal prints no line, and no line holds `\r`, ESC, a Session id, a path or a fake-content marker | `packages/cli/src/grade.test.ts` |
| Integration | `report`, through `main` with a temporary `--db`: an empty store and a missing file print the empty-store message and exit 0; a store holding a graded output with a problem, a graded output with a `grader_failed` result and a skipped output prints exactly `renderMarkdown(buildReport(outputs))`, with no `cannot_judge` count, no "Grader failed" line and no "Grader Failures" section; a store with a corrupt row exits 1 with only the error code and no row text; `report` prints the report and exits 0 while another store holds the grading lock; a `reason`, `quote` and Session id holding escape sequences print without control characters, Markdown escaping unchanged; a graded output with a cost, one without and a skipped output print each graded Session's cost (`$0.00` without one) and the total | `packages/cli/src/report.test.ts` |
| Unit | `main`: after success, a failed Session and a fatal error, `grade` releases the lock before the store is closed, and the store is closed; `main` never throws; `--version` writes exactly the version of `packages/cli/package.json` and a newline to stdout, nothing to stderr, exits 0 and creates no database file; after `NO_DEFAULT_MODEL` the lock is released and the store closed; `main` never writes `UPDATE_HINT` (after a usage error, a fatal error and a held lock); `stderrIsTTY` reaches `grade` through `main`; a refused default model leaves only the first progress line before its fixed line | `packages/cli/src/main.test.ts` |
| Unit, integration | `connect`, `daemon`, the upload allowlist, uploads and grading requests: `docs/tech/daemon.md` 5 | `packages/cli/src/*.test.ts` |
| Integration | bin.ts: spawns `pnpm skill-scope --help` from the repo root; exit 0 and the usage on stdout. With `HOME` in a temporary folder: a usage error (an unknown command, `grade --limit 0`, exit 2) and `daemon` with no config (exit 1) end stderr with exactly one `UPDATE_HINT` line that holds no given value; **filtered out**: `--help`, `--version` and `report` on a new store (exit 0) print no hint. The spawned process is not counted by coverage | `packages/cli/src/bin.test.ts` |
| Integration | build.mjs: spawns `node packages/cli/build.mjs <tmp>`; exit 0 and exactly the three files; the bundle starts with the shebang and is executable; `package.json` is exactly the object of 1.2 with the version and `engines.node` read from the repo; `ws-LICENSE` is the licence of `ws`. The bundle, run through its shebang with cwd and HOME in a temporary folder outside the repo and an env of only PATH and HOME: `--version` prints the version; `--help` prints the usage; `report` on a new store prints the empty-store message with an empty stderr (no ExperimentalWarning); `grade --model haiku`, and `grade` with no `--model` and a fake `claude` first on PATH, with no `~/.claude` print `Saved 0 Sessions.` and the cost line and call no `claude`; `-v` exits 2 as an unknown command, its stderr the usage error followed by `UPDATE_HINT` | `packages/cli/src/build.test.ts` |
| CI | A step of `.github/workflows/ci.yml` runs `pnpm build:cli`, `npm pack` and `npm install -g` of the tarball, then `skill-scope --version`, `--help` and `report` on an empty store from `$RUNNER_TEMP` with an empty stderr. The release workflow runs the same install check before it publishes (1.2) | `.github/workflows/ci.yml`, `.github/workflows/release.yml` |

No test runs the real `claude` CLI or a model, or touches the real `~/.claude` or `~/.skill-scope` folders.

## Open Questions

None. (`bin.ts` coverage, resolved in #43: one test spawns `pnpm skill-scope --help`; `bin.ts` is not excluded from coverage.)
