# Security

How the OWASP Top 10:2025 applies to Skill Scope. The core promise: raw Sessions, code and model
keys never leave the user's machine.

## OWASP Top 10:2025

**A01 Broken Access Control** (now includes SSRF)
The server must isolate users: every query is scoped by the logged-in user or the Runtime's user, and another user's data answers `404`, so its ids are not revealed. Any server-side fetch of a user-supplied URL is allowlisted (SSRF).
On the authorization page a pending request belongs to no one, so any logged-in user with its user code can read it; once a user authorizes or denies it, it belongs to that user and answers `404` to everyone else.

**A02 Security Misconfiguration**
Safe defaults for the server, Next.js and reverse proxy: no debug output in production, strict
CORS, security headers, no default credentials.
Every response of `apps/web` carries `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY` (`next.config.ts`), so no page can be framed; it is the only CSP directive so far.
The committed test accounts of the mock API are default credentials, so the mock is for local development only and answers `404` in a production build (`docs/tech/web.md` 1.10).
`next-themes` renders a short inline script at the start of the page body that sets the colour scheme before paint; a Content Security Policy added later must allow it with a nonce.
The test Postgres of the integration tests uses `trust` auth with no password: the `test-db` script of `apps/web` binds it to `127.0.0.1` only, and in CI it is a job service reachable only from the runner. It holds no real data and is thrown away after each run.

**A03 Software Supply Chain Failures**
Exact version pins, the latest stable release of each dependency (`CLAUDE.md`, Coding conventions), lockfile changes reviewed, `pnpm audit` with no
high or critical issues.
The `fixtures-db` MCP server runs `mcp-sqlite` through `npx`: only that package is pinned, its own dependencies (including the native `sqlite3`) are not in the lockfile or `pnpm audit`. It only opens the fixture database, and its SQL and write tools are denied in `.claude/settings.json`.
The shadcn CLI runs through `pnpm dlx` with only that package pinned (the command is in the `components/ui/` row of `docs/tech/web.md` 4.1): its own dependencies are not in the lockfile or `pnpm audit`. It is run by hand to generate files, and the packages it adds are pinned before commit.
`playwright install chromium` downloads the Chromium build outside the lockfile and `pnpm audit`; it is run by hand and in CI, and used only by the E2E test against the local mock.
The Claude review workflow (`.github/workflows/claude-review.yml`) pins `anthropics/claude-code-action` by commit SHA, like every action in CI. It authenticates to Claude with the repository secret `CLAUDE_CODE_OAUTH_TOKEN` and to GitHub with the workflow token, limited to `contents: read` and `pull-requests: write`, and skips pull requests from forks. Claude runs in `dontAsk` mode without the repo's `.claude/` settings or MCP servers, so only the listed tools run: reading the pull request and files in the checkout, and commenting. It cannot run shell commands; as a second guard, the environment of any subprocess is scrubbed of secrets; `.git/`, where the action writes the GitHub token, is denied to it. Its comment tool can comment on any pull request in this repository, and only the repo owner's and collaborators' comments are passed to it. The action starts the GitHub MCP server from `ghcr.io/github/github-mcp-server` pinned by tag, not digest, and the workflow cannot change that.
The CLI depends on `ws` 8.23.2, pinned, which has no dependencies of its own (its optional native peers `bufferutil` and `utf-8-validate` are not installed); `@types/ws` is a dev dependency only. It is used over Node's global `WebSocket` because it reports the HTTP status of a refused upgrade (the daemon stops on `401`), has `followRedirects: false`, and is the same library as the fake server in the daemon's tests.
The `postgres:19.0` Docker image is pinned by tag, not digest, outside the lockfile and `pnpm audit`; it is used only for throwaway test databases (the `test-db` script of `apps/web` and the CI Postgres service).

