# Web

`apps/web` is the server and the web UI in one Next.js app. A Skill author registers, connects each machine (by authorizing it in the browser or with a Runtime token), starts grading on a connected Runtime, and reads the Evaluation Results that their own Runtimes uploaded. The pages call only the JSON API in this doc, so the pages and the API can be built apart against it. The route handlers call the real server in `src/server/`; a mock of the same API stays behind `USE_MOCK=1` for local development without a database (1.10). Raw Sessions never reach the server: it receives only Evaluation Results and excerpts the user approved (PRD §5); the upload allowlist (`docs/dev/security.md` A06) decides which fields of a Grader output may be uploaded (1.5).

## 1. Functional Definition

### 1.1 Responsibilities

| Does | Does not |
| ---- | -------- |
| Show a public landing page at `/` | Pricing, analytics or a docs site |
| Register and log in Skill authors with an email and a password | Teams, roles, sharing, password reset or email verification |
| Create, list and revoke Runtime tokens; authorize a machine from the browser (1.3); show whether each Runtime is online | Install, start or update the CLI or the daemon |
| Start a grading run on an online Runtime and show its status and how many of its Sessions are done | Grade, read Sessions or call a model: the Runtime does that on the user's machine |
| Accept uploads of Grader outputs from a Runtime, at most once per Session | Accept uploads from the browser; take raw Session content |
| Show the Evaluation Results built by `buildReport` from `@skill-scope/report` | Compare versions, filter, rank, show per-Session detail of a run, or keep progress after a restart |
| Show every uploaded Grader output (Upload history) | Edit or delete uploaded outputs |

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
- Revoking deletes the Runtime row: its token stops working, a grading request still `waiting` or `running` on it becomes `failed` with `Runtime revoked` and its finish time, in the same statement as the delete, and then its open WebSocket is closed with code `4401`. Outputs it uploaded are kept. Another user's Runtime, an unknown id or an id that is not a uuid answers `404`; an id that is not a uuid answers without a query.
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

The options are the CLI's `grade` options except `--db` and `--max-cost`, with the same defaults and rules (`docs/tech/cli.md` 1.3), as JSON fields: `model` (`--model`), `days`, `skipChangedWithinMinutes` and `limit`; `model` is optional, and an absent `model` means the default with fallback, haiku or else sonnet (`docs/tech/grader.md` 1.10), so the options are stored and sent without the key; the server sends no spending cap: the daemon caps every web-started run at the CLI's $5 default (`docs/tech/daemon.md` 1.5). A number must be a safe integer in range; a string where a number belongs is rejected. Because `model` now comes over the network and is passed to the model CLI, the web adds one rule: when present it must match `^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$`, so `null` or `''` answers `400` naming the model. The body follows the JSON-only rule of 1.2 with the 1 MB limit. An absent `days`, `skipChangedWithinMinutes` or `limit` takes its default; `null`, a string, a non-integer or an unsafe integer answers `400` naming the field. Unknown keys are ignored, and the stored options hold only the three limits and `model` when given. The server checks the options, and the daemon checks them again before it grades. A CLI v0.1.0 daemon refuses options without `model` (`docs/tech/daemon.md` 1.8).

`checkGradingOptions` in `src/grading-options.ts` applies these rules and fills in the defaults; the server, the mock route and the grading dialog of `/runtimes` use it.

| Status | Meaning |
| ------ | ------- |
| `waiting` | Stored and sent to the Runtime, which has not started it yet |
| `running` | The Runtime took the grading lock of its local store and is grading or uploading, and reports progress |
| `done` | The Runtime graded, uploaded and reported counts |
| `failed` | The Runtime reported an error, disconnected or was revoked before `done`, or the server restarted |

- Starting needs a login. Another user's Runtime, an unknown id or an id that is not a uuid answers `404` (the last without a query). It answers `409` with code `runtime_offline` when the Runtime has no open WebSocket, and `run_in_progress` when the Runtime already has a request that is `waiting` or `running`; of two starts at once, the unique index (1.9) lets exactly one win. Otherwise it answers `202 { request }` with the request `waiting`. If the `grade` cannot be sent after the request is stored, the request becomes `failed` with `Runtime disconnected` and the answer shows that.
- `GET /api/grading-requests` answers the user's 20 newest requests by creation time, then id, both descending.
- The daemon's messages change the status (3.2): `started` turns `waiting` into `running`, `done` turns `running` into `done`, and `failed` turns `waiting` or `running` into `failed`. Each is one conditional update on the request, its Runtime and its status, and counts only for a request sent on that connection. The server sets no timeout: a request the daemon never starts stays `waiting` until the Runtime is revoked or its connection closes.
- What the daemon does for a request: open the local store at its default path (`defaultStorePath`, `docs/tech/store.md` 1.3), take its grading lock (`docs/tech/store.md` 1.7), run `runGrading` with the options, then upload every Grader output in the local store that it has not uploaded yet, including outputs of CLI runs, and report the counts. How the daemon remembers which outputs it uploaded belongs to the daemon's own design (`docs/tech/daemon.md` 1.6); the server's at-most-once rule (1.5) makes a repeated upload harmless. If a CLI run holds the lock, the request fails with `Another grading run is using this database`. Outputs of CLI runs made with `--db <other path>` are never uploaded.
- `counts` on a `done` request: `graded` and `skipped` are the saved outputs with status `graded` and `skipped`, `failed` the Sessions that could not be read or graded, `uploaded` the outputs that Runtime uploaded between the request's creation and `done`, by Postgres time, and `estimatedCostUsd` the run's estimated cost in US dollars (`docs/tech/core.md` 1.4 for `runGrading`). The daemon sends `estimatedCostUsd` in `done` (3.2) and the server stores it as sent; the mock and the seed (1.11) fill it in too. It stays optional because a daemon older than this (CLI v0.1.0) sends `done` without it: then the request has no cost and the page shows the counts with no cost.
- `error` on a `failed` request is a short message from the daemon or the server. It never holds Session content, paths, keys or tokens. From the daemon it is 1–200 characters with no NUL, stored as given.
- `progress` on a `running` request: `{ done, total }`, the last `progress` message (3.2) of a request sent on the Runtime's open connection, with the counts of `docs/tech/core.md` 1.4 (`total` the distinct selected Sessions, `done` those finished with). It is kept in server memory on that connection (`RuntimeSocket.progress`), never stored in the database, and answered by `GET /api/grading-requests` only while the request is `running`, so it is scoped by user like the rest of the list. It is dropped on `done`, `failed`, a close or a takeover, and is gone after a restart; the request then fails anyway. A CLI v0.1.0 daemon sends none, so the page shows no bar.
- When a WebSocket closes while a request sent on it is `waiting` or `running`, the request becomes `failed` with `Runtime disconnected`. At start-up, before it listens, the server marks every `waiting` or `running` request `failed` with `Server restarted`.

### 1.5 Uploads

- `POST /api/uploads` takes 1–100 Grader outputs (`GradeOutput` from `@skill-scope/grader`) as `{ "outputs": [...] }`, the only body key, under the JSON-only rule of 1.2 with a limit of 5 MB. The token is checked before the body is read.
- The server checks the shape of every output and rejects the whole body with `400` when one fails. The check allows only the keys of the `GradeOutput` type at every level and checks each field's type and labels; it does not repeat the Grader's rules between fields. `reason`, `quote`, `cause` and both `suggestion` fields are at most 1,000 `.length` (UTF-16 code units), as the Grader counts them, so no output the Grader accepts is refused. `sessionId` is 1–200 characters. A number must be finite. Each evidence path is a non-empty array of integers. `estimatedCostUsd` of a graded output is optional and a finite number ≥ 0 (a skipped output has no such key); `usage`, `results`, `instructions` and `evidence` may be empty. Any string holding NUL or a lone surrogate is refused, because Postgres `jsonb` cannot store it. The message names the field path and the rule, never a value or an unknown key.
- A Grader output's free text (`quote`, `reason`, `cause`, `suggestion`) can hold text copied from the Session (`docs/tech/store.md` 1.5). The daemon uploads it only as the upload allowlist allows (`docs/dev/security.md` A06).
- A Session id is stored at most once per user. An output whose Session id the user already has is skipped, so the daemon can resend after a failure. When one body repeats a Session id, the first output is stored and the later ones are listed as already stored. The answer lists both, in body order.
- Each stored output keeps the Runtime that sent it and the upload time, shared by the outputs of one upload. The Runtime's `lastUploadAt` is set when at least one output is stored, in the same statement that stores them. A Runtime revoked during an upload that would store an output answers the token's `401` and stores nothing.
- `GET /api/uploads` answers the Upload history: the user's stored outputs by upload time, then Session id, both descending, each with the name of the Runtime that sent it, or `null` once that Runtime is revoked.

