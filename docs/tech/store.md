# Store

`@skill-scope/store` is the local store: a SQLite storage adapter that keeps the Grader's output of each graded Session in one file on the user's machine, so that no Session is graded twice and Evaluation Results survive between runs. It implements the `StorageAdapter` interface of `@skill-scope/core` (`docs/tech/core.md` 1.5) and sends nothing over the network.

## 1. Functional Definition

### 1.1 Responsibilities

| Does | Does not |
| ---- | -------- |
| Implement `StorageAdapter`: `isGraded`, `save`, `list` | Select, read or grade Sessions (`@skill-scope/core`, Session Reader, Grader) |
| Keep each saved `GradeOutput` as it is, one per Session id, in one SQLite file | Store raw Session content, log lines, prompts, Session paths or model keys |
| Create the database file and its folder when missing | Validate the shape of a `GradeOutput`, or migrate older outputs |
| Give the default database path (`defaultStorePath`) | Read options, print anything or exit (the CLI does, `docs/tech/cli.md`) |
| Close the database (`close`) | Upload anything, run in the background or lock across processes |

### 1.2 SQLite Library

The store uses Node's built-in **`node:sqlite`** (`DatabaseSync`), not a dependency.

- [Node 22 docs, SQLite](https://nodejs.org/docs/latest-v22.x/api/sqlite.html): "Stability: 1.1 - Active development". The History table says v22.13.0: "SQLite is no longer behind `--experimental-sqlite` but still experimental." No flag is needed on the Node versions the project supports. The root `package.json` requires Node `>=22.18` (`engines`).
- [Node 24 docs, SQLite](https://nodejs.org/docs/latest-v24.x/api/sqlite.html) mark it "Stability: 1.2 - Release candidate", so the API is moving towards stable.
- On Node v22.18.0, loading `node:sqlite` prints `ExperimentalWarning: SQLite is an experimental feature and might change at any time` to stderr. The CLI's run script hides that warning (`docs/tech/cli.md` 1.2).

Reason: no new dependency (KISS, and nothing for the supply chain to check, OWASP A03), and no native module to build on each machine. The cost is an experimental API. The store uses only the constructor, `exec`, `prepare`, `run`, `get`, `all` and `close`, so a change in a later Node version stays inside one file. `DatabaseSync` is synchronous; each `StorageAdapter` method wraps its call in a Promise, and a thrown error becomes a rejection.

### 1.3 Database File

| Item | Rule |
| ---- | ---- |
| Default path | `defaultStorePath()`: `join(os.homedir(), '.skill-scope', 'skill-scope.db')` |
| Override | The caller passes another path to `openSqliteStorage(path)`. The CLI takes it from `--db <path>` (`docs/tech/cli.md`). There is no environment variable or config file |
| Folder | Created with `mkdir(dirname(path), { recursive: true, mode: 0o700 })` when missing. The mode of an existing folder is not changed |
| File | Created by SQLite when missing, then set to mode `0600` (owner read and write only) on each open |

The file is `0600` and its folder `0700` because the stored output holds model-written text that can copy text from the Session (1.5).

### 1.4 Schema

Created on each open with `CREATE TABLE IF NOT EXISTS`:

```sql
CREATE TABLE IF NOT EXISTS grade_outputs (
  session_id TEXT PRIMARY KEY,
  output     TEXT NOT NULL  -- JSON.stringify(GradeOutput), as given to save
) STRICT;
```

| Operation | SQL (parameterized) | Rule |
| --------- | ------------------- | ---- |
| `isGraded(sessionId)` | `SELECT 1 FROM grade_outputs WHERE session_id = ?` | `true` when a row exists |
| `save(output)` | `INSERT INTO grade_outputs (session_id, output) VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET output = excluded.output` | Stores `output` under `output.sessionId` and marks it graded |
| `list()` | `SELECT output FROM grade_outputs ORDER BY session_id` | Every saved output, parsed with `JSON.parse` |

- **Same Session id saved twice**: the later `save` replaces the earlier output. The table keeps one row per Session id, so `list()` returns one output per Session id, the newer one. This is the rule of `docs/tech/core.md` 1.5.
- `list()` returns rows ordered by Session id, so the output is the same on every run. `StorageAdapter` promises no order, and `@skill-scope/report` sorts the objects itself.
- There is no other table and no other column: no timestamps, no paths, no schema version. #42–#44 need none of them.
- Every value goes into SQL through `?` parameters, never by string concatenation (OWASP A05).

### 1.5 What Is Stored

Only the Grader's output is stored: `save` writes exactly the `GradeOutput` it is given (`docs/tech/grader.md` 3) and nothing taken from the Session itself. A `GradeOutput` holds no events, log lines or prompts. It can contain:

- `quote`s: model-written text of 1 to 1,000 characters, meant to copy the wording of a Rule File instruction or of a Skill's or Subagent's text. The Grader checks only their shape, not that they are found in the source, and stores them as the model gave them (`docs/tech/grader.md` 1.4, 1.5), so a quote can hold any text copied from the Session;
- model-written `reason`, `cause` and `suggestion` text, which may echo text the model saw in the Session;
- the `failure` of a `grader_failed` result, built only from fixed phrases and field names (`docs/tech/grader.md` 1.6);
- Session ids, Skill and Subagent names, Rule File paths and `contentHash`, the Grader model, the prompt version and token usage.

Storing this locally still satisfies the rule that raw Sessions never leave the machine: the file stays on the user's machine, with mode `0600` in a `0700` folder. Any later upload (Runtime connected mode) must not send quotes or other model-written text as they are; only excerpts the user approved may leave the machine (CLAUDE.md), and that upload is designed in its own issue.

### 1.6 Errors

| Case | Result |
| ---- | ------ |
| The folder cannot be created, or the file cannot be opened or set to `0600` | `openSqliteStorage` throws that error |
| The file exists but is not a SQLite database | `openSqliteStorage` throws, at the latest when the table is created |
| A SQL statement fails (disk full, locked database) | The method rejects with that error |
| A row's `output` is not valid JSON | `list()` rejects with the fixed message `stored output for Session <sessionId> is not valid JSON`; the row's text is not in the message |
| A method is called after `close()` | The method rejects with the `node:sqlite` error |

Error messages from the store never hold stored output text.

### 1.7 Known Limitations

- **Concurrent grading runs.** No `busy_timeout` is set and no lock is taken. If two `skill-scope grade` runs write at the same time, one `save` can fail with `SQLITE_BUSY`; that grading run then stops (`docs/tech/core.md` 1.4) and the CLI exits with 1. The Sessions that were not saved are graded again in a later run. This is accepted for now.
- **Experimental API.** `node:sqlite` is Stability 1.1 on Node 22 (1.2), so a Node update can change it; the store's use of it is kept to one file.
- **No migrations.** An output saved by an older Grader is returned as it was saved. `@skill-scope/report` already reads outputs without `quote`, `cause` or `suggestion` (`docs/tech/report.md` 1.3, 1.6).

### 1.8 Notes

- CLAUDE.md is not changed by this doc. When #42 creates the package, it adds `packages/store` to CLAUDE.md and moves the local store (`node:sqlite`) from Planned to Current in its Tech stack.
- The store implements `StorageAdapter` from `packages/core/src/storage.ts` (`docs/tech/core.md` 1.5).

## 2. Internal Flow

```mermaid
flowchart LR
  A[path] --> B[mkdir folder, 0700]
  B --> C[new DatabaseSync]
  C --> D[chmod file 0600]
  D --> E[CREATE TABLE IF NOT EXISTS]
  E --> F[SqliteStorage]
  F -->|isGraded| G[(grade_outputs)]
  F -->|save: upsert| G
  F -->|list: JSON.parse each row| G
```

1. `openSqliteStorage(path)` creates the folder, opens the database, sets the file mode and creates the table (1.3, 1.4).
2. `isGraded`, `save` and `list` each run one prepared statement (1.4).
3. `close()` closes the database.

## 3. External Interface

```ts
import type { StorageAdapter } from '@skill-scope/core';

/** Opens (and creates when missing) the SQLite store at `path`. Throws when it cannot. */
function openSqliteStorage(path: string): SqliteStorage;

/** `join(os.homedir(), '.skill-scope', 'skill-scope.db')`. */
function defaultStorePath(): string;

interface SqliteStorage extends StorageAdapter {
  // isGraded(sessionId: string): Promise<boolean>;
  // save(output: GradeOutput): Promise<void>;   // replaces an earlier output with the same sessionId
  // list(): Promise<GradeOutput[]>;            // one per Session id, ordered by Session id
  close(): void;
}
```

- `openSqliteStorage` is synchronous because `DatabaseSync` is; it throws on failure (1.6).
- The three `StorageAdapter` methods return Promises and report errors as rejections.
- `index.ts` exports `openSqliteStorage`, `defaultStorePath` and the `SqliteStorage` type.

## 4. Class Architecture

### 4.1 Modules

| Module | Responsibility |
| ------ | -------------- |
| `sqlite-storage.ts` | `openSqliteStorage()`, `defaultStorePath()` and the `SqliteStorage` type |
| `index.ts` | Exports |

Plain functions and data only: `openSqliteStorage` returns an object of four functions over one `DatabaseSync`.

### 4.2 Directory Layout

```text
packages/store/
├── package.json        # @skill-scope/store; depends on @skill-scope/core and @skill-scope/grader (workspace, types)
├── tsconfig.json
└── src/
    ├── sqlite-storage.ts
    ├── sqlite-storage.test.ts
    └── index.ts
```

## 5. Test Plan

| Type | Coverage | Location |
| ---- | -------- | -------- |
| Unit | Each test uses a fresh temporary folder. An empty store `list`s `[]`. An unknown Session id is not graded; it is graded after `save`. A graded output and a skipped output round-trip deep-equal, quotes included. Saving the same Session id twice leaves one row, and `list` gives only the newer output. Results survive `close()` and reopening the same path. A missing nested folder is created; the folder is `0700` and the file `0600`. A Session id holding `'`, `;` and `--` round-trips (parameterized SQL). The database holds exactly one table, `grade_outputs`, with exactly the columns `session_id` and `output` (read from `sqlite_master` and `pragma table_info`), so nothing else from a Session can be stored. `list` is ordered by Session id. `defaultStorePath()` is under `os.homedir()` | `packages/store/src/sqlite-storage.test.ts` |
| Unit (rejected) | A row whose `output` is not valid JSON, written directly with SQL, makes `list` reject with the fixed message, which holds the Session id but no row text. A file that is not a SQLite database makes `openSqliteStorage` throw. A method called after `close()` rejects | `packages/store/src/sqlite-storage.test.ts` |
| Integration | `runGrading` from `@skill-scope/core` with fake steps and the SQLite store: a Session saved in one grading run is not read again in the next | `packages/store/src/sqlite-storage.test.ts` |

No test touches the real `~/.skill-scope` folder. Test outputs carry a fixed marker in a `reason` so tests can check that error messages never hold it.
