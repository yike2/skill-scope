# Web

`apps/web` is the server and the web UI in one Next.js app. A Skill author registers, connects each machine (by authorizing it in the browser or with a Runtime token), starts grading on a connected Runtime, and reads the Evaluation Results that their own Runtimes uploaded. The pages call only the JSON API in this doc, so the pages and the API can be built apart against it. The route handlers call the real server in `src/server/`; a mock of the same API stays behind `USE_MOCK=1` for local development without a database (1.10). Raw Sessions never reach the server: it receives only Evaluation Results and excerpts the user approved (PRD §5); the upload allowlist (`docs/dev/security.md` A06) decides which fields of a Grader output may be uploaded (1.5).

## 1. Functional Definition

### 1.1 Responsibilities

| Does | Does not |
| ---- | -------- |
| Show a public landing page at `/` | Pricing, analytics or a docs site |
| Register and log in Skill authors with an email and a password | Teams, roles, sharing, password reset or email verification |
| Create, list and revoke Runtime tokens; authorize a machine from the browser (1.3); show whether each Runtime is online | Install, start or update the CLI or the daemon |
| Start a grading run on an online Runtime and show its status | Grade, read Sessions or call a model: the Runtime does that on the user's machine |
| Accept uploads of Grader outputs from a Runtime, at most once per Session | Accept uploads from the browser; take raw Session content |
| Show the Evaluation Results built by `buildReport` from `@skill-scope/report`, per machine and upload day | Compare versions, filter, rank, or show live per-Session progress; list every uploaded field on a page; edit or delete uploaded outputs |

### 1.2 Accounts

- Register, login, creating a Runtime (1.3), the two CLI routes of the browser authorization (1.3), starting a grading request (1.4) and uploads (1.5) take only a body sent with the media type `application/json` (parameters such as `; charset=utf-8` allowed, case ignored), so a form on another site cannot post to them. Any other `Content-Type`, or none, answers `400 bad_request` naming `body` before the body is read.
- A user registers with an email and a password of 8 to 72 bytes in UTF-8 (bcrypt reads only the first 72 bytes). The email is trimmed of surrounding whitespace and must contain an `@`, hold no NUL and be at most 254 characters, otherwise register answers `400 bad_request` naming `email`; the trimmed email is stored and compared in lower case and is unique. Passwords are hashed with bcrypt (cost 12) and never logged or returned.
- Register and login set a login JWT (HS256, signed with `AUTH_SECRET`, `sub` = user id, expires after 30 days) in the `__Host-skill_scope_login` cookie: `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, no `Domain`, `Max-Age=2592000` (30 days). The `__Host-` prefix makes browsers refuse that cookie from any other host, so another `*.sslip.io` host cannot plant a login (`docs/dev/security.md` A07); a cookie under any other name, the unprefixed `skill_scope_login` included, is not a login. Logout clears the cookie with the same attributes and `Max-Age=0`; the JWT itself stays valid until it expires (`docs/dev/security.md` A07). Changing `AUTH_SECRET` logs everyone out. `AUTH_SECRET` must be at least 32 bytes in UTF-8; when it is unset or shorter, every route that signs or verifies a login JWT answers `500 internal`.
- A failed login answers `401` with one message whether or not the email is registered. An unknown email still costs one bcrypt compare, so it takes about as long as a wrong password. A password outside 8 to 72 bytes, or an email holding a NUL or over 254 characters, can never be registered, so login answers the same `401` without a query.
- Every page except `/`, `/login` and `/register`, and every API route except register, login, `POST /api/uploads` (which takes a Runtime token, 1.3) and the two CLI routes of the browser authorization (1.3), needs a valid login cookie. A page without one redirects to `/login?next=<path and query>`; after login or register the page goes to `next` when it is a same-site relative path (`safeNext`: starts with one `/`, no `\`, no control characters or spaces, and still a path on the site once dot segments are resolved), otherwise to `/results`. An API route answers `401`.
- Every query is scoped to the logged-in user. Another user's Runtime or grading request answers `404`, never `403`, so its id is not revealed.
- With `USE_MOCK=1` these routes are the mock; 1.10 says how it differs.

### 1.3 Runtimes and Tokens

- A Runtime is created on the web page with a name of 1–100 characters after trimming, with no control or format character (`/[\p{Cc}\p{Cf}]/u`, so no NUL, terminal escapes or invisible direction marks); the trimmed name is stored. The create body follows the JSON-only rule of 1.2 with the 1 MB limit. The API answers its token once, in that response only.
- The rule is `checkRuntimeName` in `src/runtime-name.ts`, used by the server and the mocks.
- A token is `ssr_` followed by 32 random bytes in base64url. The server stores only its SHA-256 hash.
- The user's Runtimes are listed newest first. `online` is `true` while the Runtime's WebSocket is open (3.2).
- The daemon sends the token as `Authorization: Bearer <token>` on the upload request and on the WebSocket upgrade, exactly so: the scheme `Bearer` as written and one space. A missing, malformed, unknown or revoked token answers one `401`; a malformed, unknown or revoked one is logged as a warning without the token.
- Revoking keeps the Runtime row, its id and name: one statement sets its `revoked_at`, replaces its `token_hash` with `'revoked:' || id` and turns each grading request still `waiting` or `running` on it into `failed` with `Runtime revoked` and its finish time; then its open WebSocket is closed with code `4401`. Its token stops working, and the outputs it uploaded keep their Runtime. Another user's Runtime, an unknown id, a revoked one or an id that is not a uuid answers `404`; an id that is not a uuid answers without a query.
- Every token check reads the `active_runtimes` view (1.9), which leaves revoked Runtimes out: the token lookup of uploads and the WebSocket upgrade, and the check after the upgrade (3.2). The replaced hash also refuses a revoked token to code that reads `runtimes` directly, such as an app rolled back to before the view (1.9).
- A Runtime is online while its WebSocket is open. A second connection with the same token closes the first with code `4409`. The older connection's close never takes the newer one offline.

#### Browser authorization

A machine can also be connected without copying a token, by the device authorization flow of RFC 8628. The flow is RFC 8628's, the wire format is not: bodies are JSON and camelCase like the rest of 3.1, and there is no `slow_down`.

1. The CLI creates an authorization request with the Runtime name (`POST /api/authorizations`) and gets a device code, which it keeps secret, and a user code.
2. The CLI prints the user code and the verification URL, and opens `/authorize?code=<user code>` in the browser when it can (`docs/tech/daemon.md` 1.2).
3. The logged-in user checks the Runtime name and the code on the page and clicks Authorize or Deny.
4. The CLI polls with the device code (`POST /api/authorizations/token`) and receives the Runtime token once, with the email of the account that authorized it.

- **User code**: 8 letters from the RFC 8628 alphabet `BCDFGHJKLMNPQRSTVWXZ` (no vowels, so no words and no `0`/`O` or `1`/`I` confusion), shown and stored as `XXXX-XXXX`, e.g. `WDJB-MJHT`: 20^8 ≈ 2.6 × 10^10 codes. Each letter is drawn with `randomInt` from `node:crypto` (`drawUserCode`); a code is drawn again while any stored request, expired, used or denied included, already has it, so a user code always names one request. On the server the insert does nothing on a taken code (`ON CONFLICT (user_code) DO NOTHING`) and the code is drawn again, at most 10 times, then the create answers `500`. A code is free again once its request is deleted by the cleanup (1.9).
- **User code input** (`normaliseUserCode`): input with any non-ASCII character is malformed (so `ſ` cannot upper-case into `S`); otherwise it is upper-cased and whitespace and `-` are removed, and the result must be 8 letters of the alphabet. `wdjb mjht`, `WDJBMJHT` and ` wdjb-mjht ` are accepted; vowels, digits, 7 or 9 letters and non-ASCII letters are malformed.
- **Device code**: 32 random bytes in base64url. It is never sent to the page.
- **Expiry and interval**: a request expires 600 seconds (10 minutes) after it was created, for authorizing and for collecting the token alike; it is expired when the time is at or past `expiresAt`. The CLI is told to poll every 5 seconds.
- **Runtime name**: the Runtime name rule above; stored trimmed and shown as plain text.
- **Statuses**: a request is stored as `pending`, `authorized`, `denied` or `used`. The answered status adds `expired`: `used` and `denied` are final and answered as they are; otherwise an expired request answers `expired`; otherwise `pending` or `authorized`.
- **Ownership**: a `pending` request belongs to no one, so any logged-in user with its user code can read it. Authorize or Deny binds it to the logged-in user; a bound request answers `404` to every other user. Authorize or Deny on a request that is no longer pending and unexpired changes nothing and answers its current state with `200`. Loading a page or a `GET` never changes a request: Authorize and Deny are `POST` only.
- **Server** (`src/server/authorizations.ts`): requests are stored in `authorization_requests` (1.9), the device code only as its SHA-256 hash. Times come from Postgres `now()`, for storing and for comparing, so the app's and the database's clocks never disagree. Collecting the token is one statement: it sets an `authorized`, unexpired request `used`, inserts the Runtime from that row and answers the email; of two polls at once the second waits for the first's row lock, finds the request `used` and inserts nothing. Authorize and Deny are each one conditional update (`WHERE status = 'pending' AND expires_at > now()`), so of two decisions at once exactly one changes the request. `verificationUri` is `<origin>/authorize`, the origin built by `requestOrigin` (`src/server/http.ts`) from the `Host` header and `X-Forwarded-Proto` (`https` when its first value is `https`, else `http`), falling back to the request URL's origin when there is no `Host` or the two do not form a URL: behind the edge proxy the request URL Next.js gives a route handler is `https://localhost:3000/…`, not the public origin. Cleanup on create (1.9); logging per `docs/dev/security.md` A09.
- **Token**: created when the CLI collects it, the same kind as a token created on the web page, and answered once together with the email of the account that authorized the request, in an answer with `Cache-Control: no-store` so no cache keeps it; the request becomes `used` in the same step. Collecting creates the Runtime with the name and the user and stores only the token hash; the mock creates none (1.10). The page never sees the device code or the token.

### 1.4 Grading Requests

A grading request is one grading run the user started on the web page. It is the user's consent to grade the Sessions that run selects.

The options are the CLI's `grade` options except `--db` and `--max-cost`, with the same defaults and rules (`docs/tech/cli.md` 1.3), as JSON fields: `model` (`--model`), `days`, `skipChangedWithinMinutes` and `limit`; the server sends no spending cap: the daemon caps every web-started run at the CLI's $5 default (`docs/tech/daemon.md` 1.5). A number must be a safe integer in range; a string where a number belongs is rejected. Because `model` now comes over the network and is passed to the model CLI, the web adds one rule: it must match `^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$`. The body follows the JSON-only rule of 1.2 with the 1 MB limit. An absent `days`, `skipChangedWithinMinutes` or `limit` takes its default; `null`, a string, a non-integer or an unsafe integer answers `400` naming the field. Unknown keys are ignored, and the stored options hold only the four fields. The server checks the options, and the daemon checks them again before it grades.

`checkGradingOptions` in `src/grading-options.ts` applies these rules and fills in the defaults; the server, the mock route and the grading dialog of `/runtimes` use it.

| Status | Meaning |
| ------ | ------- |
| `waiting` | Stored and sent to the Runtime, which has not started it yet |
| `running` | The Runtime took the grading lock of its local store and is grading or uploading |
| `done` | The Runtime graded, uploaded and reported counts |
| `failed` | The Runtime reported an error, disconnected or was revoked before `done`, or the server restarted |