### 1.6 Evaluation Results

`GET /api/report` runs `buildReport` over all of the user's stored outputs in upload order (upload time, then Session id, the reverse of the Upload history) and answers the `Report` as it is (`docs/tech/report.md`). The list page and the three detail pages read the same `Report`, leave `cannot_judge` out of the counts and hide Grader failures, as the default Markdown does (`docs/tech/report.md` 1.6), so their counts and problems match `skill-scope report` for the same outputs.

### 1.7 Pages

| Path | Shows |
| ---- | ----- |
| `/` | Public landing page: the header with links to What gets evaluated, How it works and the Q&A; the hero; the `ReportList` over the mock Report as a non-interactive picture, with a row of the default limits (7 days, 20 Sessions, 30 minutes from `GRADING_DEFAULTS`, and the CLI's $5 cost cap); what gets evaluated (Skill, Subagent, Rule File instruction, with their labels); one example Evaluation Result from the mock data; what runs where in both run modes; how it works (the install command, `skill-scope grade` and `skill-scope report`, each with a copy button); the privacy promise; the What it is, and what it is not Q&A; a final call to action; a GitHub link in the footer. The header and the final call to action show Log in and Register without the login cookie, and Open Evaluation Results with it |
| `/register`, `/login` | The forms; on success, go to `next` (1.2), or `/results` |
| `/results` | Skills, Subagents and Rule Files from the `Report` in one table grouped by kind, each with its Sessions, counts per label and number of problems; when there are none yet, a note that results appear after the first grading run |
| `/skills/[name]`, `/subagents/[name]` | One Skill or Subagent: a breadcrumb back to `/results`, a properties panel (kind, Sessions, counts per label, problems) and each problem with its quote and occurrences (Session id, labels, reason, cause, suggestion); a name not in the `Report` says so. Occurrences whose text was not uploaded (an empty `reason`: uploaded without consent) are left out, and so are problems left with none; when any is left out, a note that the text was not uploaded, with a copyable prompt for the coding agent pointing to the local report, takes their place once, above any remaining problems, and "No problems." is not shown. The properties panel still counts every problem |
| `/rule-files?path=<path>` | One Rule File, as above, including a path not in the `Report`. The path is a query parameter because it holds `/` |
| `/runtimes` | The Runtimes, newest first, with online status, created time and last upload. Create one by name: its token is shown once, apart from the commands to install the CLI (`INSTALL_COMMAND`) and to connect with it (`skill-scope connect --server <origin> --with-token`), each of the three with its own copy button, and is gone when the dialog closes. Reconnect on an offline one: a dialog with `skill-scope daemon` and its copy button, what to do when the machine no longer has the Runtime's token, and "<name> is online." once a poll sees it online; it sends nothing and shows no token. Revoke one after a confirmation. Start grading on an online one: the model (`Default: haiku, then sonnet` preselected, which sends no `model`, or `sonnet`, `opus`, `haiku` or another name, which never fall back) and the three limits, prefilled with the CLI defaults; `runtime_offline` and `run_in_progress` show a message. The 20 latest grading requests with their options (a request without a model shows `default`), status, counts and estimated cost (a `done` request that has one) or error; a `running` request with progress shows a bar and `N of M Sessions`; a `failed` request's error is followed by the fixed muted line "If this keeps failing, update the CLI on that machine to the latest release.", where "the latest release" links to `LATEST_RELEASE_URL`. Both lists are fetched again every 3 seconds while the page is open, so a new Runtime, a Runtime coming online or going offline and a request's status show without a reload; a failed fetch keeps the last lists with the error and is tried again at the next tick; a tick while the last poll is still in flight is skipped; an open dialog survives a poll while its Runtime is listed. A `401` goes to `/login?next=/runtimes` |
| `/authorize` | Needs login. With `?code=`, the request's Runtime name and code with Authorize and Deny, or its state (authorized, denied, expired, already used, unknown code, malformed code); without a code, a field to type it (1.3) |
| `/history` | Upload history: every stored output, newest first, with its Session id, status (`graded` or `skipped`), Runtime name ("Revoked Runtime" when `null`), upload time and estimated cost (`$0.00` for a skipped Session), under a note that raw Sessions and code are never uploaded and the total estimated cost of the uploads with a note that it is the API price of the tokens, not money charged with a subscription. A row opens a panel from the right with every field of the stored output as plain text: the Grader model, prompt version, usage and estimated cost, then per Skill, Subagent and Rule File instruction its name, labels (`cannot judge` included), quote, reason, likely cause, suggested change, evidence, why it could not be judged and any Grader failure, and each Rule File's content hash; for a skipped Session, why it was skipped. When any result or instruction in the output has no uploaded text (an empty `reason`), the panel starts with the same note and prompt as the detail pages, and an empty reason or quote is not shown. With no uploads, a note that uploads appear after the first grading run started from the web page; a `401` goes to `/login?next=/history` (PRD US2) |

The Evaluation Result pages read `GET /api/report` in the browser and go to `/login` on `401`.

Every page except `/`, `/login`, `/register` and `/authorize` sits in the app shell: a sidebar with the product name, Evaluation Results, Runtimes and History, a System / Light / Dark theme switch kept in the browser (`localStorage`; the shadcn sidebar also sets a `sidebar_state` UI cookie), the user's email from `GET /api/auth/me` and Log out. Every page, the landing, login, register and authorization pages included, follows the system colour scheme until a choice is saved. Labels show as readable text (`not applicable`, not `not_applicable`). How the pages look is set by the [`web-design` skill](../../.claude/skills/web-design/SKILL.md), not restated here.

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
  token_hash     text NOT NULL UNIQUE,       -- SHA-256 hex of the token
  created_at     timestamptz NOT NULL,
  last_upload_at timestamptz
);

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

The partial unique index backs `run_in_progress` (1.4), so two starts at once cannot both succeed. `authorization_requests` (1.3) is keyed by the device code's hash, so a poll finds its request without the device code being stored; the unique `user_code` makes a taken code fail the insert, which is then drawn again. Each create deletes the requests that expired more than a day ago: until then a late poll still answers `expired`, and afterwards the poll answers `404` and the user code is free again. There is no timer or job; the index on `expires_at` keeps that delete, which runs on every create without a login, from scanning the table. The check constraint allows only the four stored statuses. The Postgres client is `pg` (node-postgres) and the migration tool `node-pg-migrate`, with plain SQL migrations in `apps/web/migrations/`; the integration tests apply them with its programmatic runner, and the `migrate` script applies them with the `node-pg-migrate` CLI for local development and the E2E (1.11).

### 1.10 Mock API

A mock of the API of 3.1 in memory, for local development without a database, so the pages can be built against it. `backend()` in `src/backend.ts` picks it for every route handler when `USE_MOCK` is exactly `1`, read on every call; any other value, or none, is the real server. `pnpm --filter @skill-scope/web dev` sets `USE_MOCK=1` (1.11). The mock is for local development only: its test accounts are public default credentials (`docs/dev/security.md`, A02). In a production build (`NODE_ENV=production`, as `next build` makes) every mock route answers `404 not_found`, also with `USE_MOCK=1`, so no one can log in with them; without `USE_MOCK` production serves the real server.