**A04 Cryptographic Failures**
Gitleaks keeps secrets out of git: `.githooks/pre-commit` (turned on by `pnpm install`) scans staged changes and blocks the commit, and CI scans the full history with Gitleaks 8.30.1, downloaded and checked against its SHA-256. The binary is outside the lockfile and `pnpm audit`; locally each developer installs it by hand. False positives are allowlisted in `.gitleaks.toml` with a reason.
TLS only between the browser, the daemon and the server, WebSocket included: the daemon accepts `http` only for the loopback hosts `localhost`, `127.0.0.1` and `[::1]` (local development). Passwords are hashed with bcrypt. A Runtime token is shown once on the web page, or answered once to the CLI that holds the device code (never to the authorization page), stored on the server only as a hash, and kept on the machine in `~/.skill-scope/config.json` with mode `0600` in a `0700` folder (`docs/tech/daemon.md` 1.3). Accepted: `connect` follows a symlink at the config path, and the daemon does not check the file's mode when it reads it (`docs/tech/daemon.md` 1.8). Model keys are never uploaded.

**A05 Injection**
Parameterized SQL only, in both the local SQLite store and server Postgres. No shell
interpolation of Session paths in Session Readers or the CLI. Session content passed to the Grader is
untrusted input (prompt injection) and must not drive tool calls or uploads. The same holds for pull request content read by the Claude review workflow: it must not drive anything but review comments. The Runtime token is read by `skill-scope connect` from a prompt or stdin, never from argv (shell history, `ps`), and is sent only in the `Authorization` header; the daemon follows no redirect (`redirect: 'error'`, `followRedirects: false`), so the token never reaches another host. Server messages are untrusted: the daemon acts only on a `grade` message with checked options. The CLI strips terminal
control characters (other than `\n` and `\t`) and the bidi controls (U+061C, U+200E, U+200F, U+202A–U+202E, U+2066–U+2069) from everything it prints; other Unicode format characters, such as ZWJ and ZWNJ, are kept. The daemon accepts server messages of at most 4,096 bytes, without compression. The web UI renders every Grader output field, Rule File path, Runtime name and grading request option and error as plain text, never as HTML or Markdown.