- Starting needs a login. Another user's Runtime, an unknown id or an id that is not a uuid answers `404` (the last without a query). It answers `409` with code `runtime_offline` when the Runtime has no open WebSocket, and `run_in_progress` when the Runtime already has a request that is `waiting` or `running`; of two starts at once, the unique index (1.9) lets exactly one win. The request is inserted only while the Runtime is in `active_runtimes`, in the same statement, which locks the Runtime row (`FOR SHARE`); a Runtime revoked since the lookup answers `404` and nothing is inserted. Otherwise it answers `202 { request }` with the request `waiting`. If the `grade` cannot be sent after the request is stored, the request becomes `failed` with `Runtime disconnected` and the answer shows that.
- A start that takes its lock first makes a concurrent revoke wait; the revoke's statement then does not see the request committed meanwhile, so that request is not failed with `Runtime revoked`. The revoke's `4401` close fails it with `Runtime disconnected` if it was sent on that connection, as for any close. Rare, and the request still ends `failed`.
- `GET /api/grading-requests` answers the user's 20 newest requests by creation time, then id, both descending. A request on a revoked Runtime answers `runtimeId: null`; the stored `runtime_id` keeps the Runtime's id.
- The daemon's messages change the status (3.2): `started` turns `waiting` into `running`, `done` turns `running` into `done`, and `failed` turns `waiting` or `running` into `failed`. Each is one conditional update on the request, its Runtime and its status, and counts only for a request sent on that connection. The server sets no timeout: a request the daemon never starts stays `waiting` until the Runtime is revoked or its connection closes.
- What the daemon does for a request: open the local store at its default path (`defaultStorePath`, `docs/tech/store.md` 1.3), take its grading lock (`docs/tech/store.md` 1.7), run `runGrading` with the options, then upload every Grader output in the local store that it has not uploaded yet, including outputs of CLI runs, and report the counts. How the daemon remembers which outputs it uploaded belongs to the daemon's own design (`docs/tech/daemon.md` 1.6); the server's at-most-once rule (1.5) makes a repeated upload harmless. If a CLI run holds the lock, the request fails with `Another grading run is using this database`. Outputs of CLI runs made with `--db <other path>` are never uploaded.
- `counts` on a `done` request: `graded` and `skipped` are the saved outputs with status `graded` and `skipped`, `failed` the Sessions that could not be read or graded, `uploaded` the outputs that Runtime uploaded between the request's creation and `done`, by Postgres time, and `estimatedCostUsd` the run's estimated cost in US dollars (`docs/tech/core.md` 1.4 for `runGrading`). The daemon sends `estimatedCostUsd` in `done` (3.2) and the server stores it as sent; the mock and the seed (1.11) fill it in too. It stays optional because a daemon older than this (CLI v0.1.0) sends `done` without it: then the request has no cost and the page shows the counts with no cost.
- `error` on a `failed` request is a short message from the daemon or the server. It never holds Session content, paths, keys or tokens. From the daemon it is 1–200 characters with no NUL, stored as given.
- When a WebSocket closes while a request sent on it is `waiting` or `running`, the request becomes `failed` with `Runtime disconnected`. At start-up, before it listens, the server marks every `waiting` or `running` request `failed` with `Server restarted`.

### 1.5 Uploads

- `POST /api/uploads` takes 1–100 Grader outputs (`GradeOutput` from `@skill-scope/grader`) as `{ "outputs": [...] }`, the only body key, under the JSON-only rule of 1.2 with a limit of 5 MB. The token is checked before the body is read.
- The server checks the shape of every output and rejects the whole body with `400` when one fails. The check allows only the keys of the `GradeOutput` type at every level and checks each field's type and labels; it does not repeat the Grader's rules between fields. `reason`, `quote`, `cause` and both `suggestion` fields are at most 1,000 `.length` (UTF-16 code units), as the Grader counts them, so no output the Grader accepts is refused. `sessionId` is 1–200 characters. A number must be finite. Each evidence path is a non-empty array of integers. `estimatedCostUsd` of a graded output is optional and a finite number ≥ 0 (a skipped output has no such key); `usage`, `results`, `instructions` and `evidence` may be empty. Any string holding NUL or a lone surrogate is refused, because Postgres `jsonb` cannot store it. The message names the field path and the rule, never a value or an unknown key.
- A Grader output's free text (`quote`, `reason`, `cause`, `suggestion`) can hold text copied from the Session (`docs/tech/store.md` 1.5). The daemon uploads it only as the upload allowlist allows (`docs/dev/security.md` A06).
- A Session id is stored at most once per user. An output whose Session id the user already has is skipped, so the daemon can resend after a failure. When one body repeats a Session id, the first output is stored and the later ones are listed as already stored. The answer lists both, in body order.
- Each stored output keeps the Runtime that sent it and the upload time, shared by the outputs of one upload. The Runtime's `lastUploadAt` is set when at least one output is stored, in the same statement that stores them. The same statement checks that the Runtime is still in `active_runtimes` and locks its row (`FOR NO KEY UPDATE`, the lock the `lastUploadAt` update takes, so two uploads from one Runtime wait for each other instead of deadlocking), so a concurrent revoke waits for the upload to commit: a Runtime revoked after the token check answers the token's `401` and stores nothing. A live Runtime whose body holds only Session ids the user already has gets them all in `alreadyStored`.
- `GET /api/uploads` answers the Upload history: the user's stored outputs by upload time, then Session id, both descending, each with the id, name and created time of the Runtime that sent it and whether it is revoked. A revoked Runtime keeps its name (`runtimeRevoked: true`); only a row written before the migration that added `revoked_at`, whose `runtime_id` is `NULL`, answers `null` for the id, name and created time and `false` for revoked. It is the source of the Evaluation Result pages (1.6).
- An output stays with the Runtime that uploaded it first.

### 1.6 Evaluation Results

The list page and the three detail pages read `GET /api/uploads` (1.5) and build the Evaluation Results in the browser, because the day is the upload day in the browser's local time zone, which the server does not know. `reportTree` (`src/report-tree.ts`) sorts the rows into upload order (upload time, then Session id, ascending: the reverse of the Upload history) and groups them by machine (one per Runtime id, so two Runtimes with one name stay apart; the rows with no Runtime form one machine) and then by local upload day, and runs `buildReport` (`docs/tech/report.md`) once per day. Machines are ordered by their newest upload, ties by Runtime id; days newest first. A day's estimated cost is the sum of its `gradedSessionCostsUsd` (a skipped Session and a graded one without a cost add nothing); a machine's is the sum of its days. A run graded from the CLI has no grading time in its output, so it appears on the day the daemon uploads it.

The pages leave `cannot_judge` out of the counts and hide Grader failures, as the default Markdown does (`docs/tech/report.md` 1.6), so a day's counts and problems match `skill-scope report` over the same outputs. A detail page opened with `?runtime=<id>&day=<YYYY-MM-DD>` shows that machine's day (`runtime=none` for the machine with no Runtime), and with neither parameter `buildReport` over all outputs in upload order (`findDay`); any other pair, or only one of them, is not found. A link opened in another time zone may name another day or none.

`GET /api/report` runs `buildReport` over all of the user's stored outputs in upload order and answers the `Report` as it is. It is kept unchanged; no page reads it.

### 1.7 Pages

| Path | Shows |
| ---- | ----- |
| `/` | Public landing page: the hero, the `ReportList` over the mock Report as a non-interactive picture, how it works (the install command, `skill-scope grade` and `skill-scope report`), the privacy promise, a GitHub link. The header shows Log in and Register without the login cookie, and Open Evaluation Results with it |
| `/register`, `/login` | The forms; on success, go to `next` (1.2), or `/results` |
| `/results` | The Evaluation Results as a tree (1.6), every level open and each one collapsible: one section per machine with its name ("Revoked Runtime" for the rows with no Runtime), its created time when another Runtime has the same name, a "revoked" badge and its estimated cost; under it one level per upload day with its estimated cost; under each day the Skills, Subagents and Rule Files of that day in one table grouped by kind, each with its Sessions, counts per label and number of problems, linking to the detail page of that machine and day. One note says the costs are the estimated cost of the graded Sessions, the API price of the tokens and not money charged with a Claude subscription. When there are none yet, a note that results appear after the first grading run, and no cost note |
| `/skills/[name]`, `/subagents/[name]` | One Skill or Subagent on one machine and day (`?runtime=<id or none>&day=<YYYY-MM-DD>`), or over all Runtimes without the parameters (1.6): a breadcrumb back to `/results`, a properties panel (the Runtime as on `/results`, or "All Runtimes", and the Day; then kind, Sessions, counts per label, problems) and each problem with its quote and occurrences (Session id, labels, reason, cause, suggestion); a name not in that day's `Report`, or a machine and day not found, says so. Occurrences whose text was not uploaded (an empty `reason`: uploaded without consent) are left out, and so are problems left with none; when any is left out, a note that the text was not uploaded, with a copyable prompt for the coding agent pointing to the local report, takes their place once, above any remaining problems, and "No problems." is not shown. The properties panel still counts every problem |
| `/rule-files?path=<path>` | One Rule File, as above (`&runtime=…&day=…`), including a path not in the `Report`. The path is a query parameter because it holds `/` |
| `/runtimes` | The Runtimes that are not revoked, newest first, with online status, created time and last upload. Create one by name: its token is shown once with a copy button, apart from the commands to install the CLI (`INSTALL_COMMAND`) and to connect with it (`skill-scope connect --server <origin> --with-token`), and is gone when the dialog closes. Revoke one after a confirmation. Start grading on an online one: the model (`sonnet`, `opus`, `haiku` or another name, no default) and the three limits, prefilled with the CLI defaults; `runtime_offline` and `run_in_progress` show a message. The 20 latest grading requests with their status, counts and estimated cost (a `done` request that has one) or error. Both lists are fetched again every 3 seconds while the page is open, so a new Runtime, a Runtime coming online or going offline and a request's status show without a reload; a failed fetch keeps the last lists with the error and is tried again at the next tick; a tick while the last poll is still in flight is skipped; an open dialog survives a poll while its Runtime is listed. A `401` goes to `/login?next=/runtimes` |
| `/authorize` | Needs login. With `?code=`, the request's Runtime name and code with Authorize and Deny, or its state (authorized, denied, expired, already used, unknown code, malformed code); without a code, a field to type it (1.3) |

The Evaluation Result pages read `GET /api/uploads` in the browser and go to `/login` on `401`.

Every page except `/`, `/login`, `/register` and `/authorize` sits in the app shell: a sidebar with the product name, Evaluation Results and Runtimes, a System / Light / Dark theme switch kept in the browser (`localStorage`; the shadcn sidebar also sets a `sidebar_state` UI cookie), the user's email from `GET /api/auth/me` and Log out. Every page, the landing, login, register and authorization pages included, follows the system colour scheme until a choice is saved. Labels show as readable text (`not applicable`, not `not_applicable`). How the pages look is set by the [`web-design` skill](../../.claude/skills/web-design/SKILL.md), not restated here.

The web UI has no upload form: only a Runtime uploads. Every field of a Grader output, a Rule File path, a Runtime name and a grading request's options and error is rendered as plain text: no HTML or Markdown rendering, because it is model-written or local text that may carry injected markup. The prompt of the note for text not uploaded is fixed text and holds nothing from the upload. Text not uploaded is recognised by an empty `reason` alone: the Grader never writes one (1 to 1,000 characters, `docs/tech/grader.md` 1.5), and the upload allowlist sends `''` only without consent (`docs/dev/security.md` A06).

### 1.8 Errors

