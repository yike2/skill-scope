# Core

`@skill-scope/core` runs a grading run: it lists the Claude Code Session logs, selects the Sessions to grade, reads each one with the Session Reader, grades it with the Grader and saves the Evaluation Results through a storage adapter, reports how far the run is, and stops starting Sessions once the run's estimated cost reaches the spending cap. The CLI starts a grading run with one call. Core sends nothing over the network; the Grader's model call is the Grader's own (`docs/tech/grader.md`).

## 1. Functional Definition

### 1.1 Responsibilities

| Does | Does not |
| ---- | -------- |
| Run the steps of a grading run in order: list, select, read, grade, save (`runGrading`) | Find log paths and Session ids or parse a log (Session Reader), or judge a Session (Grader) |
| Select the Sessions to grade from the listed main Session logs (Session id and path, from the Session Reader) by each log's last-modified time and graded state (`selectSessions`) | Read a log's content during selection |
| Define the storage adapter interface (has this Session been graded, save its Evaluation Results, list the saved ones) and an in-memory version for tests | Store anything itself; the real storage is built against the interface |
| Report each Session that fails, and keep grading the others | Retry or run Sessions in parallel |
| Report how many selected Sessions are done (`onProgress`, 1.4) | Print or send the progress; the caller does |
| Stop starting new Sessions once the estimated cost of the run reaches `maxCostUsd`, and report the rest as not started | Decide the cap's default; the caller sets it |
| Return the selected Sessions newest first, at most `limit` of them, plus warnings | Validate the option values; the caller owns user input |

### 1.2 Selection Rules

| Option | Default | Rule |
| ------ | ------- | ---- |
| `days` | `7` | A log whose last-modified time is more than `days` days before `now` is skipped. Exactly `days` days old is kept |
| `skipChangedWithinMinutes` | `30` | A log changed less than `skipChangedWithinMinutes` minutes before `now` is skipped, since the Session may still be in use. Exactly that many minutes old is kept. A last-modified time after `now` gives a negative age, so it is skipped by this rule too |
| `limit` | `20` | At most `limit` Sessions are returned |
| `isGraded` | required | A Session for which `isGraded(sessionId)` returns or resolves to `true` is skipped |
| `now` | current time | The time the rules above are measured from |

- The Session id is the one the Session Reader listed with the log; selection never derives it from the path.
- The selected Sessions are ordered by last-modified time, newest first. Logs with the same time keep their input order.
- `limit` counts only Sessions that are not graded: graded Sessions are skipped before the limit is applied.

### 1.3 Selection Warnings and Errors

| Case | Result |
| ---- | ------ |
| A log's last-modified time cannot be read (missing, no permission) | Log skipped, warning `{ path, reason: 'cannot read last-modified time (<code>)' }` with the error code, such as `ENOENT`, or `(unknown)` when the error has no code |
| `isGraded` rejects | `selectSessions` rejects with that error; a run must not grade Sessions whose graded state is unknown |

A warning holds the path and a short fixed reason with the error code only. It never holds Session content.

### 1.4 Grading Run Rules

