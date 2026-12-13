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
`playwright install chromium` downloads the Chromium build outside the lockfile and `pnpm audit`; it is run by hand and used only by the E2E test against the local mock.
The Claude review workflow (`.github/workflows/claude-review.yml`) pins `anthropics/claude-code-action` by commit SHA, like every action in CI. It authenticates to Claude with the repository secret `CLAUDE_CODE_OAUTH_TOKEN` and to GitHub with the workflow token, limited to `contents: read` and `pull-requests: write`, and skips pull requests from forks. Claude runs in `dontAsk` mode without the repo's `.claude/` settings or MCP servers, so only the listed tools run: reading the pull request and files in the checkout, and commenting. It cannot run shell commands; as a second guard, the environment of any subprocess is scrubbed of secrets; `.git/`, where the action writes the GitHub token, is denied to it. Its comment tool can comment on any pull request in this repository, and only the repo owner's and collaborators' comments are passed to it. The action starts the GitHub MCP server from `ghcr.io/github/github-mcp-server` pinned by tag, not digest, and the workflow cannot change that.
The `postgres:19.0` Docker image is pinned by tag, not digest, outside the lockfile and `pnpm audit`; it is used only for throwaway test databases (the `test-db` script of `apps/web` and the CI Postgres service).

**A04 Cryptographic Failures**
TLS only between the browser, the daemon and the server, WebSocket included. Passwords are hashed with bcrypt. A Runtime token is shown once on the web page, or answered once to the CLI that holds the device code (never to the authorization page), stored on the server only as a hash, and kept on the machine in the OS keychain or a file with `0600` permissions. Model keys are never uploaded.

**A05 Injection**
Parameterized SQL only, in both the local SQLite store and server Postgres. No shell
interpolation of Session paths in Session Readers or the CLI. Session content passed to the Grader is
untrusted input (prompt injection) and must not drive tool calls or uploads. The same holds for pull request content read by the Claude review workflow: it must not drive anything but review comments. The CLI strips terminal
control characters (other than `\n` and `\t`) from everything it prints. The web UI renders every Grader output field, Rule File path, Runtime name and grading request option and error as plain text, never as HTML or Markdown.

**A06 Insecure Design**
Raw Sessions stay local by design. Uploads go through an explicit allowlist of fields
(Evaluation Results and approved excerpts); the user can see everything that was uploaded.
The server can send a Runtime only one kind of message, a grading run with a model and the three limits. The daemon checks those options again (`docs/tech/web.md` 1.4), and no server message names a path, a command or a file.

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
or keys. Log auth failures and attempts to reach another user's data on the server.

**A10 Mishandling of Exceptional Conditions**
Session Reader parse failures: malformed lines are skipped with warnings; the whole Session is
skipped only when its main log cannot be read; partial raw data is never uploaded.

## Review checklist (Definition of Done)

- [ ] No code path uploads raw Session content, code, tokens or model keys
- [ ] Server queries are scoped by user; new endpoints and WebSocket messages check authorization
- [ ] All SQL is parameterized; no shell string interpolation of external input
- [ ] No secrets or Session content in logs, errors, tests or fixtures, except the anonymized benchmark set in `packages/benchmark/set`
- [ ] New or bumped dependencies are pinned to their latest stable release, and `pnpm audit` is clean