- Mock routes: with `USE_MOCK=1`, every route of 3.1. `backend()` maps them to `register`, `login`, `logout` and `me` in `src/mock/auth.ts`; `listRuntimes`, `createRuntime`, `revokeRuntime`, `startGrading` and `listGradingRequests` in `src/mock/runtimes.ts`; `listUploads` in `src/mock/uploads.ts`; `report` in `src/mock/report.ts` (`buildReport` over the mock Grader outputs of the logged-in user); `createAuthorization`, `pollToken`, `readAuthorization`, `authorize` and `deny` in `src/mock/authorizations.ts`, which answer `404` in production before any login check. `POST /api/uploads` answers `404 not_found` whatever it is sent: the daemon never points at a mock.
- Shared data: `src/mock/seed-data.ts` holds the Runtimes (`MOCK_RUNTIMES`), the grading requests naming their Runtime by name (`MOCK_GRADING_REQUESTS`), `NO_SEED_EMAIL` and `mockUploadsOf` (the Upload history of a user). It imports no `next`, so the seed of the real server (1.11) reads the same data.
- Mock Grader outputs: `src/mock/grade-outputs.ts`, made up for the report and Upload history mocks and holding no real Session content. `full@example.com` and users registered on the page get them, `empty@example.com` none, and `no-consent@example.com` gets `MOCK_GRADE_OUTPUTS_WITHOUT_TEXT`: the same outputs with their text as the daemon leaves it without consent (an empty `reason` on every result and instruction, an empty instruction `quote`, no other quote, cause or suggestion, `~` for the home folder `/home/user`; the estimated costs kept). `mockOutputsOf` picks them by email. S1 and S2 carry made-up estimated costs ($0.31, $0.47). They include a Skill that was never relevant, a Rule File instruction that does not apply, `cannot_judge` results, a Grader failure, a skipped Session and a field holding HTML.
- Mock Upload history: fixed upload times and Runtime names per mock Grader output: S1 at `2026-12-03T11:15:00.000Z` from a revoked Runtime (`runtimeName: null`), S2 and S3 in one upload from `work-laptop` at `2026-12-10T14:20:00.000Z`, the seeded Runtime's `lastUploadAt`; `no-consent@example.com` has the same upload times and Runtime names. The history is sorted as in 1.5, and the report reads the outputs in upload order (S1, S2, S3), as on the server. They do not follow the Runtime mock: revoking `work-laptop` on `/runtimes` leaves its name in the history. `empty@example.com` has none.
- Test accounts: `src/mock/test-accounts.json`, an array of `{ id, email, password, createdAt }` with fixed ids and times. It is committed and only read (imported as a JSON module). The passwords are plain text: public test values committed on purpose. `full@example.com`, `empty@example.com` and `no-consent@example.com` are there.
- Users registered on the page and the logins are kept in memory, in one object on `globalThis` shared by all route handlers. A restart forgets them and logs everyone out. Nothing is written to a file.
- Authorization requests are kept in memory the same way, in their own object on `globalThis`, keyed by device code. Expired requests are not pruned; a restart forgets them. User codes are drawn with `drawUserCode` (`src/user-code-draw.ts`), as on the server, and `verificationUri` is built with the server's `requestOrigin` (1.3). Collecting a token creates no Runtime and keeps no copy of the token, so the token it answers is not a Runtime token.
- Mock Runtimes: kept in memory on `globalThis` like the logins. Every account except `empty@example.com` gets, once, an online `work-laptop` and an offline `home-desktop`, and four grading requests: `waiting` and `running` on `home-desktop`, `done` with counts and an estimated cost of $1.84 and `failed` with an error on `work-laptop`; `empty@example.com` gets none. The seed breaks two rules of 1.4 on purpose, so the online Runtime stays free to start a run: the offline Runtime holds two open requests, and they never fail. A Runtime created on the page is offline, since no daemon connects; its token is answered once and not kept. The seeded `running` request has progress 2 of 5. A started request stays `waiting` with no progress: nothing moves a request on. Revoking applies 1.3, and a request it fails drops its progress. A restart forgets everything.
- Aligned with the server: register, login, create Runtime and start grading read the body with the server's `readJsonObject` (`src/server/http.ts`: JSON-only and the 1 MB limit of 1.2); register applies the email and password rules of 1.2 in the server's order with the server's helpers; login trims and lower-cases the email and answers the one `401` for any email or password that cannot match. Start grading checks in the server's order (login, an id that is not a uuid answering `404` before the body is read, the body and options, the Runtime, `runtime_offline`, `run_in_progress`) with the server's messages, and another user's or an unknown Runtime answers `404` with `No such Runtime` on start and revoke. A Runtime id is matched without case, as Postgres compares uuids.
- The landing page renders the mock Grader outputs through `buildReport` as a picture, also in a production build; only the mock routes answer `404` there.
- The `__Host-skill_scope_login` cookie (`LOGIN_COOKIE`, as in 1.2) holds a random login id (`crypto.randomUUID()`) instead of the JWT of 1.2, so it carries no user id and stops working on logout or restart. Its attributes are those of 1.2 plus `Max-Age=2592000` (30 days, the JWT expiry); logout clears it with the same attributes and `Max-Age=0`. WebKit may refuse a `Secure` cookie on `http://localhost`, so browser tests use Chromium.
- The login check in `proxy.ts` (`loginCheck` in `src/login-check.ts`) redirects every page other than `/`, `/login` and `/register` to `/login?next=<path and query>` when the cookie is missing or empty. It checks only that the cookie is there, so it serves the mock and the server alike. A stale cookie still reaches `/results`, whose `GET /api/report` answers `401`, and the page then goes to `/login`. The landing page reads the cookie on the server by the same rule, so a stale cookie also shows Open Evaluation Results on `/`.
- Left different from the server: in-memory logins instead of the JWT, no bcrypt, no Postgres, no `500 internal` wrapper (nothing it does can fail but a bug), the seeded open requests and online Runtime, mock outputs for users registered on the page, and no WebSocket (no Runtime comes online or offline); for the browser authorization, the two CLI routes read the body with `readObject` instead of the JSON-only rule of 1.2.

### 1.11 Seed, Local Run and Deployment

The real server's test accounts exist only where the seed wrote them (`docs/dev/security.md` A02).

- `seed(databaseUrl)` in `src/server/seed.ts` writes the mock's data, read from `src/mock/test-accounts.json` and `src/mock/seed-data.ts`: the three test accounts with their ids, emails and creation times and cost-12 bcrypt hashes of their passwords; for each account but `empty@example.com`, the two Runtimes (offline: each `token_hash` is the SHA-256 of 32 random bytes thrown away, so no token opens them), the `done` and `failed` grading requests on their Runtimes (not the open ones: the server fails them at start-up), and `mockUploadsOf` as stored outputs with their upload times and Runtimes (S1 with none). It answers the emails it added.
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
  D->>S: { type: "progress", requestId, done, total } (per Session)
  Note over D: grading lock, runGrading, read not-yet-uploaded outputs
  D->>S: POST /api/uploads (Bearer token)
  S-->>D: { stored, alreadyStored }
  D->>S: { type: "done", requestId, counts }
  B->>S: GET /api/runtimes and /api/grading-requests (every 3 s)
  S-->>B: { runtimes }, { requests: [running with progress, or done with counts] }
```

1. The browser starts a grading request; the server checks the options and the Runtime, stores the request as `waiting` and sends it over the Runtime's WebSocket.
2. The daemon answers `started` once it holds the grading lock; the request becomes `running`.
3. The daemon grades with `runGrading`, sending `progress` before each Session and once at the end; the server keeps the last one in memory. It then uploads the outputs it has not uploaded yet, in batches of at most 100.
4. The daemon answers `done` with the counts, or `failed` with an error; the request takes that status.
5. While `/runtimes` is open, the page fetches the Runtimes and the grading requests every 3 s; a `running` request answers its last progress.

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
  model?: string; // absent: the default, haiku or else sonnet (1.4)
  days?: number; // default 7
  skipChangedWithinMinutes?: number; // default 30
  limit?: number; // default 20
}

// The checked options: the three limits always, model only when given
interface CheckedGradingOptions {
  model?: string;
  days: number;
  skipChangedWithinMinutes: number;
  limit: number;
}

interface GradingRequest {
  id: string;
  runtimeId: string | null; // null once the Runtime is revoked
  status: 'waiting' | 'running' | 'done' | 'failed';
  options: CheckedGradingOptions;
  createdAt: string;
  finishedAt: string | null;
  counts?: { graded: number; skipped: number; failed: number; uploaded: number; estimatedCostUsd?: number }; // when done; estimatedCostUsd in US dollars, when known (1.4)
  error?: string; // when failed
  progress?: GradingProgress; // when running and reported (1.4)
}

interface GradingProgress {
  done: number;
  total: number;
}

interface Upload {
  sessionId: string;
  runtimeName: string | null; // null once the Runtime is revoked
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
type ServerMessage = { type: 'grade'; requestId: string; options: CheckedGradingOptions }; // 3 or 4 option keys

// Daemon to server
type DaemonMessage =
  | { type: 'started'; requestId: string }
  | { type: 'done'; requestId: string; counts: { graded: number; skipped: number; failed: number; estimatedCostUsd?: number } }
  | { type: 'failed'; requestId: string; error: string }
  | { type: 'progress'; requestId: string; done: number; total: number };
```

- `grade` is the only message the server sends. It never names a path, a command or a file (`docs/dev/security.md`, A06).
- The server adds `uploaded` to the counts from that Runtime's uploads between the request's creation and `done`, and stores `estimatedCostUsd` as sent, or no such key when it is absent.
- The shape: `requestId` a uuid; `counts` exactly `graded`, `skipped` and `failed`, each a safe integer ≥ 0, or those three plus `estimatedCostUsd`, a finite number ≥ 0 (`isCostUsd`, the cost rule of the upload check); an absent `estimatedCostUsd` is accepted for older daemons (1.4); `error` 1–200 characters with no NUL; `progress` exactly `type`, `requestId`, `done` and `total`, `done` a safe integer ≥ 0, `total` a safe integer ≥ 1 and `done ≤ total`; no other keys. A binary message, or one that is not valid JSON, has an unknown `type` or a bad shape, closes the connection with code `4400` (1.8).
- A message for a request not sent on this connection, or not in the right status, is ignored and logged as a warning without its content. A `progress` for a request sent on this connection and not ended is kept in memory on the connection (1.4), with no database statement and no status check; otherwise it is ignored the same way.
- A second connection with the same token closes the first with `4409`. Any close fails the requests sent on that connection that are still `waiting` or `running` (1.4), whatever their `runtime_id`: a start that races a revoke leaves it `NULL`. Revoke closes it with `4401` (1.3). Right after the socket is registered the server checks that the Runtime row still exists, and closes it with `4401` if not, so a revoke committed during the upgrade's token lookup, which found no socket to close, is not missed (`docs/dev/security.md` A07).