- `runGrading` passes `now`, `days`, `skipChangedWithinMinutes` and `limit` to `selectSessions` as given, and wires `isGraded` to the storage adapter. An omitted option keeps the selection default.
- Selected Sessions are read, graded and saved one at a time, newest first.
- A Session id already seen in this grading run is not read again, without a warning, whatever happened to the first copy, so the newest copy is the one graded. Such a copy still counts toward `limit` in selection.
- The model: a given `model` is passed to every `grade` call as it is and never checked or replaced. Without one, `pickModel` (default `pickDefaultModel()`, `docs/tech/grader.md` 1.10) is called once, lazily, right before the first `grade` call (after the cap check and after the first Session was read), and every Session of the run is graded with the model it returns. So a run with nothing selected, or whose reads all fail or whose cap is 0, makes no check call. A rejection of `pickModel` rejects the run (1.4 errors table). The check's cost is not counted in the estimated cost or toward the cap. `GradingRun.model` is set only when the model was picked.
- `grade` is called with `{ model, onNoCost }`. Its output, a graded or a skipped Session, is saved as it is: the stored shape is the Grader's `GradeOutput`, which `@skill-scope/report` reads.
- A graded Session with no Evaluation Results (no objects to grade) is saved, so it is graded and not read again in later grading runs.
- A skipped Session (`session_too_long`) is saved too: the Grader made no model calls, and the same log would be skipped again in every later grading run while taking a place under `limit`.
- A graded Session whose Evaluation Results are all `cannotJudgeCause: 'grader_failed'` (at least one) is a grade failure: no model call gave a usable answer, for example because the model could not be reached, so it is reported as `grade_failed`, not saved, and graded again in the next grading run.
- A graded Session with some `grader_failed` Evaluation Results and some others is saved as it is, so the calls that succeeded are not paid for again.
- Spending cap: after each `grade` call that resolves, the output's `estimatedCostUsd` (0 when absent or for a skipped output) is added to the run's estimated cost. This counts a `grade_failed` output too: its calls returned and may have cost money. A read failure and a rejected `grade` add 0.
- Before reading each selected Session (after the repeated-id check), when `maxCostUsd` is set and the estimated cost has reached it, the Session is not read and goes to `notStarted`; every later Session goes there too. The check compares whole cents, `Math.round(spent * 100) >= Math.round(maxCostUsd * 100)`, so a floating-point sum such as `0.7 + 0.1` reaches a `0.8` cap. Costs are summed unrounded.
- The Session in progress when the estimated cost passes the cap finishes and is saved, so a run can exceed the cap by at most one Session's estimated cost. `maxCostUsd: 0` starts no Session. Without `maxCostUsd` there is no cap.
- A Session in `notStarted` is not saved, so the next grading run selects it again.
- `onNoCost`, which the Grader calls once per model answer without a usable cost, adds 1 to `answersWithoutCost`; answers of a `grade_failed` output count too.
- Progress: `onProgress`, when given, is called with `{ done, total }`. `total` is the number of distinct Session ids selection returned (a repeated id counts once), so at most `limit`. `done` is the selected Sessions the run has finished with: saved, failed (`read_failed`, `grade_failed`) or left in `notStarted` by the cap.
- `onProgress` is called right before each Session is read (after the repeated-id check and the cap check), with `done` = Sessions saved or failed so far, and once after the last selected Session with `done = total`: Sessions left out by the cap count as done for this run, so the last report is always full. A run of 2 reports `0/2`, `1/2`, `2/2`; `maxCostUsd: 0` with 2 selected reports only `2/2`. The first report comes before `pickModel`.
- With nothing selected (`total` 0) there is no call. When `runGrading` rejects (listing, selection, `pickModel` or `save`), the final call is not made. `onProgress` must not throw: a throw rejects `runGrading` like a `save` failure.

| Case | Result |
| ---- | ------ |
| Listing rejects (projects folder cannot be read) | `runGrading` rejects with that error; nothing is read |
| `selectSessions` rejects (`isGraded` rejected) | `runGrading` rejects with that error; nothing is read |
| A Session cannot be read (the Session Reader rejects) | Reported as `{ sessionId, path, reason: 'read_failed' }`; not graded, not saved; the next Session goes on |
| A Session cannot be graded (`grade` rejects, or every Evaluation Result is `grader_failed`) | Reported as `{ sessionId, path, reason: 'grade_failed' }`; not saved, so not graded; the next Session goes on |
| `pickModel` rejects (no default model is available, or the check failed) | `runGrading` rejects with that error; the read Session is not graded, not saved and not reported as failed, so a later run selects it again |
| The storage adapter's `save` rejects | `runGrading` rejects with that error; no later Session is read, so no more model calls are paid for results that cannot be stored |
| Listing and selection warnings | Returned in `warnings` as they are, listing warnings first |