Every error answers `{ "error": { "code": string, "message": string } }`.

| Status | Code | When |
| ------ | ---- | ---- |
| 400 | `bad_request` | A body or query that fails its checks, including a body not sent as `application/json` (1.2); the message names the field |
| 401 | `unauthorized` | No valid login cookie, Runtime token or password |
| 404 | `not_found` | An id or user code that does not exist or belongs to another user; any mock route in a production build, and `POST /api/uploads` with `USE_MOCK=1` (1.10) |
| 409 | `email_taken` | Register with an email that is already registered |
| 409 | `runtime_offline`, `run_in_progress` | Starting a grading request (1.4) |
| 413 | `payload_too_large` | An upload over 5 MB, or any other body over 1 MB: refused from `content-length`, or counted while reading and refused as soon as it passes the limit, without reading the rest |
| 500 | `internal` | Anything else; the message is `Internal error` and the details go to the server log only |

WebSocket close codes: `4400` a binary message, or one that is not valid JSON, has an unknown `type` or a bad shape (3.2); `4401` the Runtime was revoked; `4409` a newer connection with the same token took over.

### 1.9 Data

```sql
CREATE TABLE users (
  id            uuid PRIMARY KEY,
  email         text NOT NULL UNIQUE,        -- lower case
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL
);

CREATE TABLE runtimes (
  id             uuid PRIMARY KEY,
  user_id        uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  name           text NOT NULL,
  token_hash     text NOT NULL UNIQUE,       -- SHA-256 hex of the token; 'revoked:' || id once revoked
  created_at     timestamptz NOT NULL,
  last_upload_at timestamptz,
  revoked_at     timestamptz
);

CREATE VIEW active_runtimes AS SELECT * FROM runtimes WHERE revoked_at IS NULL;

CREATE TABLE grading_requests (
  id          uuid PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  runtime_id  uuid REFERENCES runtimes ON DELETE SET NULL,
  status      text NOT NULL,               -- waiting | running | done | failed
  options     jsonb NOT NULL,
  counts      jsonb,
  error       text,
  created_at  timestamptz NOT NULL,
  finished_at timestamptz
);

CREATE UNIQUE INDEX one_open_request_per_runtime
  ON grading_requests (runtime_id) WHERE status IN ('waiting', 'running');

CREATE TABLE grade_outputs (
  user_id     uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  session_id  text NOT NULL,
  runtime_id  uuid REFERENCES runtimes ON DELETE SET NULL,
  output      jsonb NOT NULL,              -- the GradeOutput as uploaded
  uploaded_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, session_id)
);

CREATE TABLE authorization_requests (
  device_code_hash text PRIMARY KEY,           -- SHA-256 hex of the device code
  user_code        text NOT NULL UNIQUE,       -- XXXX-XXXX
  name             text NOT NULL,              -- the Runtime name, trimmed
  status           text NOT NULL,              -- pending | authorized | denied | used
  user_id          uuid REFERENCES users ON DELETE CASCADE, -- set by Authorize or Deny
  expires_at       timestamptz NOT NULL,
  created_at       timestamptz NOT NULL
);

CREATE INDEX authorization_requests_expires_at ON authorization_requests (expires_at);

ALTER TABLE authorization_requests
  ADD CONSTRAINT authorization_requests_status
  CHECK (status IN ('pending', 'authorized', 'denied', 'used'));
```

Revoked Runtimes keep their row (1.3) and are left out by default through the `active_runtimes` view: the token lookup, the check after the WebSocket upgrade, grading start and its insert, the Runtimes list and the join of `GET /api/grading-requests` read it. The Upload history query (`listUploads`, 1.5) is the one read of the base table besides the revoke, so revoked machines show in the Evaluation Results with their names. Of the updates, only the revoke, the one write that sets `revoked_at`, and the `last_upload_at` update of an upload write the base table; new Runtimes are inserted into it. The view is one table, so a row lock through it (`FOR SHARE` at grading start, `FOR NO KEY UPDATE` in an upload) locks the `runtimes` row. Its `SELECT *` is expanded when the view is created: a later migration that adds a column to `runtimes` must `CREATE OR REPLACE VIEW active_runtimes` to expose it, and one that drops a column or changes its type must drop the view first and create it again. A Runtime row is deleted only with its user, whose cascade deletes its requests and outputs too, so a `NULL` `runtime_id` comes only from rows written before the migration that added `revoked_at`.

Rolling back to an image older than that migration leaves it in place: `node-pg-migrate up` checks only that the migrations it has files for were applied first and in order, so the older image starts and runs nothing. That code reads `runtimes` directly, so `/runtimes` lists revoked Runtimes again (and they can be revoked again), but their tokens stay refused because the hash was replaced.

The partial unique index backs `run_in_progress` (1.4), so two starts at once cannot both succeed. `authorization_requests` (1.3) is keyed by the device code's hash, so a poll finds its request without the device code being stored; the unique `user_code` makes a taken code fail the insert, which is then drawn again. Each create deletes the requests that expired more than a day ago: until then a late poll still answers `expired`, and afterwards the poll answers `404` and the user code is free again. There is no timer or job; the index on `expires_at` keeps that delete, which runs on every create without a login, from scanning the table. The check constraint allows only the four stored statuses. The Postgres client is `pg` (node-postgres) and the migration tool `node-pg-migrate`, with plain SQL migrations in `apps/web/migrations/`; the integration tests apply them with its programmatic runner, and the `migrate` script applies them with the `node-pg-migrate` CLI for local development and the E2E (1.11).

### 1.10 Mock API

A mock of the API of 3.1 in memory, for local development without a database, so the pages can be built against it. `backend()` in `src/backend.ts` picks it for every route handler when `USE_MOCK` is exactly `1`, read on every call; any other value, or none, is the real server. `pnpm --filter @skill-scope/web dev` sets `USE_MOCK=1` (1.11). The mock is for local development only: its test accounts are public default credentials (`docs/dev/security.md`, A02). In a production build (`NODE_ENV=production`, as `next build` makes) every mock route answers `404 not_found`, also with `USE_MOCK=1`, so no one can log in with them; without `USE_MOCK` production serves the real server.

- Mock routes: with `USE_MOCK=1`, every route of 3.1. `backend()` maps them to `register`, `login`, `logout` and `me` in `src/mock/auth.ts`; `listRuntimes`, `createRuntime`, `revokeRuntime`, `startGrading` and `listGradingRequests` in `src/mock/runtimes.ts`; `listUploads` in `src/mock/uploads.ts`; `report` in `src/mock/report.ts` (`buildReport` over the mock Grader outputs of the logged-in user); `createAuthorization`, `pollToken`, `readAuthorization`, `authorize` and `deny` in `src/mock/authorizations.ts`, which answer `404` in production before any login check. `POST /api/uploads` answers `404 not_found` whatever it is sent: the daemon never points at a mock.
- Shared data: `src/mock/seed-data.ts` holds the Runtimes (`MOCK_RUNTIMES`), the revoked Runtime (`MOCK_REVOKED_RUNTIME`), the grading requests naming their Runtime by name (`MOCK_GRADING_REQUESTS`), `NO_SEED_EMAIL` and `mockUploadsOf` (the uploads of a user, each naming its Runtime by name, in upload order). It imports no `next`, so the seed of the real server (1.11) reads the same data.
- Mock Grader outputs: `src/mock/grade-outputs.ts`, made up for the report and Upload history mocks and holding no real Session content. `full@example.com` and users registered on the page get them, `empty@example.com` none, and `no-consent@example.com` gets `MOCK_GRADE_OUTPUTS_WITHOUT_TEXT`: the same outputs with their text as the daemon leaves it without consent (an empty `reason` on every result and instruction, an empty instruction `quote`, no other quote, cause or suggestion, `~` for the home folder `/home/user`; the estimated costs kept). `mockOutputsOf` picks them by email. S1 and S2 carry made-up estimated costs ($0.31, $0.47). They include a Skill that was never relevant, a Rule File instruction that does not apply, `cannot_judge` results, a Grader failure, a skipped Session and a field holding HTML.
- Mock Upload history: fixed upload times and Runtime names per mock Grader output: S1 at `2026-12-03T11:15:00.000Z` from the revoked `old-laptop`, S2 and S3 in one upload from `work-laptop` at `2026-12-10T14:20:00.000Z`, the seeded Runtime's `lastUploadAt`; `no-consent@example.com` has the same upload times and Runtime names. Each row carries the id, created time and revoked flag of the user's mock Runtime of that name (`mockRuntimesOf`, revoked ones included), so revoking `work-laptop` on `/runtimes` marks its rows revoked and keeps its name. The history is sorted as in 1.5, and the report reads the outputs in upload order (S1, S2, S3), as on the server. `empty@example.com` has none.
- Test accounts: `src/mock/test-accounts.json`, an array of `{ id, email, password, createdAt }` with fixed ids and times. It is committed and only read (imported as a JSON module). The passwords are plain text: public test values committed on purpose. `full@example.com`, `empty@example.com` and `no-consent@example.com` are there.
- Users registered on the page and the logins are kept in memory, in one object on `globalThis` shared by all route handlers. A restart forgets them and logs everyone out. Nothing is written to a file.
- Authorization requests are kept in memory the same way, in their own object on `globalThis`, keyed by device code. Expired requests are not pruned; a restart forgets them. User codes are drawn with `drawUserCode` (`src/user-code-draw.ts`), as on the server, and `verificationUri` is built with the server's `requestOrigin` (1.3). Collecting a token creates no Runtime and keeps no copy of the token, so the token it answers is not a Runtime token.
- Mock Runtimes: kept in memory on `globalThis` like the logins. Every account except `empty@example.com` gets, once, an online `work-laptop`, an offline `home-desktop` and `old-laptop`, revoked (created `2026-11-20T09:00:00.000Z`, last upload `2026-12-03T11:15:00.000Z`, revoked `2026-12-04T09:00:00.000Z`), and four grading requests: `waiting` and `running` on `home-desktop`, `done` with counts and an estimated cost of $1.84 and `failed` with an error on `work-laptop`; `empty@example.com` gets none. The seed breaks two rules of 1.4 on purpose, so the online Runtime stays free to start a run: the offline Runtime holds two open requests, and they never fail. A Runtime created on the page is offline, since no daemon connects; its token is answered once and not kept. A started request stays `waiting`: nothing moves a request on. A seeded Runtime's id is derived from the user id and its name (a SHA-256 formatted like a v4 uuid), so it is the same after a restart and on `/runtimes` and in the Upload history; a Runtime created on the page gets a random uuid. Revoking applies 1.3: the Runtime stays with `revokedAt` set, hidden from the list, start and revoke, its open requests fail with `Runtime revoked` and its requests answer `runtimeId: null`. A restart forgets everything else.
- Aligned with the server: register, login, create Runtime and start grading read the body with the server's `readJsonObject` (`src/server/http.ts`: JSON-only and the 1 MB limit of 1.2); register applies the email and password rules of 1.2 in the server's order with the server's helpers; login trims and lower-cases the email and answers the one `401` for any email or password that cannot match. Start grading checks in the server's order (login, an id that is not a uuid answering `404` before the body is read, the body and options, the Runtime, `runtime_offline`, `run_in_progress`) with the server's messages, and another user's or an unknown Runtime answers `404` with `No such Runtime` on start and revoke. A Runtime id is matched without case, as Postgres compares uuids.
- The landing page renders the mock Grader outputs through `buildReport` as a picture, also in a production build; only the mock routes answer `404` there.
- The `__Host-skill_scope_login` cookie (`LOGIN_COOKIE`, as in 1.2) holds a random login id (`crypto.randomUUID()`) instead of the JWT of 1.2, so it carries no user id and stops working on logout or restart. Its attributes are those of 1.2 plus `Max-Age=2592000` (30 days, the JWT expiry); logout clears it with the same attributes and `Max-Age=0`. WebKit may refuse a `Secure` cookie on `http://localhost`, so browser tests use Chromium.
- The login check in `proxy.ts` (`loginCheck` in `src/login-check.ts`) redirects every page other than `/`, `/login` and `/register` to `/login?next=<path and query>` when the cookie is missing or empty. It checks only that the cookie is there, so it serves the mock and the server alike. A stale cookie still reaches `/results`, whose `GET /api/uploads` answers `401`, and the page then goes to `/login`. The landing page reads the cookie on the server by the same rule, so a stale cookie also shows Open Evaluation Results on `/`.
- Left different from the server: in-memory logins instead of the JWT, no bcrypt, no Postgres, no `500 internal` wrapper (nothing it does can fail but a bug), the seeded open requests and online Runtime, mock outputs for users registered on the page, and no WebSocket (no Runtime comes online or offline); for the browser authorization, the two CLI routes read the body with `readObject` instead of the JSON-only rule of 1.2.

