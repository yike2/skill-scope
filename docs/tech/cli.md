# CLI

`@skill-scope/cli` is the `skill-scope` command for local mode. `skill-scope grade` starts a grading run over the user's recent Sessions and saves the Grader's output in the local store. `skill-scope report` prints the Evaluation Results from the local store as Markdown. It runs on the user's machine and sends nothing over the network; the Grader's model call is the Grader's own (`docs/tech/grader.md`).

## 1. Functional Definition

### 1.1 Responsibilities

| Does | Does not |
| ---- | -------- |
| Parse and check the command and its options (`node:util` `parseArgs`) | Select, read, grade or store Sessions itself (`@skill-scope/core`, `@skill-scope/store`) |
| `grade`: open the SQLite store, call `runGrading` once, print a summary | Let the user pick Sessions, retry, run Sessions in parallel or show progress |
| `report`: open the SQLite store, call `buildReport` and `renderMarkdown` from `@skill-scope/report`, print the Markdown | Compare versions or filter the report |
| Return an exit code (1.6) | Log in, run a daemon, upload results or enforce a spending cap (1.7) |

Starting `grade` is the user's consent to grade the selected Sessions (PRD §5).

### 1.2 Package and How It Is Run

- Package `packages/cli`, name `@skill-scope/cli`, private, like the other packages (no build step, TypeScript source).
- **Runner: Node itself, with the resolver hook from PR #35** (`packages/benchmark/ts-resolve.mjs`). Node 22.18 strips types from `.ts` files, but it does not resolve the `.js` import specifiers that `NodeNext` requires to the `.ts` files next to them. `ts-resolve.mjs`, loaded with `node --import`, maps a relative `*.js` import that is not found to the `*.ts` file next to it (`docs/tech/benchmark.md` 1.2 in PR #35).
- The CLI reuses that file as it is: it is not moved or copied. There is one way to run TypeScript in this repo, and no new dependency.
- A root script runs the entry file:

  ```json
  "skill-scope": "node --disable-warning=ExperimentalWarning --import ./packages/benchmark/ts-resolve.mjs packages/cli/src/bin.ts"
  ```

  The user runs `pnpm skill-scope grade --model sonnet` or `pnpm skill-scope report`.
- `--disable-warning=ExperimentalWarning` hides the warning that `node:sqlite` prints on Node 22 (`docs/tech/store.md` 1.2), so stderr holds only the CLI's own output. Trade-off: it hides **every** `ExperimentalWarning` in the process, including those of any other experimental Node API the CLI would use. This is accepted for Sprint 1.
- This doc relies on PR #39, which raises `engines` to `>=22.18` (type stripping, `--disable-warning` and unflagged `node:sqlite` are all available there).
- The CLI depends on PR #35 being merged, since `ts-resolve.mjs` arrives with it.
- On a Node older than 22.18, the resolver stops with `The benchmark needs Node 22.18 or later; found <version>.` and exit 1. The message names the benchmark, not the CLI. This is harmless, because `engines` already requires Node 22.18 or later.

### 1.3 Commands and Options

```text
skill-scope grade --model <name> [--days <n>] [--skip-changed-within <minutes>] [--limit <n>] [--db <path>]
skill-scope report [--db <path>]
skill-scope <command> --help
```

The first argument is the command. The rest goes to `parseArgs` with `strict: true` and `allowPositionals: false`, so an unknown option, a positional or a missing option value is a usage error.

**`grade`**

| Option | Default | Passed as | Valid values |
| ------ | ------- | --------- | ------------ |
| `--model <name>` | none: **required** | `runGrading({ model })`, then `grade(session, { model })` | Non-empty string, such as `haiku` or `sonnet` |
| `--days <n>` | `7` | `days` | Integer ≥ 1 |
| `--skip-changed-within <minutes>` | `30` | `skipChangedWithinMinutes` | Integer ≥ 0 |
| `--limit <n>` | `20` | `limit` | Integer ≥ 1 |
| `--db <path>` | `defaultStorePath()`: `~/.skill-scope/skill-scope.db` | `openSqliteStorage(path)` | Non-empty string |
| `-h`, `--help` | | Prints the usage to stdout, exit 0 | |

- The defaults are the PRD's (US1, §5): the last 7 days, skip logs changed in the last 30 minutes, at most 20 Sessions per run. The CLI always passes all three values to `runGrading`, so its defaults table is the one the user sees.
- `--model` has no default, so no one spends on a model they did not choose (PRD US6). A missing `--model` is a usage error.
- An integer is written in plain decimal digits (`/^\d+$/`), within `Number.MAX_SAFE_INTEGER`. `1.5`, `-1`, `1e3`, `0x10`, ` 7` and an empty value are rejected. `core` does not check option values (`docs/tech/core.md` 1.1), so the CLI does.