## 4. Class Architecture

### 4.1 Modules

| Module | Responsibility |
| ------ | -------------- |
| `server.ts` | Custom Node server: Next.js request handler plus the WebSocket upgrade at `/api/runtime/socket` (the `/api` route handlers cannot accept WebSockets); marks open grading requests `failed` with `Server restarted` before it listens. Run with `node server.ts` (Node strips the types); it serves the `next build` output, and runs Next.js in dev mode only with `NODE_ENV=development`, which is how `dev:server` runs it locally and in the E2E (1.11). It assumes one server process: the start-up cleanup fails every open request in the database, and the open sockets live in that process's memory with their progress, so `online`, starts and progress only see the daemons connected to it. TLS is terminated by the reverse proxy in front of it (Caddy), so the Bearer token never travels in clear (`docs/dev/security.md` A04); the server itself listens on plain HTTP. Plain Node needs the `next/server.js` specifier (`next` has no `exports` map), so every module it loads imports that form, and it imports the `src/server/` modules only after `prepare()`, which sets up the environment `next/server.js` needs |
| `src/api.ts` | The request and answer types of 3.1 and 3.2 |
| `src/server/db.ts` | The Postgres connection and parameterized queries |
| `src/server/auth.ts` | Password hashing, login JWT, cookie, `requireUser` |
| `src/server/http.ts` | The JSON-only body reader with its 1 MB and 5 MB limits, the error answers of 1.8 shared by the server modules, `requestOrigin` (the origin the client used, for `verificationUri`, 1.3), and `isCostUsd`, the cost rule shared by the upload shape check (1.5) and the WebSocket (3.2) |
| `src/server/runtimes.ts` | Runtime tokens and hashing (`newToken`, `tokenHash`, also used by the browser authorization), the token lookup shared by `requireRuntime` and the WebSocket upgrade, revoke, and the open sockets by Runtime id in one map on `globalThis`, each with its sent requests and their last progress (`server.ts` and the route handlers load separate module copies); names checked with `checkRuntimeName` |
| `src/server/authorizations.ts` | The browser authorization over `authorization_requests` (1.3, 1.9): create with the cleanup and the user code drawn again on a taken one (`drawUserCode` of `src/user-code-draw.ts`), poll collecting the token and creating the Runtime in one statement, read, Authorize and Deny |
| `src/server/grading-requests.ts` | Option checks (`checkGradingOptions` of `src/grading-options.ts`), start (sends `grade`) and list (adding the progress of a `running` request from the open sockets), status changes, start-up cleanup |
| `src/server/uploads.ts` | Shape check of `GradeOutput`, at-most-once store, Upload history, `GET /api/report` |
| `src/server/socket.ts` | The upgrade at `/api/runtime/socket`, the revoke check after registration, takeover, ping, handling daemon messages (`progress` kept on the connection), failing requests on close |
| `src/server/test-db.ts` | The test Postgres setup shared by the integration tests: migrations, a throwaway database created with a random name, migrated and dropped with `FORCE` (`createThrowawayDatabase`), the skip note and the CI check |
| `src/server/seed.ts`, `scripts/seed.ts` | The seed of the test accounts and the script that runs it (1.11) |
| `src/backend.ts` | `backend()`: the mock with `USE_MOCK=1`, otherwise the server, for every route handler (1.10) |
| `app/api/**/route.ts` | One thin route handler per row of 3.1, each calling `backend()` (1.10) |
| `app/**/page.tsx` | The pages of 1.7. The signed-in pages live in the `app/(signed-in)/` route group, whose `layout.tsx` adds `AppShell`, with the list at `app/(signed-in)/results/`; `app/layout.tsx` imports the `@fontsource-variable` fonts and adds the `ThemeProvider`. `app/page.tsx` is the landing page and reads the login cookie on the server; `app/authorize/page.tsx` renders `AuthorizeCard`; `app/(signed-in)/runtimes/page.tsx` renders `RuntimesPage`; `app/(signed-in)/history/page.tsx` renders `HistoryPage`; `/login` and `/register` read `next` on the server and pass it through `safeNext` |
| `app/globals.css` | The light and dark theme tokens of the `web-design` skill, the `fade-in` animation and the reduced-motion rule |
| `proxy.ts` | Runs `loginCheck` on every page request: the redirect to `/login?next=…` (1.2) |
| `src/login-check.ts` | `loginCheck` and `LOGIN_COOKIE` (`__Host-skill_scope_login`, 1.2) |
| `Dockerfile` | The production image, built from the repo root: the web build, the production dependencies of `apps/web` and its workspace packages, migrations then `server.ts` at start, app files owned by root (1.11) |
| `deploy/compose.yaml`, `deploy/deploy.sh` | One environment on the VPS (the app and its Postgres, with resource limits, `no-new-privileges` and log rotation) and the script that loads and deploys it, records each loaded image and, for the preview, which PR it holds (`docs/dev/deploy.md`) |
| `src/safe-next.ts` | `safeNext` (the `next` value when it is a same-site relative path, otherwise `/results`) and `RESULTS_PATH`; no Node or Next.js imports, so client code may use it |
| `src/user-code.ts` | `normaliseUserCode` and `USER_CODE_ALPHABET` (1.3); client-safe, while drawing codes is in `src/user-code-draw.ts`, because it needs `node:crypto` |
| `src/user-code-draw.ts` | `drawUserCode`, `EXPIRES_IN` (600 s) and `INTERVAL` (5 s) of the browser authorization (1.3), used by the server and the mock; server-only (`node:crypto`), so client code never imports it |
| `src/runtime-name.ts` | `checkRuntimeName` and `RUNTIME_NAME_RULE` (1.3); client-safe |
| `src/grading-options.ts` | `checkGradingOptions` (the model is optional), `MODEL_ALIASES` and `GRADING_DEFAULTS` (1.4); client-safe |
| `src/clipboard.ts` | `copyToClipboard` (writes text to the clipboard, `false` when the browser has none or refuses); client-safe |
| `src/install-command.ts` | `INSTALL_COMMAND`, the install command of the latest tagged release (`docs/tech/cli.md` 1.2), and `LATEST_RELEASE_URL`, the page of the latest Release named by the update hints of the CLI and `/runtimes`; client-safe |
| `src/mock/auth.ts`, `src/mock/test-accounts.json`, `src/mock/report.ts`, `src/mock/grade-outputs.ts`, `src/mock/authorizations.ts`, `src/mock/runtimes.ts`, `src/mock/uploads.ts`, `src/mock/seed-data.ts` | The mock auth API, its test accounts, the mock `GET /api/report` and its Grader outputs, the mock browser authorization API, the mock Runtime and grading request API, the mock Upload history, and the data shared with the seed (1.10) |
| `src/report-view.ts` | `findObject` (a Skill or Subagent by name, a Rule File by path), `labelCounts` (the counts per field as the default Markdown lists them, without `cannot_judge` or empty fields), `labelText` (a label as readable lower-case text) and `labelTone` (`bad`, `good` or `neutral`) |
| `components/` | The login and register form shared by both pages; `useReport` (reads `GET /api/report`, `401` goes to `/login`), `ReportList` (the list page), `ObjectDetail` (a detail page), `LabelBadge` (a label in its tone's badge), `AppShell` (the sidebar with Evaluation Results, Runtimes and History, the email and Log out), `ThemeProvider` and `ThemeSwitch` (`next-themes`), `LandingPage` (the landing page), `AuthorizeCard` (the authorization page), `RuntimesPage` (the Runtimes page, its polling and the Reconnect dialog), `CreateRuntimeDialog` (create, the token shown once), `CopyBlock` (a shell command or token with its copy button and note), `GradingDialog` (start grading), `HistoryPage` (the Upload history and its details panel), `UploadDetails` (one stored Grader output per Skill, Subagent and Rule File), `NotUploadedNote` (the note and copyable prompt for text not uploaded), `EmptyState` (an empty note in a bordered `Empty`), `PageSkeleton` (the placeholder while a signed-in page's first load runs) and `LocalTime` (a time in local time inside `<time>`) |
| `components/ui/` | shadcn components, written by the shadcn CLI: `pnpm dlx shadcn@4.23.1 add <name> -y` in `apps/web` (with `--overwrite` when it asks to replace an existing file), then pinned and formatted. `badge.tsx`, `card.tsx`, `progress.tsx` and `sidebar.tsx` are edited after the CLI (the `web-design` skill says how). Vitest resolves the `@/` imports of these files through the alias in `vitest.config.ts` |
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
├── migrations/
├── scripts/
│   └── seed.ts
├── app/
│   ├── page.tsx  login/  register/  authorize/
│   ├── (signed-in)/
│   │   └── layout.tsx  results/  skills/[name]/  subagents/[name]/  rule-files/  runtimes/  history/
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
│   ├── credentials-form.tsx  use-report.ts  report-list.tsx  object-detail.tsx
│   ├── app-shell.tsx  label-badge.tsx  theme-provider.tsx  theme-switch.tsx
│   ├── landing-page.tsx  authorize-card.tsx
│   ├── runtimes-page.tsx  grading-dialog.tsx  create-runtime-dialog.tsx
│   ├── history-page.tsx  upload-details.tsx  local-time.tsx  not-uploaded-note.tsx
│   ├── empty-state.tsx  page-skeleton.tsx  copy-block.tsx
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
| Unit | `backend()` without a database: with `USE_MOCK=1` a test account logs in with a mock login cookie and `POST /api/uploads` answers `404` and stores nothing; with `USE_MOCK` unset, empty, `0`, `true`, `yes`, ` 1` or `1 ` login answers the server's `500 internal` with no cookie and no password logged; `USE_MOCK` read on every call; without it `POST /api/uploads` answering the token `401` with the body unread; in production every mock route `404` with `USE_MOCK=1` and the server without it; the browser authorization page routes answering `401` for no cookie and a mock login cookie without `USE_MOCK` (also in production), accepting a mock login with it, and `404` in production with `USE_MOCK=1` before any login check; the two CLI routes of the browser authorization being the server without `USE_MOCK` (`500` with no database, also in production, the mock storing nothing) and the mock with it; every switched route handler, the two CLI routes included, answering the mock with `USE_MOCK=1` and the server without it. The mock auth API: register (201 with the cookie, email trimmed and lower-cased, bodies that are not a JSON object, a `Content-Type` of `text/plain`, `application/x-www-form-urlencoded` or none answering `400` naming `body` with `application/json; charset=utf-8` accepted, a body over 1 MB answering `413`, missing or non-string fields, an email without `@`, an email holding a NUL or of 255 characters after trim (254 accepted), the `@` rule before the email rules before the password, passwords of 7 and 73 bytes counted in bytes, `409` for a test account's or an earlier email in any case or spacing, two registers of one email at once, test accounts never changed), login (each test account, mixed case and spaces, one `401` body for a wrong password and an unknown email, the `Content-Type` and 1 MB rules of register), `me` and logout (missing, empty, unknown and logged-out cookies, a login id under the unprefixed `skill_scope_login`), all four routes answering `404 not_found` with no cookie in a production build, the test accounts file; the login check (redirects without the cookie or with an empty one, `/`, `/login` and `/register` pass, also with a `next` query, a non-empty cookie passes, a cookie of another name does not, the unprefixed `skill_scope_login` does not, the redirect's `next` keeps the path, the query and the percent-encoding); `safeNext` (same-site paths answered as they are or in their resolved form; refused, answering `/results`: non-strings, empty and relative values, protocol-relative values, backslashes, absolute URLs and other schemes, control characters and spaces, and dot-segment values that resolve to `//host`); `normaliseUserCode` (every letter of the alphabet, case, spaces and hyphens normalised; malformed: vowels, digits, 7 or 9 letters, other separators, markup, and non-ASCII input that upper-cases into the alphabet); the browser authorization mock (create with every field, the name trimmed, bad names (also with a control or format character) and bodies, distinct codes and a taken user code drawn again, also an expired one's, `verificationUri` on the `Host` and `X-Forwarded-Proto` origin; poll pending, authorized with the token and the authorizing email once and `Cache-Control: no-store`, then `used`, denied, expired at 600 s, a final status winning over expiry, two polls at once giving one token, unknown device codes and a user code sent as one, bad bodies, no user id in any answer and an email only in the authorized one; read, authorize and deny without a valid login, with a malformed or unknown code, by the binding user and by another user answering `404`, on expired, denied and used requests, a name holding HTML answered unchanged, no device code or token in a page answer; every route answering `404` in a production build); the report mock (each test account and a registered user, missing, empty, unknown and logged-out cookies answering `401`, `404 not_found` in a production build, the mock Grader outputs holding each filtered-out item, the skipped Session only in the conditions, the Mock Report's `gradedSessionCostsUsd`, `no-consent@example.com` getting the Report of the outputs without text); the mock outputs without text (an empty `reason` everywhere, an empty instruction `quote`, no other quote, cause or suggestion key, `~/` paths, everything else and the skipped Session unchanged, `MOCK_GRADE_OUTPUTS` not changed, the Report they give) and `mockOutputsOf` for each test account and a registered user; `findObject` (per kind, unknown names and paths), `labelCounts`, `labelText` and `labelTone` (readable lower-case text for every label, tones, `cannot_judge` and Grader failures left out, the counts matching the default Markdown, every problem holding a bad label); `checkRuntimeName` (accepted names; refused: non-strings, empty, 101 characters, control and format characters); `checkGradingOptions` (defaults, boundaries, models, an absent or `undefined` model accepted with no `model` key and unknown keys dropped; refused: `null` and `''` models, non-objects, bad models including a leading `-` and shell characters, out-of-range, non-integer and string numbers, no value in the message); the Runtime mock (the seed per account and only once, `401` and production `404`, create offline with a token answered once and bad names, create and start under the `Content-Type` and 1 MB rules, revoke failing open requests and clearing `runtimeId`, another user's, unknown and non-uuid ids `404` with `No such Runtime`, revoke and start with the user's own id in upper case, start `202` waiting, also without a model (no `model` key stored or listed), an id that is not a uuid answering `404` before the body, the body checked before the Runtime, `runtime_offline` and `run_in_progress` with the server's messages, bad options before state, the 20 newest requests and only the user's, the seeded `done` request with its estimated cost); the Upload history mock (S1 and S2 with their estimated costs, S3 without; each test account and a registered user, the order by upload time then Session id, the revoked Runtime's `null`, every mock output once and unchanged, no user id or email, `401` and production `404`, `no-consent@example.com` with the same times and Runtime names and the outputs without text); the test accounts file holding the three accounts; `INSTALL_COMMAND` is the Release URL of one version, the same in the tag and the file name, not newer than the version in `packages/cli/package.json` (compared numerically per part, so it may lag a bump until the tag exists; the rule run on fixed cases: 0.1.0 against 0.2.0 and 0.9.0 against 0.10.0 accepted, a newer version, mismatched tag and file versions, another host, `http` and another repo refused); `LATEST_RELEASE_URL` is the repo's `releases/latest`, and the CLI's `UPDATE_HINT` in `packages/cli/src/args.ts` contains it; the mock's seeded `running` request has progress 2 of 5, a started request has none, and revoking `home-desktop` fails its `running` request with `Runtime revoked` and no `progress` | `apps/web/src/backend.test.ts`, `apps/web/src/install-command.test.ts`, `apps/web/src/mock/auth.test.ts`, `apps/web/src/login-check.test.ts`, `apps/web/src/safe-next.test.ts`, `apps/web/src/user-code.test.ts`, `apps/web/src/mock/authorizations.test.ts`, `apps/web/src/mock/report.test.ts`, `apps/web/src/report-view.test.ts`, `apps/web/src/runtime-name.test.ts`, `apps/web/src/grading-options.test.ts`, `apps/web/src/mock/runtimes.test.ts`, `apps/web/src/mock/uploads.test.ts` |
| Unit | Without a database: the auth bodies of register and login (a `Content-Type` of `text/plain`, `application/x-www-form-urlencoded` or none answering `400` naming `body` with no bcrypt, `application/json; charset=utf-8` accepted, not JSON, `null`, an array, a string or number, missing or non-string `email` and `password`, `413` from `content-length` or from the body's UTF-8 bytes over 1 MB, a streamed body refused once past 1 MB with the rest unread and the stream cancelled, exactly 1 MB passing); register's email rules (no `@`, only spaces, a NUL, 255 characters after trim, 254 passing) and passwords of 7 and 73 bytes counted in bytes (8 and 72 passing); login answering the one `401` with no query or bcrypt for a 7- or 73-byte password, an email with a NUL or of 255 characters; `requireUser`, `me` and `logout` answering `401` for no cookie, an empty one or one of another name (no warning), and for a value that is not a JWT, another secret, an expired JWT, `alg` `none` or HS512, a `sub` that is not a uuid or missing (a warning without the value); `AUTH_SECRET` unset, empty or of 31 bytes answering `500 internal` from all five and never shown, 32 bytes accepted; `DATABASE_URL` unset answering `500 internal` with no credentials logged; `query` rejecting when `DATABASE_URL` is unset or empty, `closeDb` with no pool, `isUniqueViolation`, `isForeignKeyViolation`; `requireRuntime` answering the one token `401` with no query for no header, an empty one or one of spaces (no warning) and for a malformed one (another scheme or case, two spaces, no `ssr_`, a wrong length, characters outside base64url; a warning without the token), and `500 internal` with a `runtimes:` log holding no token or hash when there is no database; the Runtime and Upload history routes and the report answering `401` with no login cookie, also with a Runtime token; `POST /api/uploads` answering the token `401` before reading the body (not JSON, not `application/json`, a stream never pulled, a login cookie only), and `500 internal` with a `runtimes:` or `uploads:` log holding no token, hash or body; the `GradeOutput` shape check: the full and minimal outputs, the Grader's failure shapes, every label, `usage`, `results`, `instructions` and `evidence` empty, any finite number, 1 and 100 outputs, text of 1,000 UTF-16 units (plain and surrogate pairs) and non-text strings over 1,000 accepted; refused, each at its path without the value or key: other body keys (`__proto__` included), 0 or 101 outputs, non-objects, a wrong `status` or `target.kind`, unknown keys and keys of another shape at every level, a wrong label at every label field, `null` for an optional field, a string or non-finite number where a number belongs, non-arrays, bad evidence items, text of 1,001 units, a `sessionId` of 0 or 201 characters, NUL and lone surrogates, absent required fields, and checking stopping at the first failure; `estimatedCostUsd` of `0`, `0.31` and `1e6` accepted, refused when negative, a string, `null`, `true`, `NaN`, infinite, an array, an object or `1e400`, and on a skipped output as an unknown key. `checkGradingOptions` of `src/grading-options.ts` (defaults, each field at its edges, an absent `model` accepted and left out, a `model` that is `null`, empty, starts with `-`, `.`, `_` or `:`, is over 100 characters or holds a space, `/`, `;`, `$`, a newline, a NUL or a non-ASCII letter, `null`, a string, a non-integer, an unsafe integer, `NaN` or `Infinity` where a number belongs, unknown keys left out, the message naming the first failing field and never the value); start and list answering `401` with no login cookie, also with a Runtime token; the status changes rejecting with the database error; `parseDaemonMessage` (each type accepted, upper-case uuids, counts of 0 and `Number.MAX_SAFE_INTEGER`, `done` with `estimatedCostUsd` `0`, `0.31`, `1e6` and `5e-7` answered with the cost and without it answered with no such key, error text of 1 and 200 characters with HTML and non-ASCII; refused: not JSON or not an object, a missing, unknown or non-string `type`, a bad `requestId`, an extra key at either level including `__proto__`, bad counts including `uploaded` and `1e400`, an `estimatedCostUsd` that is negative, a string, `null`, `true`, an array, `{}` or `1e400`, the cost with `uploaded`, `__proto__` or another extra key, with a missing or bad count, or at the message level, a missing, empty, 201-character or NUL-holding error); the upgrade on a real HTTP server: no, an empty or a malformed `Authorization` answering a bare `401` (a warning without the token for a malformed one), a well-formed token with no database a bare `500` with a `socket: internal error` log holding no token or hash, other paths going to the other upgrade listener; `runtimeSockets` shared with a fresh module copy and `openSocket` only while the socket is `OPEN`; `requestOrigin` (`https` only when `X-Forwarded-Proto` is or starts with `https`, never another scheme, the `Host` in lower case, the request URL's origin with no `Host` or one that does not form a URL); `drawUserCode`; the browser authorization page routes answering `401` with no, an empty or a non-JWT cookie before any query; create and poll refusing a body not sent as `application/json`, not a JSON object or over 1 MB, create a bad name and poll a non-string `deviceCode`, each before any query; a valid create and poll with no database answering `500 internal` with no name, code or token logged; `parseDaemonMessage` accepts `progress` with exactly four keys (`0/1`, `done = total`, `Number.MAX_SAFE_INTEGER`, an upper-case uuid) and refuses `done > total`, `total` 0, a negative count, `1.5`, a string, `null`, `true`, `1e400`, `2^53`, a missing or extra key (`__proto__`, `sessionId`, `counts`), a nested `progress` and a bad `requestId` | `apps/web/src/server/*.test.ts` |
| Unit | The deploy files (`DEPLOY-F`, plain text checks): every `FROM` of `Dockerfile` an exact `x.y.z` tag with the Node major of `.nvmrc`; `compose.yaml` on `postgres:19.0` like CI, with no published ports, `mem_limit`, `cpus` and log rotation on both services, none named `web`; no `USE_MOCK` or seed in the image, the Compose file or `deploy.sh`, which runs in strict mode with `umask 077` and no trace; the deploy job needing `ci` and only for `main` and same-repo PRs, never `pull_request_target`, one concurrency group shared by every PR's preview deploy and never cancelled in progress, no workflow that removes an environment, secrets only as `NAME: ${{ secrets.NAME }}` lines under `env:`, no `${{` in a `run:` value, the host key checked. `deploy.sh` against a fake `docker` and `df` (`DEPLOY-S`): the hostnames and site text, refused environments, SHAs, PR numbers and extra arguments (exit 2, the argument never printed, no call, no file touched), `app.env` made once with mode `0600` and secrets never printed, the order inspect, compose up, validate, reload, no reload for an unchanged site file, the old site file back after a failed validate or a failed reload, compose failing leaving the site file alone, image bookkeeping, the lock, `DOCKER_HOST`, the 10 GB guard of `load` and the SHA it records, the preview's PR record and database reset on a PR switch (never for the same PR, never for production), and other site files and other Docker objects untouched | `src/deploy-files.test.ts`, `src/deploy-script.test.ts` |
| Unit | The reduced-motion rule of `app/globals.css` (`CSS-01`, a plain text check): exactly one `@media (prefers-reduced-motion: reduce)` block, holding a rule on `*, ::before, ::after` that sets `animation-duration` and `transition-duration` to a near-zero duration and `animation-iteration-count` to `1`; the check itself (`CSS-02`) refuses two blocks, the rule outside the block and a missing property | `src/globals-css.test.ts` |
| Integration | Against a test Postgres from `TEST_DATABASE_URL`, with the migrations applied by the `node-pg-migrate` runner: the migration (run again answers nothing, the five tables, unique `users.email`, unique `authorization_requests.user_code`, an index on `authorization_requests.expires_at`, `authorization_requests.status` accepting the four stored statuses and refusing `expired`, `PENDING` and an empty one, `one_open_request_per_runtime` refusing a second open request on a Runtime and allowing closed ones and other Runtimes, values passed as parameters, `closeDb` reopening the pool); register (201 with the trimmed lower-case user and no password, the cookie with a 30-day HS256 JWT, a cost-12 bcrypt hash stored, passwords of 8 and 72 bytes and an email of 254 characters, `409` in other case and spacing, two registers at once, `AUTH_SECRET` unset storing no user); login (mixed case and spaces, one `401` for a wrong password, an unknown email and an email without `@`, a 73-byte password whose first 72 bytes match refused, one bcrypt compare for an unknown email); `requireUser`, `me` and `logout` with the cookie of register and login (the set-cookie header named `__Host-skill_scope_login` with no `Domain`), logout clearing it with `Max-Age=0`, a valid JWT under the unprefixed `skill_scope_login` answering `401` on every logged-in route, a deleted user's JWT answering `401`; no credentials, hash, secret or JWT in logs or answers; Runtimes: create (`201` with the Runtime and its `ssr_` token, only its SHA-256 stored, the trimmed name, names of 1 and 100 characters after trimming, refused names, including control and format characters, other body keys ignored, a body not sent as JSON or over 1 MB), list (newest first with ties by id, only the user's, no token or hash), revoke (`204`, its `waiting` and `running` requests `failed` with `Runtime revoked` while closed requests and other Runtimes' requests are untouched, its outputs kept, another user's Runtime, an unknown id, a second revoke and an id that is not a uuid answering `404`), `requireRuntime` (a valid token, one `401` for an unknown and a revoked token); uploads (stored in body order with one upload time, a repeated upload and a Session id repeated in one body skipped, once per user and not per Runtime, two uploads of one Session id at once, `lastUploadAt` set only when an output is stored, one invalid output refusing the whole body, NUL, a lone surrogate and `1e400` answering `400`, an unknown or revoked token answering `401` before the body is read, the 5 MB limit from `content-length` and while streaming with exactly 5 MB and 2 MB passing, a Runtime revoked after the token check answering `401` when the body holds a new Session id, any other statement error answering `500` without its detail, a graded output's `estimatedCostUsd` stored, answered in the Upload history and in the report's `gradedSessionCostsUsd`); the Upload history (each item, newest first with ties by Session id descending, `runtimeName` `null` once revoked) and the report (`buildReport` in upload order, the reverse of the history); only the user's own outputs; no token, hash or output text in logs or refusals. The setup shared by these tests (migrations, the skip note and the CI check) is in `src/server/test-db.ts`. The tests are skipped with a note when `TEST_DATABASE_URL` is unset, and fail when `CI` is set without it; `pnpm --filter @skill-scope/web test-db` starts `postgres:19.0` on `127.0.0.1:55432` with `trust` auth, and CI runs the same image as a service. Grading requests: start (`202` with the stored request and defaults, exactly the `grade` sent, a start without `model` storing and sending exactly the three limits, `model` `null` or `''` answering `400` with nothing stored or sent, unknown keys neither stored nor sent, each refused option, the body rules, another user's or an unknown Runtime and a non-uuid id answering `404`, the body checked before the Runtime, no or a closing socket answering `409 runtime_offline`, an open request answering `409 run_in_progress` while done and failed ones and other Runtimes do not block, two starts at once with exactly one `202`, a failing send answering `202` with the request `failed`, a Runtime revoked before the insert answering `404`, any other statement error `500` without its detail), list (the 20 newest of 21 with ties by id, `counts` and `error` only in their status, only the user's, `runtimeId` `null` after revoke, a statement error answering `500`), each status change in every wrong status and for another Runtime's or an unknown request changing nothing, `uploaded` counting only that Runtime's outputs between the request's creation and `done`, `markDone` storing `estimatedCostUsd` (`0.31` and `0`) when sent and no such key when absent, and the list answering it on that `done` request, `failRequests` failing every listed open request, also one of another Runtime or with `runtime_id` `NULL`, and nothing else, and the start-up cleanup on a throwaway database (`createThrowawayDatabase`); `online` from the open sockets and revoke closing the socket with `4401` after the requests are failed. The WebSocket on a real HTTP server on an ephemeral port with a `ws` client as the fake daemon: a valid token opening it with `online` true until the close, an unknown, revoked or malformed token answering `401`, a handshake with no key answering `400`; `grade` sent, also a start without `model` reaching the connected daemon with exactly the three limits, `started`, `done` with `uploaded` and `failed`, `done` with `estimatedCostUsd` storing it and without it (a CLI v0.1.0 daemon) storing no such key, a negative or a string cost, or the cost with `uploaded`, closing with `4400` and failing the open request; messages in the wrong status, for another Runtime's request, for an unknown id or for a request sent on an earlier connection ignored with a warning; each bad shape, a binary message and a message over 64 KB closing the connection and failing its open request; progress: after `started`, `progress` `1/2` is answered by the list and the next replaces it, with the row unchanged; `done` or `failed` after progress answers counts or error and no `progress`, and a later progress is ignored; a progress sent while waiting is not answered; progress from another Runtime, another user's Runtime or for an unknown uuid is ignored with the type only; after a takeover the old request answers no progress and progress for it on the new connection is ignored; a close after progress fails the request with no progress, and so does revoke (`4401`); another user's list never shows the request or its progress; a bad progress (`done > total`) closes with `4400` and fails the open request; no log holds the counts; the "ignored for each type" cases include `progress`; a failing job logged without detail and not blocking the next; a close failing only the open requests sent on it, also after an ignored `done` and when a racing revoke nulled its `runtime_id`; a Runtime revoked during the upgrade's token lookup closed with `4401` and unregistered; a `done` sent right before a close applied first; a second connection taking over with `4409`, a message on the closing socket ignored, the old close failing only its own requests; revoke closing with `4401` and the request staying `Runtime revoked`; ping and pong with fake timers (terminated at the third unanswered tick, a pong resetting the count); no token, hash, header or message content in logs. The seed, each test on its own throwaway database: `NODE_ENV=production` and a database not on this machine (another host, no host, a `host` query parameter, a URL that does not parse) refused before connecting, also without a database, while `localhost`, `127.0.0.1` and `[::1]` pass; the three users with the ids, emails and times of `test-accounts.json` and cost-12 bcrypt hashes of their passwords; the server's login of each; `empty@example.com` with only a user, the others with two offline Runtimes with distinct token hashes; the server's Runtimes (but `online`), finished grading requests, Upload history and report equal to the mock's for each account; every seeded output passing the upload shape check; every row on a Runtime of its own user; a second run and two runs at once adding nothing more; an account that exists already left as it is while the others are seeded; no password, hash or URL logged. The browser authorization: create answering the six fields with `verificationUri` on the public `https` origin behind the edge proxy, the row holding the device code only as its SHA-256, the name trimmed and 600 s to expiry, refused names storing nothing, a taken user code (pending, expired, used or denied) drawn again and ten misses answering `500`; the cleanup deleting requests expired over a day ago (then `404` and the code free again), keeping the rest, and not running on a refused create; poll `pending`, unknown device codes `404`, the token with the authorizing account's email creating exactly one Runtime with only the token hash, the token working for `requireRuntime`, listed offline and refused once revoked, `used` on a second poll, five polls at once giving one token and one Runtime, `denied`, expiry by Postgres time (also for an authorized uncollected request, while `denied` and `used` stay), no user id in any answer, `Cache-Control: no-store` only on the token answer; read by any user while pending, code normalisation, malformed codes `400`, unknown codes `404`, a bound request `404` to another user with a warning and unchanged, `used` and `expired` reads, a name holding HTML unchanged; Authorize and Deny binding the request, repeated and crossed decisions keeping the first, expired requests unchanged, two decisions at once by one user agreeing and by two users giving one `200` and one `404`; the log events with user and Runtime ids and never a code, token, hash or name. Later: each route handler of 3.1 against a test Postgres, logged out | `apps/web/src/server/*.test.ts` |
| Component | React Testing Library in jsdom: the list page as a grouped table (the empty note, group rows and counts, `None graded.`, label badges with readable text and tone, "—" for an object with only `cannot_judge` or a Grader failure, no raw label values, problem count and dash, links with encoded names and paths, conditions, skipped Sessions, Grader failures and `cannot_judge` not shown, a path holding HTML as text), the detail page (breadcrumb, `h1`, properties panel, one card per problem with its quote and occurrences, a problem without a quote, Grader failures and `cannot_judge` not shown, an unknown name or path, HTML in the name and in Grader output as text, occurrences and problems without uploaded text left out, the note once above the remaining cards, no "No problems." with the note, the properties panel unchanged, an empty quote not a quote block, no note where nothing was left out), `useReport` (`200`, `401` going to `/login`, `500` and a network error), `AppShell` (email, an email holding HTML shown as text, `me` failing, Log out also when the request fails, `aria-current` on the active entry, the Runtimes and History links, each current on its page), `ThemeSwitch` (system default, each choice applied and saved, a saved choice winning), `CredentialsForm` (success going to `next`, a failed login shown as text with no navigation, the switch link keeping `next` unless it is `/results`), `LandingPage` (the header and hero actions logged out and logged in, one `h1`, the `ReportList` inside an inert frame with a mock-data caption, no detail link outside it, the three steps with their commands (the install command, then `skill-scope grade` and `skill-scope report`, with the Node version from `engines`), each step's one copy button writing its command, every `code` on the page with a copy button in its block and none in the frame, no `pnpm` command or clone step on the page, the privacy text claiming nothing more, the GitHub link in the footer only, an empty Report, the header's links to the sections in order, the stats row from `GRADING_DEFAULTS` with the cost cap matching `DEFAULT_MAX_COST_USD` in the CLI, the three kinds with readable label badges and no counts, the mock example with its quote, badge, reason, cause and suggestion and no full path, both run modes as lists of four boxes with no `code`, the eight Q&A pairs in order with the grading answer naming only the user's own Claude Code and haiku as the default, the final call to action logged out and logged in, and the sections in order with the first five numbered outside their headings) and `AuthorizeCard` (no code, malformed codes from the URL and typed, a typed code going to its normalised URL, the `GET` with the normalised code, unknown code, pending with the name as text in a `break-all` element, Authorize and Deny with the buttons disabled while they run, answers of `expired`, `404` and `500`, each final state, `401` going to `/login` with the page as `next`, a network error, `aria-hidden` skeleton lines in the card while the request loads, gone once it answers or fails), `RuntimesPage` (rows, badges, times and "Never", a request without a model showing `default`, a `failed` request's error followed by the update hint, one muted line whose "the latest release" links to `LATEST_RELEASE_URL` with `rel="noreferrer"` and no `target`, also for `Runtime disconnected` and an error holding HTML, **filtered out**: no hint on `waiting`, `running` and `done` requests, Start grading disabled offline, HTML as text, request statuses with counts and the estimated cost, a `done` request without a cost showing only its counts, error and "Revoked Runtime", empty states, polling every 3 s whatever the lists hold and stopping on unmount, a tick skipped while the last poll is in flight, a Runtime turning online and offline, added or removed on a poll, only the skeleton before the first answer and gone after it, also after a failed first load and its retry, a failed first load tried again, the first load shown under React Strict Mode, failed polls, an older answer dropped, an open dialog surviving a poll, `401` to `/login?next=/runtimes`, revoke with confirmation, Reconnect on offline rows only and first among the actions, its dialog with the name as text, `skill-scope daemon` and its copy button, the lost-token sentence and no token or request, staying open while a poll turns the Runtime online ("<name> is online.") and offline again, the trigger following the polls; a `running` request with progress `1/2` showing a `progressbar` named "Grading progress" with `aria-valuenow` 1 and `aria-valuemax` 2 and `1 of 2 Sessions` in `tabular-nums`, `0 of 1 Session` in the singular, a poll moving the bar and a poll to `done` replacing it with the counts, long counts in `min-w-0 break-words tabular-nums` inside a `flex-wrap` row, **filtered out**: a `running` request without progress showing "None yet", and `waiting`, `done` and `failed` requests carrying `progress` showing no bar), `GradingDialog` (the default `Default: haiku, then sonnet` preselected and reset on reopen, Start on it posting the three limits and no `model`, also with changed limits and after Other then back, `haiku` posting `model: 'haiku'`, Other, refused models and limits sent nowhere, the body sent, `409 runtime_offline` and `run_in_progress` messages, `400`, `404`, `500`, reset on close), `CreateRuntimeDialog` (token shown once and apart from the install and connect commands, the connect command with `--with-token`, install first, no `pnpm` text, the copy buttons Copy token, Copy install command and Copy connect command in order, each writing exactly its text (never the token for a command) with its own note and fail note, no note left after closing and creating again, gone after closing, no close while the create runs, `400` name message, errors), `HistoryPage` (rows in the answered order, status badges, "Revoked Runtime", times, the note on raw Sessions, the empty note, only the skeleton before the first answer and gone after it or after a failed load, `401` to `/login?next=/history`, load errors, HTML and long values as text, each row's estimated cost right-aligned and the total only over uploads, the panel opened per row with its title and description, closed by Escape with focus back, the close button and the overlay) and `UploadDetails` (groups per kind in order, Skill, Subagent and Rule File cards with labels, quote, reason, cause and suggestion, `cannot judge` shown, Grader failures with their text, no results, a skipped Session's reason, HTML as text, no raw labels, every uploaded field shown as text: Grader model, prompt version, usage, estimated cost (`$0.00` without one, none for a skipped Session), evidence, content hash and why a result could not be judged; the note at the top once when a result, a Rule File's reason or an instruction has no uploaded text, none for an output with all text, a skipped Session or no results, no empty reason or quote, everything else kept) `CopyBlock` (caption, the exact text in one `code` with `wrap-anywhere select-all`, the button named by its label, no clipboard use on render, "Copied.", the default and a given fail note for a refusing or missing clipboard, two blocks with their own notes, HTML as text), `NotUploadedNote` (the note, the one-line preview of the exact prompt, copy with "Copied.", a missing or refusing clipboard, no heading), `EmptyState` (the text in a bordered `Empty`, the icon hidden in the media tile before it, no heading, alert or status) and `PageSkeleton` (`aria-hidden` placeholders, no heading, table, row, alert, status, `code` or text) | `apps/web/components/*.test.tsx` |
| E2E | Playwright in Chromium against `server.ts` in dev mode over the test Postgres, after `migrate` and `seed` (`dev:server`, 1.11), with `e2e/fake-daemon.ts` as the daemon where a Runtime must be online; dev mode, so no build is needed: log in as `full@example.com`, open the list page and a Skill page, where a reason holding HTML shows as plain text and no alert fires (E2E-01); at 390 px no page, table container or quote scrolls sideways, list rows stack and the sidebar opens from its trigger (E2E-02); with a dark system scheme, pages follow it until Light is chosen, the choice survives a reload and logging out, and System follows the system again (E2E-03); E2E-01..03 land on `/results` after login. The landing page logged out and logged in, its framed list inert to clicks and Tab, Register landing on `/results`, a `next` that leaves the site refused, and Copy install command putting `INSTALL_COMMAND` on the clipboard (E2E-04); at 390 px with a dark system scheme, `/` logged out and logged in and `/authorize` without a code and with a 100-character name do not scroll sideways (E2E-05); a cookie-less context plays the CLI: create, open the verification URL logged out, log in and come back, a `GET` to authorize answering `405`, poll `pending`, Authorize, poll the token with the email, then `used`; a new user registering on the way comes back to the request; Deny, then poll `denied`, all against the real server routes (E2E-06); the framing headers on `/`, `/login`, an API answer and `/authorize` (E2E-07). The Runtimes page as a freshly registered user: both empty states, create with the token shown once apart from the commands, the install command before the connect command, the token and the connect command copied to the clipboard, offline with Reconnect showing `skill-scope daemon` until the fake daemon connects with the token, then online without a reload and without Reconnect, start grading with the daemon getting exactly the model and the default limits, `run_in_progress`, the daemon's `started` and `done` showing `running` then `done` with counts and no cost, a `progress` `1/2` after `started` showing the bar and `1 of 2 Sessions` without a reload and gone after `done`, a start after `done`, a start on the preselected default sending the daemon exactly the three limits and no `model` and its row showing `default`, revoke with Cancel and confirm failing the open request with `Runtime revoked`, its row showing the update hint with a link to `LATEST_RELEASE_URL`, and closing the daemon with `4401` (E2E-08); an HTML name as text, a refused name, another user's Runtime (one the test created) answering `404` (E2E-09); at 390 px with a dark system scheme, `/runtimes` with a 100-character name and each dialog open, Reconnect before the daemon connects, the grading dialog on a connected Runtime and a running request's bar with long counts (`123456789012 of 999999999999 Sessions`), does not scroll sideways (E2E-10); polling with no Runtime and no request, a Runtime created elsewhere, coming online and going offline shown without a reload, and an open request that closing the daemon fails with `Runtime disconnected` (E2E-11). The Upload history as `full@example.com`: rows, the revoked Runtime, the panel with an HTML reason as text, a Grader failure and the skipped Session opened from the keyboard (E2E-12); `empty@example.com`'s empty note and empty answer, `401` without a login and `401` for a `POST` from the browser, which has no Runtime token (E2E-13); at 390 px with a dark system scheme, `/history` and the open panel do not scroll sideways and the panel is full width, and at 1280 px it is wider than the shipped 384 px and at most 576 px (E2E-14); the total estimated cost, the S2 and S3 rows' costs and S2's panel cost (E2E-15). The seeded `done` request's estimated cost and both seeded Runtimes offline on `/runtimes` as `full@example.com` (E2E-16). As `no-consent@example.com`: the note and prompt on the grilling Skill page with no problem card or quote and the panel's `1 problem`, Copy prompt putting the exact prompt on the clipboard, `archify` with "No problems." and no note, the `~/example/CLAUDE.md` page with only the note, S2's history panel starting with the note before the Grader model with its cards and badges and no quote, S3's with no note (E2E-17); at 390 px with a dark system scheme, the Skill page and S2's open panel do not scroll sideways and the prompt preview stays on one cut line (E2E-18). As a freshly registered user, a connected Runtime's upload with its token: a malformed and an unknown token answering `401`, `stored` then `alreadyStored`, the `done` request with `1 uploaded` and no cost, the row on `/history` with the Runtime's name, and `empty@example.com` still with no uploads (E2E-19). In `e2e/estimated-cost.spec.ts`, as a freshly registered user, the fake daemon's `done` with `estimatedCostUsd` `0.31` showing `estimated cost $0.31` on `/runtimes`, `GET /api/grading-requests` answering it, and the connection staying open (E2E-20); a cookie-less context plays the CLI against the real server: `verificationUriComplete` on the server's origin, a freshly registered user authorizes on the page, the poll answers a real `ssr_` token and that user's email, then `used`, the code answering `404` to `full@example.com`, the Runtime listed under its name and offline, online once the fake daemon connects with the token, and Revoke closing it with `4401` (E2E-21). Run in CI and by hand with `TEST_DATABASE_URL` set and `pnpm --filter @skill-scope/web e2e` | `apps/web/e2e/` |