### 1.11 Seed, Local Run and Deployment

The real server's test accounts exist only where the seed wrote them (`docs/dev/security.md` A02).

- `seed(databaseUrl)` in `src/server/seed.ts` writes the mock's data, read from `src/mock/test-accounts.json` and `src/mock/seed-data.ts`: the three test accounts with their ids, emails and creation times and cost-12 bcrypt hashes of their passwords; for each account but `empty@example.com`, the two Runtimes (offline: each `token_hash` is the SHA-256 of 32 random bytes thrown away, so no token opens them) and `old-laptop`, revoked as a revoke leaves a Runtime (`revoked_at` set, `token_hash` `'revoked:' || id`), the `done` and `failed` grading requests on their Runtimes (not the open ones: the server fails them at start-up), and `mockUploadsOf` as stored outputs with their upload times and Runtimes (S1 under `old-laptop`). It answers the emails it added.
- One transaction per account, parameterized SQL. The user row is inserted with `ON CONFLICT DO NOTHING`: an account that exists already, registered or seeded, is left as it is with no data added, so a second run, or two at once, adds nothing.
- Before it connects, it throws `The seed refuses to run with NODE_ENV=production`, and `The seed runs only against a database on this machine (localhost, 127.0.0.1 or [::1])` when the URL's host is anything else, missing, or overridden by a `host` query parameter. It imports no `next` and no other `src/server/` module, so plain Node runs it.
- Scripts of `apps/web`: `migrate` applies the migrations to `DATABASE_URL` (`node-pg-migrate up -m migrations`, table `pgmigrations`); `seed` runs `scripts/seed.ts`, which reads `DATABASE_URL`, prints `seed: added <n> test accounts`, and on an error exits 1 printing a fixed line: the production or this-machine refusal, `seed: failed (<code>)` with the error's code (for example `ECONNREFUSED`), or `seed: failed` when it has none, never a message that could hold the URL, host or user name.
- `pnpm --filter @skill-scope/web dev:server` runs the app against the real server locally: `migrate`, `seed`, then `node server.ts` with `NODE_ENV=development` (Runtime WebSocket included). It needs `DATABASE_URL` (for example the test Postgres of `test-db`) and an `AUTH_SECRET` of at least 32 bytes, made with `openssl rand -base64 32`. `pnpm --filter @skill-scope/web dev` runs the mock instead (`USE_MOCK=1 next dev`, no database).
- The image of `Dockerfile` starts with `node-pg-migrate up -m migrations`, then `node server.ts`, with `NODE_ENV=production`, as the non-root `node` user over app files owned by root (only `.next/cache` is writable by it); it never runs the seed and never sets `USE_MOCK`. How it is deployed: `docs/dev/deploy.md`.
- The E2E runs `dev:server` against `TEST_DATABASE_URL` (4.1, `playwright.config.ts`). Outside CI it reuses whatever answers on port 3000, so either run `dev:server` there over a migrated and seeded database or leave the port free. It should not run at the same time as the integration tests on the same database.

## 2. Internal Flow

```mermaid
sequenceDiagram
  participant B as Browser
  participant S as Server (apps/web)
  participant D as Runtime daemon
  B->>S: POST /api/runtimes/:id/grading-requests
  S->>D: { type: "grade", requestId, options } over WebSocket
  S-->>B: 202 { request: waiting }
  D->>S: { type: "started", requestId }
  Note over D: grading lock, runGrading, read not-yet-uploaded outputs
  D->>S: POST /api/uploads (Bearer token)
  S-->>D: { stored, alreadyStored }
  D->>S: { type: "done", requestId, counts }
  B->>S: GET /api/runtimes and /api/grading-requests (every 3 s)
  S-->>B: { runtimes }, { requests: [done, counts] }
```

1. The browser starts a grading request; the server checks the options and the Runtime, stores the request as `waiting` and sends it over the Runtime's WebSocket.
2. The daemon answers `started` once it holds the grading lock; the request becomes `running`.
3. The daemon grades with `runGrading`, then uploads the outputs it has not uploaded yet, in batches of at most 100.
4. The daemon answers `done` with the counts, or `failed` with an error; the request takes that status.
5. While `/runtimes` is open, the page fetches the Runtimes and the grading requests every 3 s.

## 3. External Interface

### 3.1 HTTP API

All bodies are JSON. Times are ISO 8601 strings in UTC.

| Method and path | Auth | Body | Answer |
| --------------- | ---- | ---- | ------ |
| `POST /api/auth/register` | none | `Credentials` | `201 { user: User }`, sets the cookie |
| `POST /api/auth/login` | none | `Credentials` | `200 { user: User }`, sets the cookie |
| `POST /api/auth/logout` | cookie | none | `204`, clears the cookie |
| `GET /api/auth/me` | cookie | none | `200 { user: User }` |
| `POST /api/authorizations` | none (CLI) | `{ name: string }` | `201 NewAuthorization` |
| `POST /api/authorizations/token` | device code in the body (CLI) | `{ deviceCode: string }` | `200 TokenPoll` |
| `GET /api/authorizations/:userCode` | cookie | none | `200 { authorization: Authorization }` |
| `POST /api/authorizations/:userCode/authorize` | cookie | none | `200 { authorization: Authorization }` |
| `POST /api/authorizations/:userCode/deny` | cookie | none | `200 { authorization: Authorization }` |
| `GET /api/runtimes` | cookie | none | `200 { runtimes: Runtime[] }`, newest first |
| `POST /api/runtimes` | cookie | `{ name: string }` | `201 { runtime: Runtime, token: string }` |
| `DELETE /api/runtimes/:id` | cookie | none | `204` |
| `POST /api/runtimes/:id/grading-requests` | cookie | `GradingOptions` | `202 { request: GradingRequest }` |
| `GET /api/grading-requests` | cookie | none | `200 { requests: GradingRequest[] }`, the 20 newest |
| `GET /api/report` | cookie | none | `200 { report: Report }` |
| `GET /api/uploads` | cookie | none | `200 { uploads: Upload[] }`, newest first |
| `POST /api/uploads` | Runtime token | `{ outputs: GradeOutput[] }` | `200 UploadResult` |

```ts
import type { GradeOutput } from '@skill-scope/grader';
import type { Report } from '@skill-scope/report';

interface Credentials {
  email: string;
  password: string;
}

interface User {
  id: string;
  email: string;
  createdAt: string;
}

type AuthorizationStatus = 'pending' | 'authorized' | 'denied' | 'expired' | 'used';

/** What the page sees: never the device code or a token. */
interface Authorization {
  userCode: string; // XXXX-XXXX
  name: string; // the Runtime name the CLI sent
  status: AuthorizationStatus;
  expiresAt: string;
}

interface NewAuthorization {
  deviceCode: string;
  userCode: string;
  verificationUri: string; // <origin>/authorize
  verificationUriComplete: string; // <origin>/authorize?code=<userCode>
  expiresIn: number; // seconds, 600
  interval: number; // seconds, 5
}

type TokenPoll =
  | { status: 'pending' | 'denied' | 'expired' | 'used' }
  | { status: 'authorized'; token: string; email: string }; // email of the account that authorized it

interface Runtime {
  id: string;
  name: string;
  online: boolean;
  createdAt: string;
  lastUploadAt: string | null;
}

interface GradingOptions {
  model: string;
  days?: number; // default 7
  skipChangedWithinMinutes?: number; // default 30
  limit?: number; // default 20
}

interface GradingRequest {
  id: string;
  runtimeId: string | null; // null once the Runtime is revoked
  status: 'waiting' | 'running' | 'done' | 'failed';
  options: Required<GradingOptions>;
  createdAt: string;
  finishedAt: string | null;
  counts?: { graded: number; skipped: number; failed: number; uploaded: number; estimatedCostUsd?: number }; // when done; estimatedCostUsd in US dollars, when known (1.4)
  error?: string; // when failed
}

interface Upload {
  sessionId: string;
  runtimeId: string | null; // null only when the Runtime row is gone (revoked before revoking kept Runtimes)
  runtimeName: string | null; // kept after a revoke; null with runtimeId
  runtimeRevoked: boolean; // false when runtimeId is null
  runtimeCreatedAt: string | null; // tells two Runtimes with one name apart
  uploadedAt: string;
  output: GradeOutput;
}

interface UploadResult {
  stored: string[]; // Session ids stored now
  alreadyStored: string[]; // Session ids the user already had
}
```

Browser authorization answers (rules in 1.3, errors in the 1.8 shape):

- Create: a body not sent as `application/json` or not a JSON object answers `400` naming the body, and one over 1 MB answers `413` (the JSON-only rule of 1.2); a `name` that is missing, not a string or breaks the Runtime name rule of 1.3 answers `400` naming `name`.
- Poll: a body not sent as `application/json` or not a JSON object answers `400` naming the body, one over 1 MB `413`, and a `deviceCode` that is not a string `400` naming `deviceCode`; an unknown device code (a user code sent as one included, or a request deleted by the cleanup of 1.9) answers `404`; otherwise `200` with the answered status. Only the `authorized` answer holds the token and the email, and carries `Cache-Control: no-store`; collecting creates the Runtime and the request becomes `used`, so a second poll answers `used`. `authorized` is never answered without a token: a request authorized between the collecting statement and the status read answers `pending`, and the next poll collects it.
- Page routes: no valid login cookie answers `401`; a `:userCode` that `normaliseUserCode` rejects answers `400` naming `code`; no request with that code, or one bound to another user, answers `404`. Only `POST` is exported for Authorize and Deny, so a `GET` to them answers `405`.

These types live in `apps/web/src/api.ts`, used by the pages and the route handlers. It holds them all, `ErrorBody` (the error body of 1.8) and the messages of 3.2 (`ServerMessage`, `DaemonMessage`). Where the daemon keeps its copy of the messages belongs to the daemon's design (`docs/tech/daemon.md` 3).

### 3.2 Runtime WebSocket

The daemon connects to `GET /api/runtime/socket` (any query string) with `Authorization: Bearer <token>`, under the token rule and logging of 1.3, and keeps it open. Without a valid token the server answers a bare `401` and closes the socket, and a bare `500` on a database error; upgrades on other paths go to Next.js (dev hot reload). The server pings every 30 seconds; a connection that answered neither of the last two pings is terminated at the next one. Every message is one JSON object in a text message of at most 64 KB (a larger one closes the connection with `1009`). One connection's messages are handled in arrival order; messages that arrive while the connection is closing are ignored.