**A06 Insecure Design**
Raw Sessions stay local by design.
**Upload allowlist**: every Grader output passes `toUploadOutput` (`packages/cli/src/allowlist.ts`) before the daemon uploads it. Only keys of the `GradeOutput` type are kept; any other key is dropped. The model-written `quote`, `reason`, `cause` and `suggestion` are uploaded only with the consent the user gave at `skill-scope connect` (default no); without it, the required ones (`reason` on every result and instruction, `quote` on every Rule File instruction) are sent as `''` and the optional ones are left out. A Rule File path that starts with the home folder (whole-segment prefix only: with home `/home/u`, `/home/u/x` → `~/x` and `/home/user2/x` unchanged) has that prefix replaced with `~`, with or without consent; this matches only `/` paths in the same case as `os.homedir()` (no case folding), so a path in another case on macOS, or a Windows path, is uploaded as it is. Everything else (labels, evidence paths, Skill and Subagent names, other Rule File paths and `contentHash`, fixed `failure` phrases, Grader model, prompt version, usage, skipped counts) is uploaded as it is. There is no check that a quote is found in the source. The user sees every uploaded field in the Upload history (`/history`). Changing consent by running `connect` again affects only outputs not uploaded yet: text already uploaded stays on the server, and outputs uploaded without text never get it later.
Before upload consent comes into play, the Grader adds a second guard (`docs/tech/grader.md` 1.8, 1.9). Its prompt asks the model to keep Session content (code, paths, names, emails, URLs, secrets, the user's words) out of `reason`, `cause` and `suggestion`. In code it then masks fixed formats with `****` in `quote`, `reason`, `cause` and `suggestion`: email addresses, Anthropic, OpenAI, GitHub and Slack keys and tokens, AWS access key ids (`AKIA…`), Runtime tokens, JWTs and PEM private keys. Everything else, including names, paths, URLs, code, passwords and secrets in other formats, has only the prompt and the consent as guards.
The server can send a Runtime only one kind of message, a grading run with a model and the three limits. The daemon checks those options again (`docs/tech/web.md` 1.4), and no server message names a path, a command or a file. Accepted risk: `days` and `limit` have no upper bound; bounds belong with the spending cap (`docs/tech/daemon.md` 1.8).
Accepted risks from a hostile server: a flood of `grade` or junk messages, an uncapped upload answer body, a 1 s reconnect loop (`docs/tech/daemon.md` 1.8).

**A07 Authentication Failures**
Accounts use an email and a password; a failed login gives one answer whether or not the email is registered. The login JWT travels in an httpOnly, `Secure`, `SameSite=Lax` cookie. A Runtime token belongs to one user and is revoked from the web page; a revoked token is refused on upload and closes its WebSocket.
After login or register the page goes only to a same-site relative path from `next` (`safeNext`), otherwise to `/results`, so the login page cannot be used as an open redirect.
Browser authorization (`docs/tech/web.md` 1.3): the authorization page needs login, and the user code alone gives nothing; the device code, the only way to collect the token, never reaches the page or any page route answer. `GET` never changes a request; Authorize and Deny are `POST` with the `SameSite=Lax` login cookie, so a page on another site cannot submit them for the user. `SameSite` is per site, not per origin: another origin on the same registrable domain (a subdomain) would still send the cookie, so every origin on the site's domain is trusted. The page shows the Runtime name and the code and tells the user to authorize only a request they just started whose code matches their terminal. A request expires after 10 minutes, its token is answered once, and there are 2.6 × 10^10 user codes; a bound request answers `404` to other users. Two attacks remain, with their guards:

- Forward: an attacker starts a request on their machine and tricks a logged-in victim into authorizing it, so the attacker's machine gets a token for the victim's account (it could upload into it and receive grading requests, but not read the victim's Evaluation Results). Guarded by the name, code and warning on the page, the short expiry and one use. The attacker's CLI also learns the victim's email from the poll answer; accepted, since the victim chose to authorize.
- Reverse: a logged-in attacker authorizes a victim's pending user code (seen over a shoulder or guessed), so the victim's CLI gets a token for the attacker's account and later uploads the victim's results there. Guarded by the user code being shown only in the victim's terminal and browser, the code space and the expiry, and by the email of the authorizing account in the poll answer, which the CLI shows so the victim sees the account is not theirs.

Clickjacking: a framed `/authorize` on another site is loaded cross-site, so the `SameSite=Lax` login cookie is not sent and the frame is sent to `/login`; the framing headers of A02 forbid framing at all.
Known limitations: there is no rate limit on login, authorization requests, polling or code entry yet, and logout only clears the cookie: the login JWT is stateless, so a copied one stays valid until it expires or `AUTH_SECRET` changes.
Until the real server exists, auth is a local-only mock with no bcrypt and in-memory logins (`docs/tech/web.md` 1.10).

**A08 Software or Data Integrity Failures**
The server validates the shape of every uploaded payload.

**A09 Security Logging and Alerting Failures**
Log events (login, registration, upload, failures), never Session content, prompts, code, tokens
or keys. The daemon prints only fixed lines, counts, request ids, the Session ids of outputs that can never be uploaded and the server origin; never the token, Session content or error messages, and its `failed` errors are fixed messages (`docs/tech/daemon.md` 1.7). Log auth failures and attempts to reach another user's data on the server.

**A10 Mishandling of Exceptional Conditions**
Session Reader parse failures: malformed lines are skipped with warnings; the whole Session is
skipped only when its main log cannot be read; partial raw data is never uploaded.
A failed upload marks nothing as uploaded from the failed batch on; those outputs are sent again on the next request (the server's at-most-once rule makes repeats harmless). An output the server refuses on its own, or one over 5 MB, is skipped and stays local; the rest is uploaded. A dead connection is dropped after 70 s without a server ping.

## Review checklist (Definition of Done)

- [ ] No code path uploads raw Session content, code, tokens or model keys
- [ ] Every uploaded Grader output passes the upload allowlist (A06)
- [ ] Server queries are scoped by user; new endpoints and WebSocket messages check authorization
- [ ] All SQL is parameterized; no shell string interpolation of external input
- [ ] No secrets or Session content in logs, errors, tests or fixtures, except the anonymized benchmark set in `packages/benchmark/set`
- [ ] New or bumped dependencies are pinned to their latest stable release, and `pnpm audit` is clean
