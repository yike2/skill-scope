# Security

How the OWASP Top 10:2025 applies to Skill Scope. The core promise: raw Sessions, code and model
keys never leave the user's machine.

## OWASP Top 10:2025

**A01 Broken Access Control** (now includes SSRF)
The server must isolate users: every query is scoped by the logged-in user or the Runtime's user, and another user's data answers `404`, so its ids are not revealed. Any server-side fetch of a user-supplied URL is allowlisted (SSRF).

**A02 Security Misconfiguration**
Safe defaults for the server, Next.js and reverse proxy: no debug output in production, strict
CORS, security headers, no default credentials.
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
TLS only between the browser, the daemon and the server, WebSocket included. Passwords are hashed with bcrypt. A Runtime token is shown once on the web page, stored on the server only as a hash, and kept on the machine in the OS keychain or a file with `0600` permissions. Model keys are never uploaded.

**A05 Injection**
Parameterized SQL only, in both the local SQLite store and server Postgres. No shell
interpolation of Session paths in Session Readers or the CLI. Session content passed to the Grader is
untrusted input (prompt injection) and must not drive tool calls or uploads. The same holds for pull request content read by the Claude review workflow: it must not drive anything but review comments. The CLI strips terminal
control characters (other than `\n` and `\t`) from everything it prints. The web UI renders every Grader output field, Rule File path and Runtime name as plain text, never as HTML or Markdown.

**A06 Insecure Design**
Raw Sessions stay local by design. Uploads go through an explicit allowlist of fields
(Evaluation Results and approved excerpts); the user can see everything that was uploaded.
The server can send a Runtime only one kind of message, a grading run with a model and the three limits. The daemon checks those options again (`docs/tech/web.md` 1.4), and no server message names a path, a command or a file.

**A07 Authentication Failures**
Accounts use an email and a password; a failed login gives one answer whether or not the email is registered. The login JWT travels in an httpOnly, `Secure`, `SameSite=Lax` cookie. A Runtime token belongs to one user and is revoked from the web page; a revoked token is refused on upload and closes its WebSocket. Known limitations: there is no login rate limit yet, and logout only clears the cookie: the login JWT is stateless, so a copied one stays valid until it expires or `AUTH_SECRET` changes.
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