```ts
// Server to daemon
type ServerMessage = { type: 'grade'; requestId: string; options: Required<GradingOptions> };

// Daemon to server
type DaemonMessage =
  | { type: 'started'; requestId: string }
  | { type: 'done'; requestId: string; counts: { graded: number; skipped: number; failed: number; estimatedCostUsd?: number } }
  | { type: 'failed'; requestId: string; error: string };
```

- `grade` is the only message the server sends. It never names a path, a command or a file (`docs/dev/security.md`, A06).
- The server adds `uploaded` to the counts from that Runtime's uploads between the request's creation and `done`, and stores `estimatedCostUsd` as sent, or no such key when it is absent.
- The shape: `requestId` a uuid; `counts` exactly `graded`, `skipped` and `failed`, each a safe integer ≥ 0, or those three plus `estimatedCostUsd`, a finite number ≥ 0 (`isCostUsd`, the cost rule of the upload check); an absent `estimatedCostUsd` is accepted for older daemons (1.4); `error` 1–200 characters with no NUL; no other keys. A binary message, or one that is not valid JSON, has an unknown `type` or a bad shape, closes the connection with code `4400` (1.8).
- A message for a request not sent on this connection, or not in the right status, is ignored and logged as a warning without its content.
- A second connection with the same token closes the first with `4409`. Any close fails the requests sent on that connection that are still `waiting` or `running` (1.4), whatever their `runtime_id`; the close does not filter on it. Revoke closes it with `4401` (1.3). Right after the socket is registered the server checks that the Runtime is still in `active_runtimes` (1.9), and closes it with `4401` if not, so a revoke committed during the upgrade's token lookup, which found no socket to close, is not missed (`docs/dev/security.md` A07).

## 4. Class Architecture

### 4.1 Modules

