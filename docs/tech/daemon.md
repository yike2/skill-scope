# Runtime Daemon

`skill-scope connect` and `skill-scope daemon` in `packages/cli` are the machine side of Runtime connected mode. `connect` saves the server and a Runtime token once, got by authorizing the machine in the browser or read from a prompt or stdin; `daemon` keeps a WebSocket to the server open, grades on the machine when a run is started on the web page, and uploads the Grader outputs through the upload allowlist. Raw Sessions never leave the machine (PRD §5).

## 1. Functional Definition

### 1.1 Responsibilities

| Does | Does not |
| ---- | -------- |
| `connect`: check the server URL, get a Runtime token by browser authorization (1.2) or read one, read the upload consent, save them (1.2, 1.3) | Start grading on its own: only a `grade` message from the server starts a run (PRD §5) |
| Keep the WebSocket to the server open, answer pings, reconnect with backoff, stop on a refused or revoked token (1.4) | Read Sessions again before upload, or check that a quote is found in the source |
| Grade on request with the CLI's grading run, the local store and the CLI's default spending cap (1.5) | Run as a system service or start at login |
| Upload every output not uploaded yet through the upload allowlist (1.6) | Keep the token in the OS keychain, take a spending cap from the server, or `disconnect` |
| Remember which outputs it uploaded to which server (`docs/tech/store.md` 1.4) | Upload outputs of CLI runs made with `--db <other path>` |

### 1.2 `connect`

```text
skill-scope connect --server <url> [--name <name>] [--with-token]
```

| stdin | `--with-token` | Mode |
| ----- | -------------- | ---- |
| TTY | no | Browser authorization |
| TTY | yes | Token: hidden prompt |
| Piped | no or yes | Token: first line of stdin |

| Step | Rule |
| ---- | ---- |
| Server URL | `checkServerUrl`: `https`, or `http` only for the hosts `localhost`, `127.0.0.1` and `[::1]`; no user name or password, path `/` only, no query and no fragment. The origin is saved. Any other URL is a usage error (exit 2) that does not echo the value |
| `--name` check | First, before anything is read or sent: `--name` outside browser mode (with `--with-token`, or with piped stdin) gives stderr `skill-scope: --name is only for the browser authorization; leave it out with --with-token or piped stdin` and the usage, exit 2. The name is never echoed |
| Token: browser mode | The browser authorization below; the token comes from the poll answer |
| Token: token mode | On a TTY: the prompt `Runtime token: ` on stderr and a hidden line (readline over a muted output). Piped stdin: the first line of the input. Trimmed. Never from argv: `--token`, `--with-token=<value>` and a positional are usage errors |
| Token check | `isRuntimeToken`: `/^ssr_[A-Za-z0-9_-]{43}$/` (`docs/tech/web.md` 1.3). In token mode, else stderr `skill-scope: the input is not a Runtime token; copy it from the Runtimes page`, exit 2, nothing written and the input never echoed |
| Consent | After the token, in both modes. On a TTY: `Upload the model-written text of Evaluation Results (quote, reason, cause, suggestion)? It can hold text from your Sessions. This also covers results saved by earlier "skill-scope grade" runs: the daemon uploads every result not uploaded yet. [y/N] ` on stderr; `y` or `yes` (trimmed, any case) is yes, anything else (empty, EOF) is no. Piped stdin: no prompt, no. The consent covers every output the daemon uploads, including those saved by earlier local `grade` runs (1.6). What the consent allows is the upload allowlist (`docs/dev/security.md` A06) |
| Save | `writeConfig(defaultConfigPath(), …)` (1.3), replacing any earlier file. The token from the browser is saved like a pasted one. Running `connect` again is the way to change the server, the token or the consent |
| Output | Browser mode first prints stdout `Connected to the account <email>.` as soon as the token is collected, before the consent prompt, so the user sees which account the machine joins (`docs/dev/security.md` A07). Then stdout `Saved the connection to <origin>. Model-written text will be uploaded.` (or `will not be uploaded.`), then `Run "skill-scope daemon" to connect.`, exit 0. The token and the device code are never printed |
| Ctrl-C at a prompt | The read rejects with code `ABORT_ERR`; nothing is written; `skill-scope: connect failed (ABORT_ERR)`, exit 1. In browser mode the Runtime was created on the server when the token was collected, so Ctrl-C at the consent prompt, or a write that fails, leaves it on `/runtimes`, offline, with no machine holding its token; the user can revoke it there |
| EOF at a prompt | Reads as an empty line, so `connect` returns instead of waiting |

**Browser authorization** (`authorizeInBrowser` in `authorize.ts`; the server side is `docs/tech/web.md` 1.3). Every request is `POST` with `content-type: application/json`, no `Authorization` header, `redirect: 'error'` and a 10 s timeout. The body of every answer that is not `200` or `201` is cancelled unread; no server text is printed except `userCode`, `verificationUri` and `email`, all through the CLI's control-character stripping (`docs/tech/cli.md` 1.6).