**`report`**

| Option | Default | Passed as | Valid values |
| ------ | ------- | --------- | ------------ |
| `--db <path>` | `defaultStorePath()` | `openSqliteStorage(path)` | Non-empty string |
| `-h`, `--help` | | Prints the usage to stdout, exit 0 | |

`skill-scope --help` or `-h` with no command prints the usage of both commands and exits 0.

### 1.4 Output of `grade`

stdout, in this order:

```text
Saved 3 Sessions (2 graded, 1 skipped).
Failed 2 Sessions:
- 3c8579df-2560-4ab0-9806-00453aca04a3 read_failed
- 7f3d2c10-5a1e-4b7c-9d0e-2a6c1b9e4f00 grade_failed
```

stderr, only when there are warnings:

```text
Warnings (2):
- cannot read project folder /home/user/.claude/projects/-home-user-old: EACCES
- /home/user/.claude/projects/-home-user-app/9d2e41aa-0c3b-4f6e-8a51-6e2f7d1c0b99.jsonl: cannot read last-modified time (ENOENT)
```

- "Saved N Sessions" uses `run.saved`; the graded and skipped counts are its `status` values. "Session" is singular for 1. With nothing selected the line is `Saved 0 Sessions.`
- "Failed …" lists `run.failed` newest first, with the Session id and the fixed `reason`; the line and list are left out when nothing failed.
- A warning is printed as `- <path>: <reason>` when it has a `path` (selection warning) and `- <reason>` otherwise (listing warning, which has no path). Warnings are printed as `runGrading` returns them.
- Session paths and ids come from local file names; they are printed because the user needs them to find the Session.

### 1.5 Output of `report`

- A store with at least one output: `renderMarkdown(buildReport(await storage.list()))` to stdout, as it is. `renderMarkdown` already escapes model text (`docs/tech/report.md` 1.7).
- An empty store: `No graded Sessions yet. Run "skill-scope grade" first.` to stdout, exit 0, instead of an empty report.
- A missing database file is opened (and so created) like any other path, and gives the empty-store message.

### 1.6 Exit Codes and Errors

| Code | When |
| ---- | ---- |
| `0` | `grade` finished with no failed Session (also when nothing was selected); `report` printed the report or the empty-store message; `--help` |
| `1` | `grade` finished with at least one failed Session; or the store could not be opened, or `runGrading`, `list` or the report threw |
| `2` | Usage error: no command, an unknown command, an unknown option, a positional, a missing option value, a missing `--model`, an invalid number or an empty path. Nothing is opened, listed or graded |

- A usage error prints one line `skill-scope: <problem>` (for example `skill-scope: --limit must be an integer ≥ 1`) and then the usage, to stderr. The problem text is fixed per check plus the option name; it never echoes the given value.
- A fatal error prints `skill-scope: grade failed (<code>)` or `skill-scope: report failed (<code>)` to stderr, where `<code>` is the error's string `code` (such as `ENOENT` or `ERR_SQLITE_ERROR`) or `unknown`, the same rule as core's `errorCode`. The error message itself is not printed. For `grade`, the Sessions saved before the error stay saved.
- The store is always closed before `main` returns, also after an error.
- `bin.ts` sets `process.exitCode`; it does not call `process.exit`, so stdout is flushed.

**Never printed**: Session content (events, user or assistant text, tool input or output), prompts, raw model output, error messages from reading, grading or the store, environment values and model keys. The only model-written text the CLI prints is the Evaluation Results in the `report` Markdown, escaped by `@skill-scope/report`.

### 1.7 Not Implemented Yet

- **Spending cap** (PRD US6, §5). Not part of Sprint 1; it gets its own issue. For now `--limit` bounds the number of Sessions, and so the model calls, of each run.
- Login, the Runtime daemon and upload (Runtime connected mode) are out of scope.

### 1.8 Notes

- CLAUDE.md is not changed by this doc. #43 adds `packages/cli` and the `pnpm skill-scope …` commands to it when it creates the package (PRs #31 and #39 also edit CLAUDE.md).
- `grade` uses `runGrading` from PR #34 and `openSqliteStorage` from #42; `report` also uses `@skill-scope/report` on main. Running the CLI needs `ts-resolve.mjs` from PR #35 (1.2).

## 2. Internal Flow