The result of a grading run holds only Session ids, paths, the grade status, the fixed failure codes, the Sessions not started (ids and paths), the estimated cost, the count of answers without a cost, the picked model alias and the listing and selection warnings, which hold paths and error codes only. It never holds Session content, model output or error messages; the error of a failed Session is dropped. A failed Session's partial data is never passed on.

### 1.5 Storage Adapter

| Operation | Rule |
| --------- | ---- |
| `isGraded(sessionId)` | Resolves to `true` once a `GradeOutput` with that `sessionId` was saved |
| `save(output)` | Stores the `GradeOutput` as it is and marks `output.sessionId` graded. A later `save` with the same `sessionId` replaces the earlier output |
| `list()` | Resolves to every saved `GradeOutput`, one per Session id, as it was saved, in no promised order. It is for reading the Evaluation Results back for a report (`buildReport` in `@skill-scope/report`); `runGrading` does not call it |

The in-memory storage adapter keeps the saved outputs in a `Map` by Session id, one map per adapter. It is for tests; the real storage keeps Evaluation Results on the user's machine and never receives raw Session content, because a `GradeOutput` holds none.

## 2. Internal Flow

### 2.1 Grading Run

```mermaid
flowchart LR
  A[List logs] --> B[Select Sessions]
  S[(Storage adapter)] -->|isGraded| B
  B --> C{Id seen in this run?}
  C -->|yes| X[Not read: repeated id]
  C -->|no| K{Cap reached?}
  K -->|yes| N[Not started]
  K -->|no| R[Progress: done of total] --> D[Read Session]
  D -->|rejects| F[Failed: read_failed]
  D --> M{Model picked or given?}
  M -->|no| P[pickModel once]
  P -->|rejects| Z[runGrading rejects]
  P --> E
  M -->|yes| E[Grade]
  E -->|rejects or all grader_failed| G[Failed: grade_failed]
  E --> H[Save output]
  H --> S
  H -.->|after the last Session| Q[Progress: total of total]
```

1. List the main Claude Code Session logs with their Session ids (`listClaudeCodeSessions`).
2. Select the Sessions to grade (2.2), with `isGraded` from the storage adapter.
3. For each selected Session, newest first: pass over it if its id was already seen in this grading run, put it in `notStarted` if the run's estimated cost has reached the spending cap, else report progress (1.4), read it, pick the model if none was given and none was picked yet (1.4), grade it, add its estimated cost and save the output. A read or grade failure is reported and the next Session goes on (1.4). After the last selected Session, report `done = total`.
4. Return the saved, failed and not-started Sessions, the estimated cost, the count of answers without a cost, the warnings and the picked model, if any.

### 2.2 Selection

```mermaid
flowchart LR
  A[Listed Sessions] --> B[Read last-modified time]
  B -->|cannot read| W[Warning]
  B --> C{Inside the time window?}
  C -->|no| X[Skipped]
  C -->|yes| D[Newest first]
  D --> E{isGraded?}
  E -->|yes| X
  E -->|no| F[Selected, until limit]
```

1. Read the last-modified time of each listed log. A failure becomes a warning and the log is skipped.
2. Keep the logs inside the time window (1.2).
3. Sort newest first.
4. Walk the list, skip each Session that `isGraded` reports as graded, and stop once `limit` Sessions are selected.

## 3. External Interface