| Step | Rule |
| ---- | ---- |
| Name | `--name` as given, else `defaultRuntimeName()`: `os.hostname()` with `\p{Cc}` and `\p{Cf}` characters removed, trimmed, cut to 100 UTF-16 units and trimmed again; `skill-scope machine` when nothing is left |
| Create | `POST /api/authorizations` with `{ name }`. No retry. `fetch` throws (network, timeout, a redirect) → stderr `skill-scope: could not reach the server`, exit 1. `400` → `skill-scope: the server refused the Runtime name; give one of 1 to 100 characters with --name`, exit 2 (the name is not echoed). Any other status but `201` → `skill-scope: unexpected answer from the server (HTTP <status>)`, exit 1 |
| Created answer | Checked: `deviceCode` matches `/^[A-Za-z0-9_-]{43}$/`, `userCode` matches `/^[A-Z]{4}-[A-Z]{4}$/`, `verificationUri` and `verificationUriComplete` are strings, `interval` an integer from 1 to 60, `expiresIn` an integer from 1 to 3600 (so a hostile server cannot make a hot loop or an endless wait). Else `skill-scope: unexpected answer from the server`, exit 1 |
| Print | stderr `To connect this machine, open <verificationUri> and enter the code <userCode>.`, `Authorize only if the page shows this same code.`, `Waiting for authorization...` |
| Open | `authorizePageHref(verificationUriComplete, server)`: the URL's normalised `href` when it parses, its origin is the `--server` origin and its path is exactly `/authorize`; then `openInBrowser(href)`. Otherwise nothing is opened and nothing more is printed. `openInBrowser` runs `spawn('open', [href])` on macOS and `spawn('xdg-open', [href])` on Linux when `DISPLAY` or `WAYLAND_DISPLAY` is non-empty, with `stdio: 'ignore'`, no shell, an ignored `error` event and `unref()`; nothing on other platforms. A failure to open is silent: the printed URL and code are enough |
| Poll | `POST /api/authorizations/token` with `{ deviceCode }`. The deadline is `now() + expiresIn` s by the CLI's own clock. Each round waits `interval` s first; at or after the deadline no poll is sent (it could only answer expired) and the expired message below is printed |
| Poll answer | `fetch` throws (network, timeout, a redirect) or a `5xx` → next round. `200 pending` → next round. `200 authorized` with a token that passes `isRuntimeToken` and a non-empty string `email` holding no `\p{Cc}` or `\p{Cf}` character → the token and email. `200 denied` → `skill-scope: the request was denied on the web page; nothing was saved`. `200 expired` → `skill-scope: the request expired; run "skill-scope connect --server <url>" again`. `200 used` → `skill-scope: the token of this request was already collected; run "skill-scope connect --server <url>" again`. Any other status (`400`, `404`, `429`, …) → `skill-scope: unexpected answer from the server (HTTP <status>)`; any other `200` body (not JSON, an unknown status, `authorized` without a valid token or email) → `skill-scope: unexpected answer from the server`. Each ending but success is exit 1 with nothing written |

Ctrl-C while polling ends the process (there is no handler); nothing is written, and an uncollected request creates no Runtime.