| Module | Responsibility |
| ------ | -------------- |
| `server.ts` | Custom Node server: Next.js request handler plus the WebSocket upgrade at `/api/runtime/socket` (the `/api` route handlers cannot accept WebSockets); marks open grading requests `failed` with `Server restarted` before it listens. Run with `node server.ts` (Node strips the types); it serves the `next build` output, and runs Next.js in dev mode only with `NODE_ENV=development`, which is how `dev:server` runs it locally and in the E2E (1.11). It assumes one server process: the start-up cleanup fails every open request in the database, and the open sockets live in that process's memory, so `online` and starts only see the daemons connected to it. TLS is terminated by the reverse proxy in front of it (Caddy), so the Bearer token never travels in clear (`docs/dev/security.md` A04); the server itself listens on plain HTTP. Plain Node needs the `next/server.js` specifier (`next` has no `exports` map), so every module it loads imports that form, and it imports the `src/server/` modules only after `prepare()`, which sets up the environment `next/server.js` needs |
| `src/api.ts` | The request and answer types of 3.1 and 3.2 |
| `src/server/db.ts` | The Postgres connection and parameterized queries |
| `src/server/auth.ts` | Password hashing, login JWT, cookie, `requireUser` |
| `src/server/http.ts` | The JSON-only body reader with its 1 MB and 5 MB limits, the error answers of 1.8 shared by the server modules, `requestOrigin` (the origin the client used, for `verificationUri`, 1.3), and `isCostUsd`, the cost rule shared by the upload shape check (1.5) and the WebSocket (3.2) |
| `src/server/runtimes.ts` | Runtime tokens and hashing (`newToken`, `tokenHash`, also used by the browser authorization), the token lookup shared by `requireRuntime` and the WebSocket upgrade, revoke, and the open sockets by Runtime id in one map on `globalThis` (`server.ts` and the route handlers load separate module copies); names checked with `checkRuntimeName` |
| `src/server/authorizations.ts` | The browser authorization over `authorization_requests` (1.3, 1.9): create with the cleanup and the user code drawn again on a taken one (`drawUserCode` of `src/user-code-draw.ts`), poll collecting the token and creating the Runtime in one statement, read, Authorize and Deny |
| `src/server/grading-requests.ts` | Option checks (`checkGradingOptions` of `src/grading-options.ts`), start (sends `grade`) and list, status changes, start-up cleanup |
| `src/server/uploads.ts` | Shape check of `GradeOutput`, at-most-once store, Upload history (rows with the Runtime's id, name, created time and revoked flag, from the base `runtimes` table), `GET /api/report` |
| `src/server/socket.ts` | The upgrade at `/api/runtime/socket`, the revoke check after registration, takeover, ping, handling daemon messages, failing requests on close |
| `src/server/test-db.ts` | The test Postgres setup shared by the integration tests: migrations, a throwaway database created with a random name, migrated and dropped with `FORCE` (`createThrowawayDatabase`), the skip note and the CI check |
| `src/server/seed.ts`, `scripts/seed.ts` | The seed of the test accounts and the script that runs it (1.11) |
| `src/backend.ts` | `backend()`: the mock with `USE_MOCK=1`, otherwise the server, for every route handler (1.10) |
| `app/api/**/route.ts` | One thin route handler per row of 3.1, each calling `backend()` (1.10) |
| `app/**/page.tsx` | The pages of 1.7. The signed-in pages live in the `app/(signed-in)/` route group, whose `layout.tsx` adds `AppShell`, with the list at `app/(signed-in)/results/`; `app/layout.tsx` imports the `@fontsource-variable` fonts and adds the `ThemeProvider`. `app/page.tsx` is the landing page and reads the login cookie on the server; `app/authorize/page.tsx` renders `AuthorizeCard`; `app/(signed-in)/results/page.tsx` renders `ResultsPage`; the three detail pages render `DetailPage` inside a `Suspense` boundary (it reads the search parameters); `app/(signed-in)/runtimes/page.tsx` renders `RuntimesPage`; `/login` and `/register` read `next` on the server and pass it through `safeNext` |
| `app/globals.css` | The light and dark theme tokens of the `web-design` skill, the `fade-in` animation and the reduced-motion rule |
| `proxy.ts` | Runs `loginCheck` on every page request: the redirect to `/login?next=…` (1.2) |
| `src/login-check.ts` | `loginCheck` and `LOGIN_COOKIE` (`__Host-skill_scope_login`, 1.2) |
| `Dockerfile` | The production image, built from the repo root: the web build, the production dependencies of `apps/web` and its workspace packages, migrations then `server.ts` at start, app files owned by root (1.11) |
| `deploy/compose.yaml`, `deploy/deploy.sh` | One environment on the VPS (the app and its Postgres, with resource limits, `no-new-privileges` and log rotation) and the script that loads and deploys it, records each loaded image and, for the preview, which PR it holds (`docs/dev/deploy.md`) |
| `src/safe-next.ts` | `safeNext` (the `next` value when it is a same-site relative path, otherwise `/results`) and `RESULTS_PATH`; no Node or Next.js imports, so client code may use it |
| `src/user-code.ts` | `normaliseUserCode` and `USER_CODE_ALPHABET` (1.3); client-safe, while drawing codes is in `src/user-code-draw.ts`, because it needs `node:crypto` |
| `src/user-code-draw.ts` | `drawUserCode`, `EXPIRES_IN` (600 s) and `INTERVAL` (5 s) of the browser authorization (1.3), used by the server and the mock; server-only (`node:crypto`), so client code never imports it |
| `src/runtime-name.ts` | `checkRuntimeName` and `RUNTIME_NAME_RULE` (1.3); client-safe |
| `src/grading-options.ts` | `checkGradingOptions`, `MODEL_ALIASES` and `GRADING_DEFAULTS` (1.4); client-safe |
| `src/clipboard.ts` | `copyToClipboard` (writes text to the clipboard, `false` when the browser has none or refuses); client-safe |
| `src/install-command.ts` | `INSTALL_COMMAND`, the install command of the current release (`docs/tech/cli.md` 1.2); client-safe |
| `src/mock/auth.ts`, `src/mock/test-accounts.json`, `src/mock/report.ts`, `src/mock/grade-outputs.ts`, `src/mock/authorizations.ts`, `src/mock/runtimes.ts`, `src/mock/uploads.ts`, `src/mock/seed-data.ts` | The mock auth API, its test accounts, the mock `GET /api/report` and its Grader outputs, the mock browser authorization API, the mock Runtime and grading request API (with `mockRuntimesOf`, every Runtime of a user, revoked ones included), the mock Upload history, and the data shared with the seed (1.10) |
| `src/report-tree.ts` | `reportTree` (the machine → day → `Report` tree with costs and Session ids), `findDay` (a machine and day from `runtime` and `day`, `'all'` or not found), `dayParam` (the encoded `runtime=…&day=…` of a day's links), `nameClashes` (names held by more than one Runtime), `localDay` and `uploadOrder` (1.6); client-safe |
| `src/report-view.ts` | `findObject` (a Skill or Subagent by name, a Rule File by path), `labelCounts` (the counts per field as the default Markdown lists them, without `cannot_judge` or empty fields), `labelText` (a label as readable lower-case text) and `labelTone` (`bad`, `good` or `neutral`) |
| `components/` | The login and register form shared by both pages; `useUploads` (reads `GET /api/uploads`, `401` goes to `/login`, `reload` reads it again), `ResultsPage` (the results tree), `ReportList` (one day's table; `linkParam` is appended to its row links), `DetailPage` (a detail page's machine and day over `useUploads`), `ObjectDetail` (a detail page, with the Runtime and Day rows when given a `place`), `MachineName` (a machine's name, created time on a name clash and revoked badge), `LabelBadge` (a label in its tone's badge), `AppShell` (the sidebar with Evaluation Results and Runtimes, the email and Log out), `ThemeProvider` and `ThemeSwitch` (`next-themes`), `LandingPage` (the landing page), `AuthorizeCard` (the authorization page), `RuntimesPage` (the Runtimes page and its polling), `CreateRuntimeDialog` (create, the token shown once), `GradingDialog` (start grading), `NotUploadedNote` (the note and copyable prompt for text not uploaded), `EmptyState` (an empty note in a bordered `Empty`), `PageSkeleton` (the placeholder while a signed-in page's first load runs) and `LocalTime` (a time in local time inside `<time>`) |
| `components/ui/` | shadcn components, written by the shadcn CLI: `pnpm dlx shadcn@4.23.1 add <name> -y` in `apps/web` (with `--overwrite` when it asks to replace an existing file), then pinned and formatted. `badge.tsx`, `card.tsx` and `sidebar.tsx` are edited after the CLI (the `web-design` skill says how). Vitest resolves the `@/` imports of these files through the alias in `vitest.config.ts` |
| `hooks/use-mobile.ts` | Written by the shadcn CLI with the sidebar; kept as it ships, so `eslint.config.js` turns off `react-hooks/set-state-in-effect` for it |
| `lib/utils.ts` | `cn`, written by the shadcn CLI |
| `components.json` | shadcn CLI config |
| `next.config.ts` | `agentRules: false`, so `next dev` writes no `AGENTS.md`, and `headers()`, which sends `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY` on every response (`docs/dev/security.md` A02); the shadcn CLI also needs the file to detect Next.js |
| `playwright.config.ts` | Playwright config: Chromium, against `pnpm dev:server` with `DATABASE_URL` from `TEST_DATABASE_URL` (the config throws when it is unset) and a random `AUTH_SECRET` made on each run; started by Playwright, or outside CI one already running on port 3000 (1.11) |
| `e2e/` | The Playwright E2E tests, and `fake-daemon.ts`: a fake Runtime daemon that connects to the Runtime WebSocket with a Runtime token, so a Runtime comes online |

### 4.2 Directory Layout

```text
apps/web/
├── server.ts
├── proxy.ts  next.config.ts  playwright.config.ts  components.json
├── Dockerfile
├── deploy/  (compose.yaml  deploy.sh)
├── e2e/  (fake-daemon.ts)
├── migrations/  (one .sql file per change, the newest 1797400000000_runtime-revoked-at.sql)
├── scripts/
│   └── seed.ts
├── app/
│   ├── page.tsx  login/  register/  authorize/
│   ├── (signed-in)/
│   │   └── layout.tsx  results/  skills/[name]/  subagents/[name]/  rule-files/  runtimes/
│   ├── layout.tsx  globals.css
│   └── api/
│       ├── auth/
│       │   └── register/  login/  logout/  me/
│       ├── authorizations/
│       │   └── token/  [userCode]/ (authorize/  deny/)
│       ├── runtimes/
│       │   └── [id]/ (grading-requests/)
│       └── grading-requests/  report/  uploads/
├── components/
│   ├── credentials-form.tsx  use-uploads.ts  results-page.tsx  report-list.tsx
│   ├── detail-page.tsx  object-detail.tsx  machine-name.tsx
│   ├── app-shell.tsx  label-badge.tsx  theme-provider.tsx  theme-switch.tsx
│   ├── landing-page.tsx  authorize-card.tsx
│   ├── runtimes-page.tsx  grading-dialog.tsx  create-runtime-dialog.tsx
│   ├── local-time.tsx  not-uploaded-note.tsx
│   ├── empty-state.tsx  page-skeleton.tsx
│   ├── *.test.tsx
│   └── ui/
├── hooks/
├── lib/
└── src/
    ├── api.ts
    ├── backend.ts  backend.test.ts
    ├── login-check.ts  login-check.test.ts
    ├── safe-next.ts  safe-next.test.ts
    ├── user-code.ts  user-code.test.ts  user-code-draw.ts
    ├── runtime-name.ts  runtime-name.test.ts
    ├── grading-options.ts  grading-options.test.ts
    ├── report-view.ts  report-view.test.ts
    ├── report-tree.ts  report-tree.test.ts
    ├── clipboard.ts
    ├── install-command.ts  install-command.test.ts
    ├── deploy-files.test.ts  deploy-script.test.ts  globals-css.test.ts
    ├── mock/
    │   ├── auth.ts  test-accounts.json  report.ts  grade-outputs.ts  authorizations.ts  runtimes.ts  uploads.ts  seed-data.ts
    │   └── *.test.ts
    └── server/
        ├── db.ts  http.ts  auth.ts  runtimes.ts  authorizations.ts  grading-requests.ts  uploads.ts  socket.ts  seed.ts  test-db.ts
        └── *.test.ts
```

Tests and coverage cover `src/` and `components/`, except `components/ui/` (written by the shadcn CLI); pages, `lib/` and `hooks/` are not counted.

## 5. Test Plan

| Type | Coverage | Location |
| ---- | -------- | -------- |
| Unit | `backend()` without a database: with `USE_MOCK=1` a test account logs in with a mock login cookie and `POST /api/uploads` answers `404` and stores nothing; with `USE_MOCK` unset, empty, `0`, `true`, `yes`, ` 1` or `1 ` login answers the server's `500 internal` with no cookie and no password logged; `USE_MOCK` read on every call; without it `POST /api/uploads` answering the token `401` with the body unread; in production every mock route `404` with `USE_MOCK=1` and the server without it; the browser authorization page routes answering `401` for no cookie and a mock login cookie without `USE_MOCK` (also in production), accepting a mock login with it, and `404` in production with `USE_MOCK=1` before any login check; the two CLI routes of the browser authorization being the server without `USE_MOCK` (`500` with no database, also in production, the mock storing nothing) and the mock with it; every switched route handler, the two CLI routes included, answering the mock with `USE_MOCK=1` and the server without it. The mock auth API: register (201 with the cookie, email trimmed and lower-cased, bodies that are not a JSON object, a `Content-Type` of `text/plain`, `application/x-www-form-urlencoded` or none answering `400` naming `body` with `application/json; charset=utf-8` accepted, a body over 1 MB answering `413`, missing or non-string fields, an email without `@`, an email holding a NUL or of 255 characters after trim (254 accepted), the `@` rule before the email rules before the password, passwords of 7 and 73 bytes counted in bytes, `409` for a test account's or an earlier email in any case or spacing, two registers of one email at once, test accounts never changed), login (each test account, mixed case and spaces, one `401` body for a wrong password and an unknown email, the `Content-Type` and 1 MB rules of register), `me` and logout (missing, empty, unknown and logged-out cookies, a login id under the unprefixed `skill_scope_login`), all four routes answering `404 not_found` with no cookie in a production build, the test accounts file; the login check (redirects without the cookie or with an empty one, `/`, `/login` and `/register` pass, also with a `next` query, a non-empty cookie passes, a cookie of another name does not, the unprefixed `skill_scope_login` does not, the redirect's `next` keeps the path, the query and the percent-encoding); `safeNext` (same-site paths answered as they are or in their resolved form; refused, answering `/results`: non-strings, empty and relative values, protocol-relative values, backslashes, absolute URLs and other schemes, control characters and spaces, and dot-segment values that resolve to `//host`); `normaliseUserCode` (every letter of the alphabet, case, spaces and hyphens normalised; malformed: vowels, digits, 7 or 9 letters, other separators, markup, and non-ASCII input that upper-cases into the alphabet); the browser authorization mock (create with every field, the name trimmed, bad names (also with a control or format character) and bodies, distinct codes and a taken user code drawn again, also an expired one's, `verificationUri` on the `Host` and `X-Forwarded-Proto` origin; poll pending, authorized with the token and the authorizing email once and `Cache-Control: no-store`, then `used`, denied, expired at 600 s, a final status winning over expiry, two polls at once giving one token, unknown device codes and a user code sent as one, bad bodies, no user id in any answer and an email only in the authorized one; read, authorize and deny without a valid login, with a malformed or unknown code, by the binding user and by another user answering `404`, on expired, denied and used requests, a name holding HTML answered unchanged, no device code or token in a page answer; every route answering `404` in a production build); the report mock (each test account and a registered user, missing, empty, unknown and logged-out cookies answering `401`, `404 not_found` in a production build, the mock Grader outputs holding each filtered-out item, the skipped Session only in the conditions, the Mock Report's `gradedSessionCostsUsd`, `no-consent@example.com` getting the Report of the outputs without text); the mock outputs without text (an empty `reason` everywhere, an empty instruction `quote`, no other quote, cause or suggestion key, `~/` paths, everything else and the skipped Session unchanged, `MOCK_GRADE_OUTPUTS` not changed, the Report they give) and `mockOutputsOf` for each test account and a registered user; `findObject` (per kind, unknown names and paths), `labelCounts`, `labelText` and `labelTone` (readable lower-case text for every label, tones, `cannot_judge` and Grader failures left out, the counts matching the default Markdown, every problem holding a bad label); `checkRuntimeName` (accepted names; refused: non-strings, empty, 101 characters, control and format characters); `checkGradingOptions` (defaults, boundaries, models; refused: non-objects, bad models including a leading `-` and shell characters, out-of-range, non-integer and string numbers, no value in the message); the Runtime mock (the seed per account and only once, `401` and production `404`, create offline with a token answered once and bad names, create and start under the `Content-Type` and 1 MB rules, revoke failing open requests, hiding the Runtime and answering its requests with `runtimeId` `null`, another user's, unknown and non-uuid ids `404` with `No such Runtime`, revoke and start with the user's own id in upper case, start `202` waiting, an id that is not a uuid answering `404` before the body, the body checked before the Runtime, `runtime_offline` and `run_in_progress` with the server's messages, bad options before state, the 20 newest requests and only the user's, the seeded `done` request with its estimated cost); the Upload history mock (S1 and S2 with their estimated costs, S3 without; each test account and a registered user with Runtime ids of its own, the order by upload time then Session id, each row's Runtime id, name, created time and revoked flag, S1 under the revoked `old-laptop`, whose id `/api/runtimes` does not list and which can be neither revoked nor started, `work-laptop`'s id the one `/api/runtimes` lists, revoking `work-laptop` marking its rows revoked with the name kept and leaving another user's rows alone, the ids derived from the user and the name so a dropped state gives them back, every mock output once and unchanged, no user id or email, `401` and production `404`, `no-consent@example.com` with the same times and Runtime names and the outputs without text); the results tree (`localDay` in the local time zone; machines by newest upload with ties by id, days newest first, each day's `Report` in upload order; two Runtimes with one name as two machines and `nameClashes`; the rows with no Runtime as one machine; day and machine costs with skipped and cost-less Sessions adding 0; each day's and machine's Session ids; days following the time zone; `findDay` for both absent, a known pair, `none`, and the pairs not found; `dayParam` read back unchanged also for an id holding `&`, `=`, a space and `/`; empty input); the test accounts file holding the three accounts; `INSTALL_COMMAND` is the Release URL of the version in `packages/cli/package.json` | `apps/web/src/backend.test.ts`, `apps/web/src/install-command.test.ts`, `apps/web/src/mock/auth.test.ts`, `apps/web/src/login-check.test.ts`, `apps/web/src/safe-next.test.ts`, `apps/web/src/user-code.test.ts`, `apps/web/src/mock/authorizations.test.ts`, `apps/web/src/mock/report.test.ts`, `apps/web/src/report-view.test.ts`, `apps/web/src/runtime-name.test.ts`, `apps/web/src/grading-options.test.ts`, `apps/web/src/mock/runtimes.test.ts`, `apps/web/src/mock/uploads.test.ts`, `apps/web/src/report-tree.test.ts` |
| Unit | Without a database: the auth bodies of register and login (a `Content-Type` of `text/plain`, `application/x-www-form-urlencoded` or none answering `400` naming `body` with no bcrypt, `application/json; charset=utf-8` accepted, not JSON, `null`, an array, a string or number, missing or non-string `email` and `password`, `413` from `content-length` or from the body's UTF-8 bytes over 1 MB, a streamed body refused once past 1 MB with the rest unread and the stream cancelled, exactly 1 MB passing); register's email rules (no `@`, only spaces, a NUL, 255 characters after trim, 254 passing) and passwords of 7 and 73 bytes counted in bytes (8 and 72 passing); login answering the one `401` with no query or bcrypt for a 7- or 73-byte password, an email with a NUL or of 255 characters; `requireUser`, `me` and `logout` answering `401` for no cookie, an empty one or one of another name (no warning), and for a value that is not a JWT, another secret, an expired JWT, `alg` `none` or HS512, a `sub` that is not a uuid or missing (a warning without the value); `AUTH_SECRET` unset, empty or of 31 bytes answering `500 internal` from all five and never shown, 32 bytes accepted; `DATABASE_URL` unset answering `500 internal` with no credentials logged; `query` rejecting when `DATABASE_URL` is unset or empty, `closeDb` with no pool, `isUniqueViolation`; `requireRuntime` answering the one token `401` with no query for no header, an empty one or one of spaces (no warning) and for a malformed one (another scheme or case, two spaces, no `ssr_`, a wrong length, characters outside base64url; a warning without the token), and `500 internal` with a `runtimes:` log holding no token or hash when there is no database; the Runtime and Upload history routes and the report answering `401` with no login cookie, also with a Runtime token; `POST /api/uploads` answering the token `401` before reading the body (not JSON, not `application/json`, a stream never pulled, a login cookie only), and `500 internal` with a `runtimes:` or `uploads:` log holding no token, hash or body; the `GradeOutput` shape check: the full and minimal outputs, the Grader's failure shapes, every label, `usage`, `results`, `instructions` and `evidence` empty, any finite number, 1 and 100 outputs, text of 1,000 UTF-16 units (plain and surrogate pairs) and non-text strings over 1,000 accepted; refused, each at its path without the value or key: other body keys (`__proto__` included), 0 or 101 outputs, non-objects, a wrong `status` or `target.kind`, unknown keys and keys of another shape at every level, a wrong label at every label field, `null` for an optional field, a string or non-finite number where a number belongs, non-arrays, bad evidence items, text of 1,001 units, a `sessionId` of 0 or 201 characters, NUL and lone surrogates, absent required fields, and checking stopping at the first failure; `estimatedCostUsd` of `0`, `0.31` and `1e6` accepted, refused when negative, a string, `null`, `true`, `NaN`, infinite, an array, an object or `1e400`, and on a skipped output as an unknown key. `checkGradingOptions` of `src/grading-options.ts` (defaults, each field at its edges, a `model` that is missing, empty, starts with `-`, `.`, `_` or `:`, is over 100 characters or holds a space, `/`, `;`, `$`, a newline, a NUL or a non-ASCII letter, `null`, a string, a non-integer, an unsafe integer, `NaN` or `Infinity` where a number belongs, unknown keys left out, the message naming the first failing field and never the value); start and list answering `401` with no login cookie, also with a Runtime token; the status changes rejecting with the database error; `parseDaemonMessage` (each type accepted, upper-case uuids, counts of 0 and `Number.MAX_SAFE_INTEGER`, `done` with `estimatedCostUsd` `0`, `0.31`, `1e6` and `5e-7` answered with the cost and without it answered with no such key, error text of 1 and 200 characters with HTML and non-ASCII; refused: not JSON or not an object, a missing, unknown or non-string `type`, a bad `requestId`, an extra key at either level including `__proto__`, bad counts including `uploaded` and `1e400`, an `estimatedCostUsd` that is negative, a string, `null`, `true`, an array, `{}` or `1e400`, the cost with `uploaded`, `__proto__` or another extra key, with a missing or bad count, or at the message level, a missing, empty, 201-character or NUL-holding error); the upgrade on a real HTTP server: no, an empty or a malformed `Authorization` answering a bare `401` (a warning without the token for a malformed one), a well-formed token with no database a bare `500` with a `socket: internal error` log holding no token or hash, other paths going to the other upgrade listener; `runtimeSockets` shared with a fresh module copy and `openSocket` only while the socket is `OPEN`; `requestOrigin` (`https` only when `X-Forwarded-Proto` is or starts with `https`, never another scheme, the `Host` in lower case, the request URL's origin with no `Host` or one that does not form a URL); `drawUserCode`; the browser authorization page routes answering `401` with no, an empty or a non-JWT cookie before any query; create and poll refusing a body not sent as `application/json`, not a JSON object or over 1 MB, create a bad name and poll a non-string `deviceCode`, each before any query; a valid create and poll with no database answering `500 internal` with no name, code or token logged | `apps/web/src/server/*.test.ts` |
| Unit | The deploy files (`DEPLOY-F`, plain text checks): every `FROM` of `Dockerfile` an exact `x.y.z` tag with the Node major of `.nvmrc`; `compose.yaml` on `postgres:19.0` like CI, with no published ports, `mem_limit`, `cpus` and log rotation on both services, none named `web`; no `USE_MOCK` or seed in the image, the Compose file or `deploy.sh`, which runs in strict mode with `umask 077` and no trace; the deploy job needing `ci` and only for `main` and same-repo PRs, never `pull_request_target`, one concurrency group shared by every PR's preview deploy and never cancelled in progress, no workflow that removes an environment, secrets only as `NAME: ${{ secrets.NAME }}` lines under `env:`, no `${{` in a `run:` value, the host key checked. `deploy.sh` against a fake `docker` and `df` (`DEPLOY-S`): the hostnames and site text, refused environments, SHAs, PR numbers and extra arguments (exit 2, the argument never printed, no call, no file touched), `app.env` made once with mode `0600` and secrets never printed, the order inspect, compose up, validate, reload, no reload for an unchanged site file, the old site file back after a failed validate or a failed reload, compose failing leaving the site file alone, image bookkeeping, the lock, `DOCKER_HOST`, the 10 GB guard of `load` and the SHA it records, the preview's PR record and database reset on a PR switch (never for the same PR, never for production), and other site files and other Docker objects untouched | `src/deploy-files.test.ts`, `src/deploy-script.test.ts` |
| Unit | The reduced-motion rule of `app/globals.css` (`CSS-01`, a plain text check): exactly one `@media (prefers-reduced-motion: reduce)` block, holding a rule on `*, ::before, ::after` that sets `animation-duration` and `transition-duration` to a near-zero duration and `animation-iteration-count` to `1`; the check itself (`CSS-02`) refuses two blocks, the rule outside the block and a missing property | `src/globals-css.test.ts` |
| Integration | Against a test Postgres from `TEST_DATABASE_URL`, with the migrations applied by the `node-pg-migrate` runner: the migration (run again answers nothing, the five tables, the `active_runtimes` view and `runtimes.revoked_at`, unique `users.email`, unique `authorization_requests.user_code`, an index on `authorization_requests.expires_at`, `authorization_requests.status` accepting the four stored statuses and refusing `expired`, `PENDING` and an empty one, `one_open_request_per_runtime` refusing a second open request on a Runtime and allowing closed ones and other Runtimes, a `grade_outputs` row naming no Runtime refused with code `23503`, values passed as parameters, `closeDb` reopening the pool); register (201 with the trimmed lower-case user and no password, the cookie with a 30-day HS256 JWT, a cost-12 bcrypt hash stored, passwords of 8 and 72 bytes and an email of 254 characters, `409` in other case and spacing, two registers at once, `AUTH_SECRET` unset storing no user); login (mixed case and spaces, one `401` for a wrong password, an unknown email and an email without `@`, a 73-byte password whose first 72 bytes match refused, one bcrypt compare for an unknown email); `requireUser`, `me` and `logout` with the cookie of register and login (the set-cookie header named `__Host-skill_scope_login` with no `Domain`), logout clearing it with `Max-Age=0`, a valid JWT under the unprefixed `skill_scope_login` answering `401` on every logged-in route, a deleted user's JWT answering `401`; no credentials, hash, secret or JWT in logs or answers; Runtimes: create (`201` with the Runtime and its `ssr_` token, only its SHA-256 stored, the trimmed name, names of 1 and 100 characters after trimming, refused names, including control and format characters, other body keys ignored, a body not sent as JSON or over 1 MB), list (newest first with ties by id, only the user's, no token or hash), revoke (`204`, the row kept with `revoked_at` and `token_hash` `revoked:<id>`, its `waiting` and `running` requests `failed` with `Runtime revoked` while closed requests and other Runtimes' requests are untouched, its requests and outputs keeping its `runtime_id`, another user's Runtime, an unknown id, a second revoke and an id that is not a uuid answering `404` and changing nothing; afterwards the Runtimes list leaving it out, the grading requests list answering `runtimeId` `null` and the Upload history keeping its name with `runtimeRevoked` `true` while a live Runtime stays listed; the old lookup on `runtimes` by the original token's hash finding no row), `requireRuntime` (a valid token, one `401` for an unknown and a revoked token, the revoked Runtime's row still present); uploads (stored in body order with one upload time, a repeated upload and a Session id repeated in one body skipped, once per user and not per Runtime, two uploads of one Session id at once, `lastUploadAt` set only when an output is stored, one invalid output refusing the whole body, NUL, a lone surrogate and `1e400` answering `400`, an unknown or revoked token answering `401` before the body is read, the 5 MB limit from `content-length` and while streaming with exactly 5 MB and 2 MB passing, a Runtime revoked after the token check by the real revoke answering `401`, storing nothing and keeping the row, a live Runtime sending only Session ids the user already has getting them all in `alreadyStored`, concurrent uploads from one Runtime with different Session ids all answering `200` with every output stored (the lock window is short, so a run may not hit it), any other statement error answering `500` without its detail, a graded output's `estimatedCostUsd` stored, answered in the Upload history and in the report's `gradedSessionCostsUsd`); the Upload history (each item with exactly its Session id, Runtime id, name and created time as `/api/runtimes` lists them, revoked flag, time and output, newest first with ties by Session id descending; two Runtimes with one name each naming their own id and created time; a row with a `NULL` `runtime_id` answering `null` id, name and created time and not revoked; a revoked Runtime's outputs keeping its name, id and created time with `runtimeRevoked` `true` while the Runtimes list, the grading requests and the report stay as #127 leaves them; a revoked and a live Runtime with one name staying apart; another user's outputs and Runtimes never named, also with the same Runtime name) and the report (`buildReport` in upload order, the reverse of the history); only the user's own outputs; no token, hash or output text in logs or refusals. The setup shared by these tests (migrations, the skip note and the CI check) is in `src/server/test-db.ts`. The tests are skipped with a note when `TEST_DATABASE_URL` is unset, and fail when `CI` is set without it; `pnpm --filter @skill-scope/web test-db` starts `postgres:19.0` on `127.0.0.1:55432` with `trust` auth, and CI runs the same image as a service. Grading requests: start (`202` with the stored request and defaults, exactly the `grade` sent, unknown keys neither stored nor sent, each refused option, the body rules, another user's or an unknown Runtime and a non-uuid id answering `404`, the body checked before the Runtime, no or a closing socket answering `409 runtime_offline`, an open request answering `409 run_in_progress` while done and failed ones and other Runtimes do not block, two starts at once with exactly one `202`, a failing send answering `202` with the request `failed`, a Runtime revoked before the insert by the real revoke, or before the start, answering `404` with nothing inserted and the row kept, a start on a live Runtime with no open request inserting one, any other statement error `500` without its detail), list (the 20 newest of 21 with ties by id, `counts` and `error` only in their status, only the user's, `runtimeId` `null` after revoke, a statement error answering `500`), each status change in every wrong status and for another Runtime's or an unknown request changing nothing, `uploaded` counting only that Runtime's outputs between the request's creation and `done`, `markDone` storing `estimatedCostUsd` (`0.31` and `0`) when sent and no such key when absent, and the list answering it on that `done` request, `failRequests` failing every listed open request, also one of another Runtime, whatever its `runtime_id`, and nothing else, and the start-up cleanup on a throwaway database (`createThrowawayDatabase`); `online` from the open sockets and revoke closing the socket with `4401` after the requests are failed. The WebSocket on a real HTTP server on an ephemeral port with a `ws` client as the fake daemon: a valid token opening it with `online` true until the close, an unknown, revoked or malformed token answering `401` (the revoked Runtime's row still present), a handshake with no key answering `400`; `grade` sent, `started`, `done` with `uploaded` and `failed`, `done` with `estimatedCostUsd` storing it and without it (a CLI v0.1.0 daemon) storing no such key, a negative or a string cost, or the cost with `uploaded`, closing with `4400` and failing the open request; messages in the wrong status, for another Runtime's request, for an unknown id or for a request sent on an earlier connection ignored with a warning; each bad shape, a binary message and a message over 64 KB closing the connection and failing its open request; a failing job logged without detail and not blocking the next; a close failing only the open requests sent on it, also after an ignored `done` and whatever its `runtime_id` (a `NULL` one from before the `revoked_at` migration); a Runtime revoked during the upgrade's token lookup closed with `4401` and unregistered, its row kept with `revoked_at`; a `done` sent right before a close applied first; a second connection taking over with `4409`, a message on the closing socket ignored, the old close failing only its own requests; revoke closing with `4401` and the request staying `Runtime revoked` with its `runtime_id` kept; ping and pong with fake timers (terminated at the third unanswered tick, a pong resetting the count); no token, hash, header or message content in logs. The seed, each test on its own throwaway database: `NODE_ENV=production` and a database not on this machine (another host, no host, a `host` query parameter, a URL that does not parse) refused before connecting, also without a database, while `localhost`, `127.0.0.1` and `[::1]` pass; the three users with the ids, emails and times of `test-accounts.json` and cost-12 bcrypt hashes of their passwords; the server's login of each; `empty@example.com` with only a user, the others with three Runtimes: two offline ones with distinct token hashes and `old-laptop`, revoked with its fixed times and `revoked:<id>` as its hash, holding S1; the server's Runtimes (but `online`), finished grading requests and report equal to the mock's for each account, and its Upload history too but for the Runtime ids, `work-laptop`'s being the one the server lists and `old-laptop`'s one it does not; every seeded output passing the upload shape check; every row on a Runtime of its own user; a second run and two runs at once adding nothing more; an account that exists already left as it is while the others are seeded; no password, hash or URL logged. The browser authorization: create answering the six fields with `verificationUri` on the public `https` origin behind the edge proxy, the row holding the device code only as its SHA-256, the name trimmed and 600 s to expiry, refused names storing nothing, a taken user code (pending, expired, used or denied) drawn again and ten misses answering `500`; the cleanup deleting requests expired over a day ago (then `404` and the code free again), keeping the rest, and not running on a refused create; poll `pending`, unknown device codes `404`, the token with the authorizing account's email creating exactly one Runtime with only the token hash, the token working for `requireRuntime`, listed offline and refused once revoked, `used` on a second poll, five polls at once giving one token and one Runtime, `denied`, expiry by Postgres time (also for an authorized uncollected request, while `denied` and `used` stay), no user id in any answer, `Cache-Control: no-store` only on the token answer; read by any user while pending, code normalisation, malformed codes `400`, unknown codes `404`, a bound request `404` to another user with a warning and unchanged, `used` and `expired` reads, a name holding HTML unchanged; Authorize and Deny binding the request, repeated and crossed decisions keeping the first, expired requests unchanged, two decisions at once by one user agreeing and by two users giving one `200` and one `404`; the log events with user and Runtime ids and never a code, token, hash or name. Later: each route handler of 3.1 against a test Postgres, logged out | `apps/web/src/server/*.test.ts` |
| Component | React Testing Library in jsdom: the list page as a grouped table (the empty note, group rows and counts, `None graded.`, label badges with readable text and tone, "—" for an object with only `cannot_judge` or a Grader failure, no raw label values, problem count and dash, links with encoded names and paths, `linkParam` appended to every link, skipped Sessions, Grader failures and `cannot_judge` not shown, a path holding HTML as text), the detail page (breadcrumb, `h1`, properties panel, one card per problem with its quote and occurrences, a problem without a quote, Grader failures and `cannot_judge` not shown, an unknown name or path, HTML in the name and in Grader output as text, occurrences and problems without uploaded text left out, the note once above the remaining cards, no "No problems." with the note, the properties panel unchanged, an empty quote not a quote block, no note where nothing was left out, the Runtime and Day rows first for a day (the name, a revoked badge, "Revoked Runtime", the created time on a clash), "All Runtimes" and no Day for all, neither row without a place), the detail pages over `GET /api/uploads` (a machine's day with only its counts, all outputs and "All Runtimes" without parameters, not found for an unknown id, a day the machine has no outputs on, another machine's day, `none` with no such machine and only one parameter, a revoked machine's day on the Subagent and Rule File pages, `401` to `/login` and the load error), `useUploads` (nothing before the answer, `200` with one fetch, no fetch on a re-render, `401` going to `/login`, `500` and a network error, `reload` fetching again, also after a failure), `ResultsPage` (one `GET /api/uploads`, one open section per machine in tree order with its name as text, the revoked badge, "Revoked Runtime" and the created time only on a clash, open days as `h3` newest first each with its own table, machine and day costs, the cost note once, the empty sentence with no note or tree, row links carrying the machine and day, collapsing one level leaving the others open, `401` to `/login` and the load error), `AppShell` (email, an email holding HTML shown as text, `me` failing, Log out also when the request fails, `aria-current` on the active entry, the Evaluation Results and Runtimes links and no History link, each current on its page), `ThemeSwitch` (system default, each choice applied and saved, a saved choice winning), `CredentialsForm` (success going to `next`, a failed login shown as text with no navigation, the switch link keeping `next` unless it is `/results`), `LandingPage` (the header and hero actions logged out and logged in, one `h1`, the `ReportList` inside an inert frame with a mock-data caption, no detail link outside it, the three steps with their commands (the install command, then `skill-scope grade --model sonnet` and `skill-scope report`, with the Node version from `engines`), no `pnpm` command or clone step on the page, the privacy text claiming nothing more, the GitHub link in the footer only, an empty Report) and `AuthorizeCard` (no code, malformed codes from the URL and typed, a typed code going to its normalised URL, the `GET` with the normalised code, unknown code, pending with the name as text in a `break-all` element, Authorize and Deny with the buttons disabled while they run, answers of `expired`, `404` and `500`, each final state, `401` going to `/login` with the page as `next`, a network error, `aria-hidden` skeleton lines in the card while the request loads, gone once it answers or fails), `RuntimesPage` (rows, badges, times and "Never", Start grading disabled offline, HTML as text, request statuses with counts and the estimated cost, a `done` request without a cost showing only its counts, error and "Revoked Runtime", empty states, polling every 3 s whatever the lists hold and stopping on unmount, a tick skipped while the last poll is in flight, a Runtime turning online and offline, added or removed on a poll, only the skeleton before the first answer and gone after it, also after a failed first load and its retry, a failed first load tried again, the first load shown under React Strict Mode, failed polls, an older answer dropped, an open dialog surviving a poll, `401` to `/login?next=/runtimes`, revoke with confirmation), `GradingDialog` (no default model, Other, refused models and limits sent nowhere, the body sent, `409 runtime_offline` and `run_in_progress` messages, `400`, `404`, `500`, reset on close), `CreateRuntimeDialog` (token shown once and apart from the install and connect commands, the connect command with `--with-token`, install first, no `pnpm` text and no copy button for either command, copy, gone after closing, no close while the create runs, `400` name message, errors), `NotUploadedNote` (the note, the one-line preview of the exact prompt, copy with "Copied.", a missing or refusing clipboard, no heading), `EmptyState` (the text in a bordered `Empty`, the icon hidden in the media tile before it, no heading, alert or status) and `PageSkeleton` (`aria-hidden` placeholders, no heading, table, row, alert, status, `code` or text) | `apps/web/components/*.test.tsx` |
| E2E | Playwright in Chromium against `server.ts` in dev mode over the test Postgres, after `migrate` and `seed` (`dev:server`, 1.11), with `e2e/fake-daemon.ts` as the daemon where a Runtime must be online; dev mode, so no build is needed: log in as `full@example.com`, open the list page and the grilling Skill page from the `work-laptop` machine (its URL carrying `runtime` and `day`), where a reason holding HTML shows as plain text and no alert fires (E2E-01); at 390 px no page, table container (one per day) or quote scrolls sideways, list rows stack and the sidebar opens from its trigger (E2E-02); with a dark system scheme, pages follow it until Light is chosen, the choice survives a reload and logging out, and System follows the system again (E2E-03); E2E-01..03 land on `/results` after login. The landing page logged out and logged in, its framed list inert to clicks and Tab, Register landing on `/results`, and a `next` that leaves the site refused (E2E-04); at 390 px with a dark system scheme, `/` logged out and logged in and `/authorize` without a code and with a 100-character name do not scroll sideways (E2E-05); a cookie-less context plays the CLI: create, open the verification URL logged out, log in and come back, a `GET` to authorize answering `405`, poll `pending`, Authorize, poll the token with the email, then `used`; a new user registering on the way comes back to the request; Deny, then poll `denied`, all against the real server routes (E2E-06); the framing headers on `/`, `/login`, an API answer and `/authorize` (E2E-07). The Runtimes page as a freshly registered user: both empty states, create with the token shown once apart from the commands, the install command before the connect command, and copied, offline until the fake daemon connects with the token, then online without a reload, start grading with the daemon getting exactly the model and the default limits, `run_in_progress`, the daemon's `started` and `done` showing `running` then `done` with counts and no cost, a start after `done`, revoke with Cancel and confirm failing the open request with `Runtime revoked` and closing the daemon with `4401` (E2E-08); an HTML name as text, a refused name, another user's Runtime (one the test created) answering `404` (E2E-09); at 390 px with a dark system scheme, `/runtimes` with a 100-character name and each dialog open, the grading dialog on a connected Runtime, does not scroll sideways (E2E-10); polling with no Runtime and no request, a Runtime created elsewhere, coming online and going offline shown without a reload, and an open request that closing the daemon fails with `Runtime disconnected` (E2E-11).  The seeded `done` request's estimated cost and both seeded Runtimes offline on `/runtimes` as `full@example.com` (E2E-16). As `no-consent@example.com`: the note and prompt on the grilling Skill page with no problem card or quote and the panel's `1 problem`, Copy prompt putting the exact prompt on the clipboard, `archify` with "No problems." and no note, the `~/example/CLAUDE.md` page with only the note (E2E-17); at 390 px with a dark system scheme, the Skill page does not scroll sideways and the prompt preview stays on one cut line (E2E-18). As a freshly registered user, a connected Runtime's upload with its token: a malformed and an unknown token answering `401`, `stored` then `alreadyStored`, the `done` request with `1 uploaded` and no cost, the machine named after the Runtime on `/results`, the `GET /api/uploads` row with the Runtime's id, name, created time and `runtimeRevoked` `false`, `401` for `GET /api/uploads` without a login and for a `POST` from the browser, which has no Runtime token, and `empty@example.com` still with no uploads (E2E-19). In `e2e/estimated-cost.spec.ts`, as a freshly registered user, the fake daemon's `done` with `estimatedCostUsd` `0.31` showing `estimated cost $0.31` on `/runtimes`, `GET /api/grading-requests` answering it, and the connection staying open (E2E-20); a cookie-less context plays the CLI against the real server: `verificationUriComplete` on the server's origin, a freshly registered user authorizes on the page, the poll answers a real `ssr_` token and that user's email, then `used`, the code answering `404` to `full@example.com`, the Runtime listed under its name and offline, online once the fake daemon connects with the token, and Revoke closing it with `4401` (E2E-21). The results tree in UTC (`timezoneId`) as `full@example.com`: `work-laptop` with $0.47 and day `2026-12-10`, then `old-laptop` with its revoked badge, $0.31 and day `2026-12-03`, the grilling Skill under both, collapsing `work-laptop` hiding only its table, and the link under `old-laptop` opening the Skill page with its Runtime and Day rows (E2E-22); a freshly registered user's Runtime uploads one output and is revoked: `/results` still shows the machine by name with its revoked badge and `/runtimes` no longer lists it (E2E-23). Run in CI and by hand with `TEST_DATABASE_URL` set and `pnpm --filter @skill-scope/web e2e` | `apps/web/e2e/` |