```mermaid
flowchart LR
  A[argv] --> B{command}
  B -->|none or unknown| U[Usage error: exit 2]
  B -->|grade / report| C[parseArgs strict]
  C -->|invalid| U
  C --> D[Check values]
  D -->|invalid| U
  D --> E[openSqliteStorage]
  E -->|grade| F[runGrading]
  F --> G[Print summary and warnings]
  E -->|report| H[list]
  H -->|empty| I[Empty-store message]
  H --> J[buildReport, renderMarkdown]
  G --> K[Close store, exit code]
  I --> K
  J --> K
```

1. Take the command from the first argument; parse and check the rest (1.3). Any problem is a usage error with exit 2, before anything is opened.
2. Open the store at `--db` or the default path.
3. `grade`: call `runGrading` with the model, the three limits and the store, print the summary (1.4), and return 1 if any Session failed, else 0.
4. `report`: `list()` the store and print the empty-store message or the Markdown (1.5), and return 0.
5. On an error in steps 2–4, print the fixed message (1.6) and return 1. Close the store in every case.

## 3. External Interface

```ts
import type { RunGradingOptions } from '@skill-scope/core';

/** Runs one command and returns its exit code. Never throws. */
function main(args: string[], io: CliIo): Promise<number>;

interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Tests only: replace the grading run's steps and clock (`docs/tech/core.md` 3). */
  steps?: Pick<RunGradingOptions, 'listSessions' | 'readSession' | 'gradeSession' | 'now'>;
}
```

```ts
// bin.ts, the whole file
process.exitCode = await main(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
});
```

- `steps` is the only test seam; `bin.ts` never passes it, so the real Session Reader and Grader run.
- The package exports nothing else; it is only run.

## 4. Class Architecture

### 4.1 Modules

| Module | Responsibility |
| ------ | -------------- |
| `bin.ts` | Calls `main` with `process.argv` and the process streams, sets `process.exitCode` |
| `main.ts` | `main()`: picks the command, turns errors into exit codes, closes the store |
| `args.ts` | `parseArgs` configs per command, value checks, usage text |
| `grade.ts` | The `grade` command: `runGrading` and the summary text |
| `report.ts` | The `report` command: `list`, the empty-store message, `buildReport` and `renderMarkdown` |

Plain functions only.

### 4.2 Directory Layout

```text
packages/cli/
├── package.json        # @skill-scope/cli; depends on @skill-scope/core, @skill-scope/store, @skill-scope/report (workspace)
├── tsconfig.json
└── src/
    ├── bin.ts
    ├── main.ts
    ├── main.test.ts
    ├── args.ts
    ├── args.test.ts
    ├── grade.ts
    ├── grade.test.ts
    ├── report.ts
    └── report.test.ts
```

## 5. Test Plan

| Type | Coverage | Location |
| ---- | -------- | -------- |
| Unit | Arguments: `grade --model m` gives days 7, skip-changed-within 30, limit 20 and the default store path; each option overrides its default; `--help` and `-h` for each command and with no command. **Rejected** with exit 2, a `skill-scope: …` line and the usage on stderr: no command, an unknown command, an unknown option, a positional, an option without a value, a missing `--model`, an empty `--model` or `--db`, `--limit 0`, `--limit 1.5`, `--days -1`, `--days abc`, `--days 1e3`, `--skip-changed-within -5`; the rejected value never appears in the output | `packages/cli/src/args.test.ts` |
| Integration | `grade`, through `main` with fake `steps` and a temporary `--db`: the model and the three limits reach `runGrading` and the fake `gradeSession`; saved graded and skipped Sessions, `read_failed` and `grade_failed` Sessions and listing and selection warnings are printed as in 1.4, singular and plural; a run with a failed Session exits 1, one with none exits 0, one with nothing selected prints `Saved 0 Sessions.` and exits 0; a Session saved in one run is not graded in a second run on the same `--db`; a listing rejection and a store that cannot be opened exit 1 with only the error code; a usage error calls no step and creates no database file; fixed markers in fake Session text, fake model output and fake error messages never appear in stdout or stderr | `packages/cli/src/grade.test.ts` |
| Integration | `report`, through `main` with a temporary `--db`: an empty store and a missing file print the empty-store message and exit 0; a store holding a graded output with a problem, a graded output with a `grader_failed` result and a skipped output prints exactly `renderMarkdown(buildReport(outputs))`; a store with a corrupt row exits 1 with only the error code and no row text | `packages/cli/src/report.test.ts` |
| Unit | `main`: the store is closed after success, a failed Session and a fatal error; `main` never throws | `packages/cli/src/main.test.ts` |

No test runs the real `claude` CLI or a model, or touches the real `~/.claude` or `~/.skill-scope` folders.

## Open Questions

- `bin.ts` is not reached by the Vitest tests, which call `main`. Should #43 exclude it from coverage in `vitest.config.ts`, or cover it with one test that spawns `pnpm skill-scope --help`?