The `/runtimes` page (#88) gives the user these commands: the install command (`docs/tech/cli.md` 1.2), then `skill-scope connect --server <origin> --with-token`, then paste the token at the prompt (never on the command line), then `skill-scope daemon`.

### 1.3 Config File

| Item | Rule |
| ---- | ---- |
| Path | `defaultConfigPath()`: `join(os.homedir(), '.skill-scope', 'config.json')`, next to the default store |
| Content | `{ "server": "https://…", "token": "ssr_…", "uploadModelText": false }`, exactly these three keys |
| Modes | Folder created and set to `0700`; the file is opened with mode `0600` and set to `0600` before the token is written, so an existing `0644` file is tightened first |
| Read | `readConfig`: `'missing'` when the file does not exist; `'invalid'` when it is not JSON, not an object, has another set of keys, a server that `checkServerUrl` does not give back unchanged, a token that is not a Runtime token, or a non-boolean `uploadModelText`; other I/O errors throw |

The token check also keeps any newline or space out of the `Authorization` header.

### 1.4 Connection

```text
skill-scope daemon
```

- Config: `'missing'` → stderr `skill-scope: not connected; run "skill-scope connect --server <url>" first`, exit 1. `'invalid'` → `skill-scope: the connection settings are invalid; run "skill-scope connect --server <url>" again`, exit 1. The file content is never printed.
- URL: `GET /api/runtime/socket` on the server origin, `wss` for `https` and `ws` for `http`, with `Authorization: Bearer <token>` (the token is never in the URL). `ws` options: `handshakeTimeout: 10_000`, `followRedirects: false` (the `ws` default, stated for the reader), `maxPayload: 4096` and `perMessageDeflate: false`.
- Message size: a server message over 4,096 bytes makes `ws` close the socket with `1009`; no run starts, and the daemon reconnects as below. No compression is offered at the upgrade, so a small compressed message cannot expand into a large one.
- On open: stdout `Connected to <origin>.`; the backoff resets.
- Pings: `ws` answers the server's pings itself. On open, and again on each server `ping`, the daemon restarts one timer of 70 s (the server pings every 30 s). When it fires, the daemon calls `ws.terminate()` and reconnects as below. The timer is cleared on `close`.
- One attempt, one outcome: each attempt decides to stop or retry only in its `close` event. `error` is ignored (never printed); `unexpected-response` records the HTTP status of a refused upgrade in its own variable and calls `ws.terminate()`, which leads to `close`. `terminate()` while connecting emits an `error` before `close`, so the status is kept apart from errors.

Stop without reconnecting, after any running request finished, exit 1:

| Event (decided in `close`) | stderr |
| -------------------------- | ------ |
| Upgrade status `401` | `skill-scope: the server refused the token; create a new token on the Runtimes page and run "skill-scope connect" again` |
| Close code `4401` | `skill-scope: this Runtime was revoked; create a new token on the Runtimes page and run "skill-scope connect" again` |
| Close code `4409` | `skill-scope: another daemon connected with this token; this one stops` |

Any other close, error or upgrade status (a TLS error, `403`, `404`, `502`, a redirect) reconnects: stdout `Disconnected; reconnecting in <n> s.`, then a wait of `min(1000 · 2^attempt, 60_000)` ms:

| Attempt since the last open | 0 | 1 | 2 | 3 | 4 | 5 | 6 and later |
| --------------------------- | - | - | - | - | - | - | ----------- |
| Wait | 1 s | 2 s | 4 s | 8 s | 16 s | 32 s | 60 s |

There is no jitter. There are no signal handlers: Ctrl-C ends the process, and a held grading lock is taken over as stale next time (`docs/tech/store.md` 1.7).

### 1.5 Grading Request

A message is acted on only when `parseServerMessage` finds `{ "type": "grade", "requestId": <string of 1 to 100 characters>, "options": … }`. Anything else (not JSON, another type, a bad `requestId`, so there is nothing to answer to) prints the fixed stderr line `skill-scope: ignored a message that is not a grading request` and is otherwise ignored.

For each `grade` message, `runGradeRequest`:

1. Checks the options again with `checkGradingOptions`: exactly the keys `days`, `skipChangedWithinMinutes` and `limit`, plus an optional `model` (the key names are checked, not only their count, so the three limits plus `maxCostUsd` are refused); `model`, when present, matches the regex of `docs/tech/web.md` 1.4; `days ≥ 1`, `skipChangedWithinMinutes ≥ 0`, `limit ≥ 1`, each a safe integer (a string is refused), as the CLI's `grade` rules (`docs/tech/cli.md` 1.3). Invalid → `failed` `Invalid grading options`; no store is opened.
2. Opens the default store (`openSqliteStorage(defaultStorePath())`) and takes its grading lock. The store cannot be opened, or `acquireGradingLock` throws (`SQLITE_BUSY`) → `Could not open the local store`. The lock is held → `Another grading run is using this database`.
3. Sends `started`, only after the lock is taken.
4. Runs `runGrading` with the options and `maxCostUsd: DEFAULT_MAX_COST_USD`, the $5 default of `--max-cost` (`docs/tech/cli.md` 1.3), from the same constant in `args.ts`. The server cannot send a cap: the options have three or four keys, never a cap (step 1). Without `model`, `runGrading` gets no `model` key and picks the default, haiku or else sonnet (`docs/tech/grader.md` 1.10); with one, that model is used and never falls back. Once the run's estimated cost reaches $5 no new Session starts; the one in progress finishes, so a run can go over by at most one Session's cost (`docs/tech/core.md` 1.4). It rejects with code `NO_DEFAULT_MODEL` (neither haiku nor sonnet is available) → `No model available: haiku and sonnet were refused`; any other rejection, `MODEL_CHECK_FAILED` included → `Grading failed`.
5. During the run, sends `progress` with `done` and `total` for each report of `runGrading` (`docs/tech/core.md` 1.4): `{ type: 'progress', requestId, done, total }`, two counts only, no Session id, path or content. A run of 2 sends `0/2`, `1/2`, `2/2`; a run with nothing selected sends none, and a request that fails before the run (invalid options, store, lock) sends none.
6. Uploads (1.6). An upload error → `failed` with that error.
7. Sends `done` with `counts`: `graded` and `skipped` from `run.saved` by status, `failed` = `run.failed.length`, and `estimatedCostUsd` = `run.estimatedCostUsd`, the estimated cost of this run in US dollars (`docs/tech/core.md` 1.4), not that of the outputs uploaded. Sessions in `run.notStarted`, left out by the cap, are not counted in `failed` and are not sent; they are not saved, so a later run selects them again.

- The lock is released and the store closed **before** `done` or `failed` is sent. The release runs in a `finally` that starts only after this request's `acquireGradingLock()` returned `true`. A refused request never releases: a second request in the same process has the same pid, and `releaseGradingLock` deletes the row of `process.pid`, so it would remove the running request's lock. A second `grade` while one runs is refused by the lock itself.
- The store is closed in every case.
- A lock release or store close that throws makes the request send `failed` `Local store error` (its error message is never sent or printed) and print the usual stdout line; `runGradeRequest` never rejects, and the daemon keeps running (1.8).
- No `done` follows a `failed`. Messages, `progress` included, are sent only while the socket that received the request is open; after a drop, the server has already marked the request failed.
- stdout gets one fixed line per request: `Grading request <id>: done (2 graded, 1 skipped, 0 failed, 3 uploaded).` or `Grading request <id>: failed (<message>).` When the cap left a Session out, the `done` line ends with a clause instead: `Grading request <id>: done (2 graded, 0 skipped, 0 failed, 2 uploaded); 3 Sessions not started at the $5.00 cap, left for a later run.` (`1 Session` in the singular). Otherwise the line is unchanged, and a `failed` line never has the clause. The daemon prints no progress line, on stdout or stderr.
- The daemon prints no update hint per request, and the `failed` line and message are unchanged; the web page shows the hint next to each failed request (`docs/tech/web.md` 1.7). When the daemon process exits, `bin.ts` prints the fixed `UPDATE_HINT` line on stderr (`docs/tech/cli.md` 1.6), one of the daemon's fixed lines.
- The daemon waits for running requests before it stops.
- Outputs of CLI runs on the default store are uploaded too; outputs of CLI runs made with `--db <other path>` are never uploaded.

### 1.6 Upload

`uploadPending(storage, config)`:

1. `storage.listNotUploaded(config.server)`: every saved output not yet marked uploaded to this server, by Session id (`docs/tech/store.md` 1.4).
2. `toUploadOutput(output, config.uploadModelText)` on each: the upload allowlist (`docs/dev/security.md` A06), which also replaces the home-folder prefix of a Rule File path with `~`.
3. `batchOutputs`: greedy batches in order of at most 100 outputs and at most 5 MB (`Buffer.byteLength(JSON.stringify({ outputs }))`, the server's limits). An output over 5 MB on its own is in no batch.
4. Each batch in order: `POST /api/uploads` on the server origin with `content-type: application/json`, `authorization: Bearer <token>`, `redirect: 'error'` and a 60 s timeout.
5. `200` with `{ stored: string[], alreadyStored: string[] }`: the ids of the batch in either list are marked uploaded (`markUploaded`); ids missing from the answer stay pending. `uploaded` counts the ids in `stored`.

**Outputs that can never be uploaded**: an output over 5 MB on its own, and an output the server answers `400` on its own. A batch of more than one that gets `400` is sent again one output per request, in order; each single output answered `200` is marked, one answered `400` is skipped, and any other answer stops as below. A batch of one that gets `400` is skipped directly. A skipped output stays unmarked; the request writes `skill-scope: could not upload the output of Session <id>; it stays local` to stderr (the Session id only), uploads the rest and still ends with `done`.

Any other answer stops at that batch. Earlier batches stay marked; the failed batch and later ones stay pending. The body of a non-`200` answer is not read.

| Case | `failed` error |
| ---- | -------------- |
| `fetch` throws (network, timeout, redirect) | `Upload failed: server not reachable` |
| `401` | `Upload failed: token refused` |
| Any other status but `200` and `400` | `Upload failed (HTTP <status>)` |
| `200` with another body shape | `Upload failed: unexpected answer` |
| `listNotUploaded` or `markUploaded` rejects | `Upload failed: local store error` |

Nothing pending sends no request. The response body and error messages are never printed or sent.

### 1.7 Failed Messages

Every `failed` error is one of these fixed messages, 1 to 200 characters, never Session content, paths, keys or tokens:

- `Invalid grading options`
- `Another grading run is using this database`
- `Could not open the local store`
- `Grading failed`
- `No model available: haiku and sonnet were refused` (no model was given and neither default model is available, 1.5)
- `Upload failed: server not reachable`
- `Upload failed: token refused`
- `Upload failed: unexpected answer`
- `Upload failed: local store error`
- `Upload failed (HTTP <status>)`
- `Local store error` (the lock release or the store close threw, 1.5)

### 1.8 Known Limitations

- An upload failure fails the request but leaves the outputs pending for the next request.
- A connection that drops during a run drops the request's later messages; the server has already marked the request failed.
- A server older than #129 closes the connection with `4400` on the first `progress`, so the request fails with `Runtime disconnected` and the daemon reconnects. The server is deployed before the release, so this only hits a self-hosted server that was not updated.
- A dead connection is noticed only after the 70 s ping timeout.
- An output that can never be uploaded stays unmarked, so it is tried and warned about again on every request.
- The home-path rule matches only `/` paths in the same case as `os.homedir()` (no case folding): a path in another case on macOS, or a Windows path, is uploaded as it is.
- `connect` does not retry the create request of the browser authorization. A redirect while polling is treated as a network error and retried until the deadline; the redirect is never followed (`redirect: 'error'`), so the device code never leaves for another host.
- Accepted: the bodies of the `201` create and `200` poll answers are read without a size cap.
- In browser mode, an interrupted or failed save after the token was collected, or a token answer lost in transit, leaves an offline Runtime on `/runtimes` with no machine holding its token; the user revokes it there either way.
- A `200` or `201` body that cannot be read, including a timeout while reading it, counts as an unexpected answer (exit 1), not a network error.
- The token is kept in a file, not the OS keychain. `connect` follows a symlink at the config path, and the daemon does not check the config file's mode again when it reads it.
- If the lock release fails, the lock row keeps this daemon's pid, which is alive, so every later request is refused with `Another grading run is using this database` until the daemon restarts.
- Accepted: a CLI v0.1.0 daemon refuses a run started on the web page without a model (the dialog's default) with `failed` `Invalid grading options`, since it requires exactly four keys. The update hint next to the failed request on `/runtimes` tells the user to install the latest release; CLI 0.2.0 accepts such runs. Picking an explicit model also works with v0.1.0.
- Accepted: `days` and `limit` have no upper bound, but the spend of a web-started run is capped at $5 of estimated cost (1.5). The user cannot change that cap from the web page. A model answer that gives no cost counts as $0 toward the cap (`docs/tech/core.md` 1.4), so the spend of answers that give no cost is not capped, and the daemon does not print `answersWithoutCost`, unlike `skill-scope grade`.
- The web page does not show how many Sessions the cap left out of a run; only the daemon's stdout line does (1.5).
- Accepted: a flood of messages from the server. Each `grade` that arrives during a run costs a store open, a lock attempt, a `failed` message and a stdout line; each other message costs a stderr line. The cap is per run, so requests sent one after another each get $5. A Session whose grading fails is not saved, so each later run selects it and pays for it again; repeated requests are bounded only by $5 each.
- Accepted: the body of a `200` upload answer is read without a size cap.
- With piped stdin there is no way to give consent: `connect` asks nothing and saves no. Uploading model-written text needs `connect` on a TTY.
- Changing consent with `connect` affects only outputs not uploaded yet: text already uploaded stays on the server, and outputs uploaded without text never get it later.
- A `grade` message with a bad `requestId` is ignored.
- A TLS error, or a `403`, `404` or `502` at the upgrade, just keeps reconnecting.
- Accepted: the backoff resets on every open, so a server that accepts and then closes at once is retried every 1 s.

## 2. Internal Flow

```mermaid
flowchart TD
  A[readConfig] -->|missing or invalid| X[stderr, exit 1]
  A --> B[WebSocket with Bearer token]
  B -->|open| C[Connected; ping timer]
  C -->|message| D{parseServerMessage}
  D -->|not a grade| I[stderr: ignored]
  D -->|grade| E{checkGradingOptions}
  E -->|invalid| F[failed]
  E --> G[open default store]
  G -->|throws| F
  G --> H{acquireGradingLock}
  H -->|held or throws| F
  H -->|taken| S[started]
  S --> R[runGrading, $5 cap]
  R -.->|per report| P[progress: done, total]
  R -->|rejects| F
  R --> U[listNotUploaded, toUploadOutput, batches, POST, markUploaded]
  U -->|error| F
  U --> K[done with counts]
  B -->|close| L{401, 4401 or 4409?}
  L -->|yes| M[wait for running requests, stderr, exit 1]
  L -->|no| N[backoff wait, reconnect]
  N --> B
```

1. Read the config (1.3); stop with exit 1 when it is missing or invalid.
2. Connect with the token in the `Authorization` header (1.4); on open, print `Connected` and start the ping timer.
3. For each message, run a grading request (1.5) or print the ignored line.
4. A grading request checks the options, opens the store, takes the lock, sends `started`, runs `runGrading` at the $5 spending cap, sending `progress` for each of its reports, and uploads (1.6); it releases the lock it took and closes the store, and only then sends `done` or `failed`.
5. On `close`, stop after the running requests on `401`, `4401` or `4409`; else wait the backoff and connect again.

## 3. External Interface

```ts
// config.ts
interface DaemonConfig {
  /** Origin of the server, from checkServerUrl. */
  server: string;
  /** The Runtime token, `ssr_` + 43 base64url characters. */
  token: string;
  /** The user's consent at connect to upload model-written text (security.md A06). Default false. */
  uploadModelText: boolean;
}
function defaultConfigPath(): string;
function checkServerUrl(text: string): string | undefined;
function isRuntimeToken(text: string): boolean;
/** Throws on I/O errors. */
function writeConfig(path: string, config: DaemonConfig): void;
/** Throws on I/O errors other than ENOENT. */
function readConfig(path: string): DaemonConfig | 'missing' | 'invalid';

// terminal.ts
interface TerminalInput {
  isTTY: boolean;
  /** TTY only: one line; `hidden` reads it without echo. EOF resolves ''; Ctrl-C rejects with code ABORT_ERR. */
  readLine(hidden: boolean): Promise<string>;
  /** Piped stdin: the whole input as text. */
  readAll(): Promise<string>;
}
function terminalInput(stdin: NodeJS.ReadableStream & { isTTY?: boolean }): TerminalInput;

// args.ts
interface ConnectArgs {
  server: string; // the origin from checkServerUrl
  withToken: boolean;
  name?: string; // --name as given; the server's rule decides
}

// connect.ts
interface ConnectIo {
  stdout: (t: string) => void;
  stderr: (t: string) => void;
  input: TerminalInput;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  openBrowser: (url: string) => void;
}
/** Returns 0, 1 or 2. Throws on I/O errors (main turns them into exit 1). */
function runConnectCommand(options: ConnectArgs, io: ConnectIo): Promise<number>;

// authorize.ts
const FALLBACK_RUNTIME_NAME = 'skill-scope machine';
/** os.hostname() made to fit the Runtime name rule (1.2). */
function defaultRuntimeName(hostname?: string): string;
/** The normalised href of a URL on `server` with path /authorize, else undefined. */
function authorizePageHref(url: string, server: string): string | undefined;
/** Opens `url` in the browser without a shell; never throws. */
function openInBrowser(url: string): void;
interface AuthorizeIo {
  stdout: (t: string) => void;
  stderr: (t: string) => void;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  openBrowser: (url: string) => void;
}
/** Create, print, open, poll (1.2). Never prints the token or the device code; never throws for an answer of the server. */
function authorizeInBrowser(
  server: string,
  name: string,
  io: AuthorizeIo,
): Promise<{ token: string; email: string } | { exitCode: 1 | 2 }>;

// allowlist.ts
/** The output as it may be uploaded (docs/dev/security.md A06). Builds a new object; never mutates. */
function toUploadOutput(output: GradeOutput, uploadModelText: boolean, home?: string): GradeOutput;

// upload.ts
const MAX_BATCH_OUTPUTS = 100;
const MAX_BATCH_BYTES = 5 * 1_048_576;
function batchOutputs(outputs: GradeOutput[]): { batches: GradeOutput[][]; tooLarge: string[] };
interface UploadOutcome {
  uploaded: number;
  notUploadable: string[];
  error?: FailedMessage;
}
/** Never throws. */
function uploadPending(storage: SqliteStorage, config: DaemonConfig): Promise<UploadOutcome>;

// grading-request.ts: the daemon's copy of the messages of docs/tech/web.md 3.2
interface GradingOptions { model?: string; days: number; skipChangedWithinMinutes: number; limit: number } // absent model: the default
type DaemonMessage =
  | { type: 'started'; requestId: string }
  | { type: 'done'; requestId: string; counts: { graded: number; skipped: number; failed: number; estimatedCostUsd: number } }
  | { type: 'failed'; requestId: string; error: FailedMessage }
  | { type: 'progress'; requestId: string; done: number; total: number }; // between started and done or failed
const FAILED_MESSAGES: readonly [/* 1.7 */];
type FailedMessage = (typeof FAILED_MESSAGES)[number] | `Upload failed (HTTP ${number})`;
function parseServerMessage(text: string): { requestId: string; options: unknown } | undefined;
function checkGradingOptions(value: unknown): GradingOptions | undefined;
/** Never throws (a release or close that throws sends `Local store error`); releases the lock only when it took it; always closes the store. */
function runGradeRequest(
  request: { requestId: string; options: unknown },
  config: DaemonConfig,
  send: (message: DaemonMessage) => void,
  io: Pick<CliIo, 'stdout' | 'stderr' | 'steps'>,
): Promise<void>;

// daemon.ts
/** The real wait between reconnects of daemon and between polls of connect. */
function defaultSleep(ms: number): Promise<void>;
/** Runs until the server stops it; returns 1. */
function runDaemonCommand(io: CliIo): Promise<number>;
```

`CliIo` (`docs/tech/cli.md` 3) carries the test seams `input`, `sleep`, `openBrowser`, `now` and `pingTimeoutMs`.

## 4. Class Architecture

### 4.1 Modules

| Module | Responsibility |
| ------ | -------------- |
| `config.ts` | `DaemonConfig`, the config path, the URL and token checks, `writeConfig`, `readConfig` |
| `terminal.ts` | `terminalInput`: the hidden and visible prompt reads and piped stdin |
| `connect.ts` | The `connect` command: the `--name` check, the mode, token, consent, save |
| `authorize.ts` | The browser authorization: `defaultRuntimeName`, `authorizePageHref`, `openInBrowser`, `authorizeInBrowser` |
| `allowlist.ts` | `toUploadOutput`: the upload allowlist |
| `upload.ts` | `batchOutputs`, `uploadPending`: batches, POST, marking, outputs that can never be uploaded |
| `grading-request.ts` | The message types, `FAILED_MESSAGES`, `parseServerMessage`, `checkGradingOptions`, `runGradeRequest` |
| `daemon.ts` | The `daemon` command: config, WebSocket, pings, backoff, stop events |

Plain functions only.

### 4.2 Directory Layout

```text
packages/cli/src/
├── config.ts
├── config.test.ts
├── terminal.ts
├── terminal.test.ts
├── connect.ts
├── connect.test.ts
├── authorize.ts
├── authorize.test.ts
├── allowlist.ts
├── allowlist.test.ts
├── allowlist.property.test.ts
├── upload.ts
├── upload.test.ts
├── grading-request.ts
├── grading-request.test.ts
├── daemon.ts
├── daemon.test.ts
└── daemon-test-helpers.ts   # made-up outputs, the server's shape check copied, fake input, fake http + ws server with the upload and authorization routes
```

## 5. Test Plan

| Type | Coverage | Location |
| ---- | -------- | -------- |
| Unit | `checkServerUrl` accepts https and the three loopback http hosts and gives the origin; refuses other http hosts, other schemes, a path, query, fragment or user info. `isRuntimeToken` accepts `ssr_` + 43 base64url characters and refuses other lengths, prefixes and characters, spaces and newlines. The config file is `0600` in a `0700` folder, also when an existing `0644` file and `0755` folder are replaced; `readConfig` gives `missing`, `invalid` for each bad shape, and throws on other I/O errors | `config.test.ts` |
| Unit | `terminalInput` over `PassThrough` streams: `isTTY`, piped `readAll`, a line, a hidden line not echoed, EOF resolves `''`, Ctrl-C rejects with `ABORT_ERR`, `connect` through `main` returns at EOF | `terminal.test.ts` |
| Unit | `defaultRuntimeName`: trimmed, control and format characters removed, cut to 100 then trimmed, the fallback name, `os.hostname()` by default, every result fits the Runtime name rule. `authorizePageHref`: same origin and `/authorize` with and without a query give the normalised href (case, default port, `..`, a leading space, a tab and a newline); another origin, scheme, port or host, user info, another path (also `/authorize/`, `/AUTHORIZE`, `/%61uthorize`), `javascript:`, `file:`, `data:` and not a URL are refused. `openInBrowser` with `node:child_process` mocked: `open` on darwin and `xdg-open` on linux with `DISPLAY` or `WAYLAND_DISPLAY`, one argument, no shell, `unref()`; nothing on linux without a display (also an empty `DISPLAY`), on win32 or freebsd; an `error` event or a throwing `spawn` is never thrown | `authorize.test.ts` |
| Unit, integration | `connect` in token mode: TTY token hidden and consent visible with `--with-token`; yes and no answers; piped stdin, with or without `--with-token`, gives no consent and no prompt and sends nothing; the consent prompt text; trimming; a malformed token is refused without echo and writes nothing; a second `connect` replaces the config; Ctrl-C and a config that cannot be written exit 1 with the code only; the token is never printed; `--name` with `--with-token` or piped stdin exits 2 before any read or request. Browser mode through `main` against the fake server with a fake clock and a recorded `openBrowser`: the create body (host name, cleaned host name, fallback, `--name` as given); the printed lines on stderr; the page opened once as its normalised href, never on another origin, port, host or path; control and bidi characters stripped from the printed URI; pending then authorized saves the token, shows the account before the consent prompt, and sends each poll with the device code only; one `sleep` of `interval` s before each poll; Ctrl-C at the consent prompt and a config that cannot be written; denied, expired, used, and expiry by the CLI's own clock with every poll pending or failing (network, `500`, `503`, a redirect not followed); failures then a success; `400`, `404`, `429` and each malformed `200` answer (token, email with a control or format character) stop at once; create refusals: unreachable, `400` (exit 2), `404`, `500`, `503`, a redirect, each malformed field and bound; nothing written on any failure; neither the token nor the device code printed or opened | `connect.test.ts` |
| Unit | Allowlist: planted text in `quote`, `reason`, `cause` and `suggestion` of Skill, Subagent, Rule File and instruction results is dropped or emptied without consent and kept with it; an extra key on every object level is dropped; absent optional fields stay absent; `estimatedCostUsd` of a graded output kept with and without consent; skipped and `grader_failed` outputs pass; nothing is mutated or shared; every result passes the server's shape check; home paths, trailing `/`, an empty or `/` home, no case folding, path-like Skill names unchanged, the default home is `os.homedir()` | `allowlist.test.ts` |
| Property | Allowlist, with fast-check (200 runs each) over generated outputs with extra keys at every level: no key outside `GradeOutput` is kept; with consent the output is the input without its extra keys; without consent the model-written text is empty or absent and the rest kept; the input is not changed; a Rule File path becomes `~` and the rest only on a whole-segment home prefix (trailing `/` in the home ignored), an empty home or `/` replaces nothing | `packages/cli/src/allowlist.property.test.ts` |
| Integration | Uploads against a fake server: batches of 100 outputs and 5 MB (bytes, not characters), a new batch counting the bytes of its first output; already-marked outputs not sent; the token only in the header; what is marked follows `stored` and `alreadyStored`; `401`, `500`, `413`, a bad body, a closed port, a dropped socket and a redirect give their fixed errors and leave the failed batch unmarked; an output over 5 MB and a `400` pinned by the one-by-one retry are skipped and stay pending; a `401` during the retry stops; a corrupt row and a failing `markUploaded` are local store errors | `upload.test.ts` |
| Integration | Grading requests: message parsing and option checks (each rule); a full run sends `started`, uploads, sends `done` with counts and the run's `estimatedCostUsd`, which includes Sessions whose results all failed and are never uploaded; CLI outputs on the default store are uploaded, `--db` outputs are not; invalid options open nothing; a lock held in this process refuses the request and stays held; a store that cannot be opened; grading and upload failures free the lock; never-uploadable outputs are warned about with the Session id only; no Session text, path or token in messages or output; every store is closed once; a lock release that throws sends only `failed` `Local store error`, prints the usual line and never rejects; the default $5 cap stops a run, leaving the rest unread, not counted as failed and selected again by a later request, with the stdout clause in plural and singular ($4.99 still starts a Session, an exact $5.00 reaches it), a `grader_failed` Session's cost counting toward the cap while it counts as failed; no clause over the cap with nothing left or after an upload failure; a `maxCostUsd` option from the server is refused, also as the fourth key instead of `model`; options with the three limits only answer exactly those keys and run with the picked model; four keys keep the model with no pick; **rejected**: two keys, five keys, `model: null` and `model: ''`; `NO_DEFAULT_MODEL` sends `failed` `No model available: haiku and sonnet were refused` with the usual line and the lock free, and `MODEL_CHECK_FAILED` sends `Grading failed`; **filtered out**: a three-key request with only an old and a fresh log makes no pick and sends `done` with zeros. Progress: a run of 2 sends `started`, `progress` `0/2`, `1/2`, `2/2`, then `done`, with one stdout line and nothing on stderr; every `progress` has exactly the keys `type`, `requestId`, `done` and `total`, safe integers with `done ≤ total`, growing, and no Session text; the $5 cap after 2 of 4 reports `0/4`, `1/4`, then `4/4`; the full message sequences of the other requests include their `progress`; **filtered out**: invalid options, a store that cannot be opened and a held lock send no `progress`, nothing selected sends only `started` and `done`, and a rejected run after a progress sends `failed` | `grading-request.test.ts` |
| Integration | Daemon against a fake `ws` server: missing and invalid config; Bearer header on the upgrade; pong; a full request over the socket, also one without `model` graded with the picked model; ignored messages; invalid options; a held lock; stop on `4401`, `4409` and HTTP `401` with no further attempt; exactly one retry per refused attempt; backoff doubling to 60 s and reset after an open; other upgrade statuses and a redirect reconnect; the ping timeout terminates and reconnects, regular pings keep the connection; a stop waits for the running request; a dropped connection mid-request; control characters and bidi controls stripped via `main`; nothing leaves through the output; after a lock release that throws the daemon keeps running and refuses the next request; a server message over 4,096 bytes closes with `1009`, starts no run and reconnects; the upgrade offers no `permessage-deflate`; a full request of 2 over the socket sends `started`, `progress` for 0, 1 and 2 of 2, `upload`, `done`; a connection dropped mid-run gets no later progress, and neither does the new one | `daemon.test.ts` |

No test touches the real `~/.skill-scope`, `~/.claude`, `apps/web` or a model: every test stubs `HOME`, uses made-up Sessions and outputs, and talks to a fake server on `127.0.0.1`.