```ts
function runGrading(options: RunGradingOptions): Promise<GradingRun>;

// now, days, skipChangedWithinMinutes and limit are passed to selectSessions
interface RunGradingOptions extends Omit<SelectOptions, 'isGraded'> {
  model?: string; // passed to grade() as { model, onNoCost }; absent: picked once by pickModel, right before the first grade
  storage: StorageAdapter;
  maxCostUsd?: number; // spending cap of this run in US dollars; absent: no cap

  // The steps, replaceable in tests; each defaults to the real one
  listSessions?: () => Promise<{ sessions: ListedSession[]; warnings: Warning[] }>; // default: listClaudeCodeSessions()
  readSession?: (path: string) => Promise<Session>; // default: readClaudeCodeSession
  gradeSession?: (session: Session, options: GradeOptions) => Promise<GradeOutput>; // default: grade
  pickModel?: () => Promise<string>; // default: pickDefaultModel(); used only when model is absent

  onProgress?: (progress: GradingProgress) => void; // before each Session is read and once after the last (1.4); must not throw
}

interface GradingProgress {
  done: number; // selected Sessions saved, failed or left out by the cap
  total: number; // distinct selected Session ids
}

interface GradingRun {
  saved: SavedSession[]; // newest first
  failed: FailedSession[]; // newest first
  notStarted: SelectedSession[]; // not started because the cap was reached, newest first; left for a later run
  estimatedCostUsd: number; // of every output grade returned in this run, saved or not, in US dollars
  answersWithoutCost: number; // model answers that gave no usable cost (counted as 0), from the Grader's onNoCost
  warnings: (Warning | SelectionWarning)[]; // listing warnings, then selection warnings
  model?: string; // the picked model; absent with an explicit model and when no Session reached grade
}

interface SavedSession {
  sessionId: string;
  path: string;
  status: 'graded' | 'skipped'; // the status of the saved GradeOutput
}

interface FailedSession {
  sessionId: string;
  path: string;
  reason: 'read_failed' | 'grade_failed';
}

interface StorageAdapter {
  isGraded(sessionId: string): Promise<boolean>;
  save(output: GradeOutput): Promise<void>; // marks output.sessionId graded
  list(): Promise<GradeOutput[]>; // every saved output, one per Session id, for a report
}

function createMemoryStorage(): MemoryStorage;

interface MemoryStorage extends StorageAdapter {
  outputs: ReadonlyMap<string, GradeOutput>; // by Session id
}

function selectSessions(listed: ListedSession[], options: SelectOptions): Promise<Selection>;

interface SelectOptions {
  isGraded: (sessionId: string) => boolean | Promise<boolean>;
  now?: Date; // default: current time
  days?: number; // default 7
  skipChangedWithinMinutes?: number; // default 30
  limit?: number; // default 20
}

interface Selection {
  sessions: SelectedSession[]; // newest first
  warnings: SelectionWarning[];
}

interface SelectedSession {
  sessionId: string;
  path: string;
}

interface SelectionWarning {
  path: string;
  reason: string;
}
```

- `Session`, `ListedSession` and `Warning` come from `@skill-scope/session-reader`; `GradeOptions` and `GradeOutput` from `@skill-scope/grader`.
- `runGrading` rejects only when listing, selection, `pickModel`, `save` or `onProgress` throws or rejects (1.4). A failed Session is reported, never a rejection.
- `selectSessions` rejects only when `isGraded` rejects (1.3). Every other problem is a warning.
- The step options are the only seam for tests: they let a test make reading, grading or the model pick fail without unreadable files or a model. There is no other way to swap a step.

## 4. Class Architecture

### 4.1 Modules

| Module | Responsibility |
| ------ | -------------- |
| `run-grading.ts` | `runGrading()` and its types |
| `storage.ts` | The `StorageAdapter` interface and `createMemoryStorage()` |
| `select-sessions.ts` | `selectSessions()` and its types |
| `index.ts` | Exports `runGrading`, `createMemoryStorage`, `selectSessions` and the types, `GradingProgress` included |

Plain functions and data only. The storage adapter is an interface of three functions; the in-memory version is a function that returns them over a `Map`.

### 4.2 Directory Layout

```text
packages/core/
├── package.json        # @skill-scope/core; depends on @skill-scope/session-reader and @skill-scope/grader (workspace)
├── tsconfig.json
└── src/
    ├── run-grading.ts
    ├── run-grading.test.ts
    ├── storage.ts
    ├── storage.test.ts
    ├── select-sessions.ts
    ├── select-sessions.test.ts
    └── index.ts
```

