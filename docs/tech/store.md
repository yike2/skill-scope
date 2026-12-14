# Store

`@skill-scope/store` is the local store: a SQLite storage adapter that keeps the Grader's output of each graded Session in one file on the user's machine, so that no Session is graded twice and Evaluation Results survive between runs. It also holds the grading lock that allows one grading run per database at a time (1.7), and remembers which outputs the Runtime daemon uploaded to which server (1.4). It implements the `StorageAdapter` interface of `@skill-scope/core` (`docs/tech/core.md` 1.5) and sends nothing over the network.

## 1. Functional Definition

### 1.1 Responsibilities

| Does | Does not |
| ---- | -------- |
| Implement `StorageAdapter`: `isGraded`, `save`, `list` | Select, read or grade Sessions (`@skill-scope/core`, Session Reader, Grader) |
| Keep each saved `GradeOutput` as it is, one per Session id, in one SQLite file | Store raw Session content, log lines, prompts, Session paths or model keys |
| Create the database file and its folder when missing | Validate the shape of a `GradeOutput`, or migrate older outputs |
| Give the default database path (`defaultStorePath`) | Read options, print anything or exit (the CLI does, `docs/tech/cli.md`) |
| Hold the grading lock: one grading run per database at a time (`acquireGradingLock`, `releaseGradingLock`) | Wait for a held lock or time a lock out |
| Remember which Session ids were uploaded to a server (`listNotUploaded`, `markUploaded`) | Upload anything or run in the background |
| Close the database (`close`) | |

### 1.2 SQLite Library

The store uses Node's built-in **`node:sqlite`** (`DatabaseSync`), not a dependency.

