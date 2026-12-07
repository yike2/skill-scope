# Core

`@skill-scope/core` selects the Sessions to grade in a run from the listed Session logs. It reads only each log's last-modified time, never its content, and sends nothing over the network.

## 1. Functional Definition

### 1.1 Responsibilities

| Does | Does not |
| ---- | -------- |
| Take the main Session log paths that the agent's log listing returns (`<project>/<sessionId>.jsonl`) | Find the log paths; agent-specific log locations stay in that agent's Session Reader code |
| Read each log's last-modified time | Read or parse a log's content (Session Reader) |
| Skip logs that are too old, changed too recently or already graded | Decide how graded Sessions are stored; it takes a plain `isGraded(sessionId)` check |
| Return the selected Sessions newest first, at most `limit` of them, plus warnings | Validate the option values; the caller owns user input |

### 1.2 Selection Rules

| Option | Default | Rule |
| ------ | ------- | ---- |
| `days` | `7` | A log whose last-modified time is more than `days` days before `now` is skipped. Exactly `days` days old is kept |
| `skipChangedWithinMinutes` | `30` | A log changed less than `skipChangedWithinMinutes` minutes before `now` is skipped, since the Session may still be in use. Exactly that many minutes old is kept. A last-modified time after `now` counts as just changed |
| `limit` | `20` | At most `limit` Sessions are returned |
| `isGraded` | required | A Session for which `isGraded(sessionId)` returns or resolves to `true` is skipped |
| `now` | current time | The time the rules above are measured from |

- The Session id is the log's file stem: `<project>/<sessionId>.jsonl` gives `<sessionId>`.
- The selected Sessions are ordered by last-modified time, newest first. Logs with the same time keep their input order.
- A path given twice is selected once. The same Session id at two paths is selected once, at the path with the newer log.
- `limit` counts only Sessions that are not graded: graded Sessions are skipped before the limit is applied.
- `isGraded` is called only for logs inside the time window, newest first, and no longer once `limit` Sessions are selected.

### 1.3 Warnings and Errors

| Case | Result |
| ---- | ------ |
| A log's last-modified time cannot be read (missing, no permission) | Log skipped, warning `{ path, reason: 'cannot read last-modified time (<code>)' }` with the error code, such as `ENOENT` |
| `isGraded` throws or rejects | `selectSessions` rejects with that error; a run must not grade Sessions whose graded state is unknown |

A warning holds the path and a short fixed reason with the error code only. It never holds Session content.

## 2. Internal Flow

```mermaid
flowchart LR
  A[Log paths] --> B[Read last-modified time]
  B -->|cannot read| W[Warning]
  B --> C{Inside the time window?}
  C -->|no| X[Skipped]
  C -->|yes| D[Newest first, repeats dropped]
  D --> E{isGraded?}
  E -->|yes| X
  E -->|no| F[Selected, until limit]
```

1. Read the last-modified time of each distinct path. A failure becomes a warning and the path is skipped.
2. Keep the logs inside the time window (1.2).
3. Sort newest first and drop repeated paths and Session ids, keeping the first.
4. Walk the list, skip each Session that `isGraded` reports as graded, and stop once `limit` Sessions are selected.

## 3. External Interface

```ts
function selectSessions(paths: string[], options: SelectOptions): Promise<Selection>;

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

`selectSessions` rejects only when `isGraded` throws or rejects (1.3). Every other problem is a warning.

## 4. Class Architecture

### 4.1 Modules

| Module | Responsibility |
| ------ | -------------- |
| `select-sessions.ts` | `selectSessions()` and its types |
| `index.ts` | Exports `selectSessions` and the types |

### 4.2 Directory Layout

```text
packages/core/
├── package.json        # @skill-scope/core, no runtime dependencies
├── tsconfig.json
└── src/
    ├── select-sessions.ts
    ├── select-sessions.test.ts
    └── index.ts
```

## 5. Test Plan

| Type | Coverage | Location |
| ---- | -------- | -------- |
| Unit | Logs older than `days` and changed within `skipChangedWithinMinutes` are skipped, with both boundaries kept; a last-modified time after `now` is skipped; graded Sessions are skipped, with `isGraded` returning a boolean or a Promise; `isGraded` is not called outside the time window or after `limit` is reached; `limit` keeps the newest and counts only Sessions that are not graded; newest-first order and ties in input order; repeated paths and repeated Session ids; a missing log and a log in a folder without permission give a warning without Session content; `isGraded` rejecting rejects the call; defaults of 7 days, 30 minutes and 20 measured from the current time; empty input | `packages/core/src/select-sessions.test.ts` |

Tests use temporary folders with logs whose last-modified times are set with `utimes`, and a fake `isGraded`. Log content is a fixed marker line that must never appear in the result.