## 5. Test Plan

| Type | Coverage | Location |
| ---- | -------- | -------- |
| Unit | Grading run, with fake steps and the in-memory storage adapter: each selected Session is read, graded with the model and saved newest first, with the output stored as it is; the Session id comes from the listing, not the file name; a Session already graded is not read again; a Session id in two project folders is graded once, from the newest copy, and is not read again when the newest copy fails to read; a Session that fails to read, one that fails to grade and one whose Evaluation Results (a Skill and a Rule File) are all `grader_failed` are reported, not saved and do not stop the others; a Session with some `grader_failed` results, a skipped Session and a graded Session with no results are saved; listing and selection warnings pass through; the selection options pass through and omitted ones keep the selection defaults; the result holds no Session content, model output or error message; listing, `isGraded` or `save` rejecting rejects the call with that error; by default the Claude Code projects folder under `HOME` is listed and read; `grade` gets `{ model, onNoCost }`; spending cap: without `maxCostUsd` every Session is graded and the estimated cost summed, a cap reached mid-run or exactly leaves the rest in `notStarted` newest first and unread while the Session in progress finishes over it, `maxCostUsd: 0` reads nothing, a `grade_failed` output counts toward it, a read failure, a rejected `grade`, an output without `estimatedCostUsd` and a skipped output add 0, a repeated id after the cap is listed once, a Session left in `notStarted` is graded by a later run, `notStarted` holds only ids and paths, the cap compares whole cents (`0.7 + 0.1` reaches `0.8`, 79 cents does not); `answersWithoutCost` sums the `onNoCost` calls across Sessions; the model: an explicit model (`haiku` included) is passed to every `grade` and never picked, with no `model` in the result; without one, `pickModel` is called once, after the first read and before the first `grade`, also after a failed first read and around a failed grade, every Session gets the picked model and `run.model` holds it; by default the Grader's `pickDefaultModel` (mocked) is called with no argument; **filtered out**, with no pick and no `model` in the result: nothing listed, every Session already graded, too old or changed too recently, every read failing, and `maxCostUsd: 0`; a rejected pick rejects the run with that error, nothing graded, saved or failed, and a later run grades the Session; progress: 3 selected Sessions report `0/3`, `1/3`, `2/3`, `3/3` in order, each before-read call before that Session's read; a `read_failed`, a `grade_failed` (also all `grader_failed`) and a skipped Session advance `done`; without `onProgress` the run is unchanged; an `onProgress` that throws rejects the run; **filtered out**: a Session id listed twice counts once in `total` and gets one call, nothing selected (too old, changed too recently or already graded) makes no call, a cap reached after the first of 3 reports `0/3` then `3/3`, `maxCostUsd: 0` with 2 selected reports only `2/2`, `save` rejecting makes no final call, a rejected pick reports only `0/n` | `packages/core/src/run-grading.test.ts` |
| Unit | In-memory storage adapter: nothing graded at first; `save` marks the output's Session id graded and keeps the output as it is; two adapters share nothing; `list` gives `[]` when empty, every saved output as saved, and only the newer output when a Session id is saved twice | `packages/core/src/storage.test.ts` |
| Unit | Selection: logs older than `days` and changed within `skipChangedWithinMinutes` are skipped, with both boundaries kept; a last-modified time after `now` is skipped; graded Sessions are skipped, with `isGraded` returning a boolean or a Promise; each Session id is taken from the listing, not the file name; `limit` keeps the newest and counts only Sessions that are not graded; newest-first order and ties in input order; a missing log gives a warning without Session content; `isGraded` rejecting rejects the call; defaults of 7 days, 30 minutes and 20 measured from the current time; empty input | `packages/core/src/select-sessions.test.ts` |

Tests use temporary folders with logs whose last-modified times are set with `utimes`, since selection reads them. Log content, fake model output and fake error messages carry fixed markers that must never appear in a result. No test calls a model: `pickDefaultModel` is mocked.