- [Node 22 docs, SQLite](https://nodejs.org/docs/latest-v22.x/api/sqlite.html): "Stability: 1.1 - Active development". The History table says v22.13.0: "SQLite is no longer behind `--experimental-sqlite` but still experimental." No flag is needed on the Node versions the project supports. The root `package.json` requires Node `>=22.22.2` (`engines`).
- [Node 24 docs, SQLite](https://nodejs.org/docs/latest-v24.x/api/sqlite.html) mark it "Stability: 1.2 - Release candidate", so the API is moving towards stable.
- On Node v22.18.0, loading `node:sqlite` prints `ExperimentalWarning: SQLite is an experimental feature and might change at any time` to stderr. The root `skill-scope` script and the shebang of the installed command hide that warning (`docs/tech/cli.md` 1.2).

Reason: no new dependency (KISS, and nothing for the supply chain to check, OWASP A03), and no native module to build on each machine. The cost is an experimental API. The store uses only the constructor, `exec`, `prepare`, `run`, `get`, `all` and `close`, so a change in a later Node version stays inside one file. `DatabaseSync` is synchronous; each `StorageAdapter` method wraps its call in a Promise, and a thrown error becomes a rejection.

### 1.3 Database File

| Item | Rule |
| ---- | ---- |
| Default path | `defaultStorePath()`: `join(os.homedir(), '.skill-scope', 'skill-scope.db')` |
| Override | The caller passes another path to `openSqliteStorage(path)`. The CLI takes it from `--db <path>` (`docs/tech/cli.md`). There is no environment variable or config file |
| Folder | Created with `mkdir(dirname(path), { recursive: true, mode: 0o700 })` when missing. The mode of an existing folder is not changed |
| File | Created with mode `0600` (owner read and write only) before SQLite opens it, when missing, then set to mode `0600` on each open |

The file is `0600` and its folder `0700` because the stored output holds model-written text that can copy text from the Session (1.5).

### 1.4 Schema

The three tables are created on each open with `CREATE TABLE IF NOT EXISTS`:

```sql
CREATE TABLE IF NOT EXISTS grade_outputs (
  session_id TEXT PRIMARY KEY,
  output     TEXT NOT NULL  -- JSON.stringify(GradeOutput), as given to save
) STRICT;

CREATE TABLE IF NOT EXISTS grading_lock (
  id  INTEGER PRIMARY KEY CHECK (id = 1),  -- at most one row
  pid INTEGER NOT NULL                     -- process.pid of the grading run holding the lock
) STRICT;

CREATE TABLE IF NOT EXISTS uploaded_outputs (
  server     TEXT NOT NULL,  -- origin of the server, as in the daemon config (e.g. https://scope.example.com)
  session_id TEXT NOT NULL,  -- the Session id of a grade_outputs row the server stored or already had
  PRIMARY KEY (server, session_id)
) STRICT;
```

| Operation | SQL (parameterized) | Rule |
| --------- | ------------------- | ---- |
| `isGraded(sessionId)` | `SELECT 1 FROM grade_outputs WHERE session_id = ?` | `true` when a row exists |
| `save(output)` | `INSERT INTO grade_outputs (session_id, output) VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET output = excluded.output` | Stores `output` under `output.sessionId` and marks it graded |
| `list()` | `SELECT session_id, output FROM grade_outputs ORDER BY session_id` | Every saved output, parsed with `JSON.parse` |
| `acquireGradingLock()` | `BEGIN IMMEDIATE`; `SELECT pid FROM grading_lock WHERE id = 1`; `INSERT INTO grading_lock (id, pid) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET pid = excluded.pid`; `COMMIT` | Takes the lock unless a live process holds it (1.7) |
| `releaseGradingLock()` | `DELETE FROM grading_lock WHERE id = 1 AND pid = ?` | Removes the lock only when this process holds it |
| `listNotUploaded(server)` | `SELECT session_id, output FROM grade_outputs g WHERE NOT EXISTS (SELECT 1 FROM uploaded_outputs u WHERE u.server = ? AND u.session_id = g.session_id) ORDER BY session_id` | Every saved output not marked uploaded to `server`, parsed like `list()` |
| `markUploaded(server, sessionIds)` | `BEGIN`; per id `INSERT INTO uploaded_outputs (server, session_id) VALUES (?, ?) ON CONFLICT DO NOTHING`; `COMMIT` (rollback and rethrow on error) | Marks the ids uploaded to `server`; ids already marked stay marked; an empty array changes nothing |

- **Same Session id saved twice**: the later `save` replaces the earlier output. The table keeps one row per Session id, so `list()` returns one output per Session id, the newer one. This is the rule of `docs/tech/core.md` 1.5.
- `list()` returns rows ordered by Session id, so the output is the same on every run. `StorageAdapter` promises no order, and `@skill-scope/report` sorts the objects itself.
- There are exactly three tables, `grade_outputs`, `grading_lock` and `uploaded_outputs`, and no other column: no timestamps, no paths, no schema version. #42–#44 need none of them. The lock row holds only a process id.
- `uploaded_outputs` holds only a server origin and a Session id, so the daemon uploads each output once per server (`docs/tech/daemon.md` 1.6). It is keyed by server, so "uploaded" means "uploaded to this server": after `skill-scope connect` to another server, every output is pending again for that server. It has no foreign key; existing databases get the table on the next open, with no migration.
- Every value goes into SQL through `?` parameters, never by string concatenation (OWASP A05).

### 1.5 What Is Stored

Only the Grader's output is stored: `save` writes exactly the `GradeOutput` it is given (`docs/tech/grader.md` 3) and nothing taken from the Session itself. A `GradeOutput` holds no events, log lines or prompts. The grading lock row (1.7) holds only a process id. It can contain:

- `quote`s: model-written text of 1 to 1,000 characters, meant to copy the wording of a Rule File instruction or of a Skill's or Subagent's text. The Grader checks only their shape, not that they are found in the source, and stores them as the model gave them after masking fixed secret formats (`docs/tech/grader.md` 1.4, 1.5, 1.9), so a quote can hold any text copied from the Session;
- model-written `reason`, `cause` and `suggestion` text, which may echo text the model saw in the Session, stored after masking fixed secret formats (`docs/tech/grader.md` 1.9);
- the `failure` of a `grader_failed` result, built only from fixed phrases and field names (`docs/tech/grader.md` 1.6);
- Session ids, Skill and Subagent names, Rule File paths and `contentHash`, the Grader model, the prompt version, token usage and the estimated cost.

Storing this locally still satisfies the rule that raw Sessions never leave the machine: the file stays on the user's machine, with mode `0600` in a `0700` folder. The Runtime daemon uploads stored outputs only through the upload allowlist (`docs/dev/security.md` A06).

### 1.6 Errors

| Case | Result |
| ---- | ------ |
| The folder cannot be created, or the file cannot be opened or set to `0600` | `openSqliteStorage` throws that error |
| The file exists but is not a SQLite database | `openSqliteStorage` throws, at the latest when the table is created |
| A SQL statement fails (disk full, locked database) | The method rejects with that error |
| `acquireGradingLock` meets another write in progress | It throws `SQLITE_BUSY` (no `busy_timeout` is set, so it does not wait); the lock is not taken. The CLI treats it as a fatal error |
| A row's `output` is not valid JSON | `list()` and `listNotUploaded()` reject with the fixed message `stored output for Session <sessionId> is not valid JSON`; the row's text is not in the message |
| A method is called after `close()` | The method rejects with the `node:sqlite` error |

Error messages from the store never hold stored output text.

### 1.7 Grading Lock

Two grading runs on the same database at the same time would both see a Session as not graded and grade it twice. The grading lock allows one grading run per database at a time. `skill-scope grade` takes it before `runGrading` and releases it afterwards, and so does the Runtime daemon for each grading request (`docs/tech/daemon.md` 1.5); `skill-scope report` does not take it (`docs/tech/cli.md` 1.4, 1.6).

- **A row, not a lock file.** A lock file can be created atomically, but taking over a stale file cannot: two runs that both find a stale file can each delete it and create their own, and then both hold the lock. In the database, the check and the take run in one `BEGIN IMMEDIATE` transaction, which SQLite serializes across processes, so the stale takeover is atomic too. There is also no other file, path or file mode to handle.
- **Take**: `acquireGradingLock()` starts `BEGIN IMMEDIATE` and reads the row. When a row exists and its process is alive, it rolls back and returns `false`. Otherwise it writes `(1, process.pid)`, commits and returns `true`. On any error it rolls back and throws.
- **Alive check**: `process.kill(pid, 0)`, which sends no signal. No error, or `EPERM` (the process exists but belongs to another user), means alive; `ESRCH` means the process is gone.
- **Stale lock**: a grading run that crashed or was killed (Ctrl-C included; there are no signal handlers) leaves its row behind. The next `acquireGradingLock` finds its process gone and takes the lock over in the same transaction.
- **Release**: `releaseGradingLock()` deletes the row only when it holds `process.pid`, so a run never removes a lock that another process holds. The caller releases in a `finally`, after success and after an error, and only after its own `acquireGradingLock()` returned `true`: two callers in one process share a pid, so a refused caller's release would delete the holder's row. `close()` does not release the lock; the row stays until it is released or taken over as stale.
- No waiting, no timeout and no retry: a held lock makes `acquireGradingLock` return `false` at once.

### 1.8 Known Limitations

- **`report` during a grading run.** Two grading runs on one database cannot overlap (1.7), but a `report` can still run during a grading run; its `list` can fail with `SQLITE_BUSY` when it meets a `save` commit, and the CLI then exits with 1, so the user runs `report` again.
- **Pid reuse.** If the operating system gives the pid of a crashed grading run to a new, live process, the lock looks held until that process ends. This is accepted for now.
- **Experimental API.** `node:sqlite` is Stability 1.1 on Node 22 (1.2), so a Node update can change it; the store's use of it is kept to one file.
- **Symlinks at the database path.** The store follows a symlink or hard link at the database path, so a `--db` path inside a folder that other users can write to is not safe. The default path is not affected.
- **No migrations.** An output saved by an older Grader is returned as it was saved. `@skill-scope/report` already reads outputs without `quote`, `cause` or `suggestion` (`docs/tech/report.md` 1.3, 1.6), and an output saved before `estimatedCostUsd` existed has none and is read as 0 (`docs/tech/report.md` 1.4).

### 1.9 Notes

- The store implements `StorageAdapter` from `packages/core/src/storage.ts` (`docs/tech/core.md` 1.5).

## 2. Internal Flow

```mermaid
flowchart LR
  A[path] --> B[mkdir folder, 0700]
  B --> P[create file 0600 if missing]
  P --> C[new DatabaseSync]
  C --> D[chmod file 0600]
  D --> E[CREATE TABLE IF NOT EXISTS]
  E --> F[SqliteStorage]
  F -->|isGraded| G[(grade_outputs)]
  F -->|save: upsert| G
  F -->|list: JSON.parse each row| G
  F -->|acquire / release lock| L[(grading_lock)]
  F -->|listNotUploaded / markUploaded| U[(uploaded_outputs)]
```

1. `openSqliteStorage(path)` creates the folder, creates the file as `0600` when missing, opens the database, sets the file mode and creates the three tables (1.3, 1.4).
2. `isGraded`, `save` and `list` each run one prepared statement (1.4).
3. `acquireGradingLock` checks and takes the lock in one transaction; `releaseGradingLock` deletes the row this process holds (1.7).
4. `listNotUploaded` lists the outputs not marked uploaded to a server; `markUploaded` marks Session ids uploaded to it in one transaction (1.4).
5. `close()` closes the database.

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
  /** Takes the grading lock of this database (1.7). `false` when a live process holds it. Throws on SQL errors. */
  acquireGradingLock(): boolean;
  /** Releases the grading lock if this process holds it. */
  releaseGradingLock(): void;
  /** Every saved output whose Session id is not marked uploaded to `server`, ordered by Session id. */
  listNotUploaded(server: string): Promise<GradeOutput[]>;
  /** Marks these Session ids uploaded to `server`. Ids already marked stay marked. */
  markUploaded(server: string, sessionIds: string[]): Promise<void>;
  close(): void;
}
```

- `openSqliteStorage` is synchronous because `DatabaseSync` is; it throws on failure (1.6).
- The three `StorageAdapter` methods, `listNotUploaded` and `markUploaded` return Promises and report errors as rejections. `acquireGradingLock` and `releaseGradingLock` are synchronous, like `openSqliteStorage`, and throw on failure.
- `index.ts` exports `openSqliteStorage`, `defaultStorePath` and the `SqliteStorage` type.

## 4. Class Architecture

### 4.1 Modules

| Module | Responsibility |
| ------ | -------------- |
| `sqlite-storage.ts` | `openSqliteStorage()`, `defaultStorePath()`, the grading lock, the uploaded Session ids and the `SqliteStorage` type |
| `index.ts` | Exports |

Plain functions and data only: `openSqliteStorage` returns an object of eight functions over one `DatabaseSync`.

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
| Unit | Each test uses a fresh temporary folder. An empty store `list`s `[]`. An unknown Session id is not graded; it is graded after `save`. A graded output and a skipped output round-trip deep-equal, quotes included. Saving the same Session id twice leaves one row, and `list` gives only the newer output. Results survive `close()` and reopening the same path. A missing nested folder is created; the folder is `0700` and the file `0600`. A Session id holding `'`, `;` and `--` round-trips (parameterized SQL). The database holds exactly three tables, `grade_outputs` with exactly the columns `session_id` and `output`, `grading_lock` with exactly `id` and `pid`, and `uploaded_outputs` with exactly `server` and `session_id` (read from `sqlite_master` and `pragma table_info`), so nothing else from a Session can be stored. `list` is ordered by Session id. `defaultStorePath()` is under `os.homedir()` | `packages/store/src/sqlite-storage.test.ts` |
| Unit (rejected) | A row whose `output` is not valid JSON, written directly with SQL, makes `list` reject with the fixed message, which holds the Session id but no row text. A file that is not a SQLite database makes `openSqliteStorage` throw. A method called after `close()` rejects | `packages/store/src/sqlite-storage.test.ts` |
| Unit (lock) | An empty lock is taken (`true`) and the row holds `process.pid`. A second store opened on the same path gets `false` while the first holds it, and `true` after the first releases it. A row holding the pid of a child process that has exited (`spawnSync(process.execPath, ['-e', ''])`) is taken over as stale. `releaseGradingLock` leaves a row holding another pid in place. The lock stays after `close()` until released. `isGraded`, `save` and `list` work while another store holds the lock | `packages/store/src/sqlite-storage.test.ts` |
| Unit (uploaded) | A fresh store lists every saved output as not uploaded, by Session id. A marked id is gone for that server only, still listed for another server and still in `list()`. Marking an id twice keeps one row. Ids holding `'`, `;` and `--` are marked and filtered like any other. Marks survive `close()` and reopening. `markUploaded` with an empty array changes nothing. A corrupt row makes `listNotUploaded` reject with the fixed message and no row text. Both reject after `close()` | `packages/store/src/sqlite-storage.test.ts` |
| Integration | `runGrading` from `@skill-scope/core` with fake steps and the SQLite store: a Session saved in one grading run is not read again in the next | `packages/store/src/sqlite-storage.test.ts` |

No test touches the real `~/.skill-scope` folder. Test outputs carry a fixed marker in a `reason` so tests can check that error messages never hold it.
