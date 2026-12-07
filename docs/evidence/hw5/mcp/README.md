# SQLite MCP: setup and demo

Skill Scope plans a local SQLite store for Sessions and Evaluation Results. This connects Claude Code to a SQLite database through an MCP server, so Claude can look at the schema and run SQL itself instead of me writing throwaway scripts. The demo database holds only the Session Reader test fixtures, parsed by the real Session Reader; no real Session is used.

## Choosing and vetting the server

| Candidate | Result |
| --- | --- |
| `mcp-server-sqlite` (the reference server from `modelcontextprotocol/servers`) | Archived upstream (moved to `servers-archived`, no longer maintained) and needs `uv`, which this machine does not have. Not used. |
| `mcp-sqlite` (`jparkerweb/mcp-sqlite`, MIT) | Used. |

Checks for `mcp-sqlite`, following the link from upstream to the install command:

- Upstream README documents `npx -y mcp-sqlite <path-to-db>`.
- npm metadata matches upstream `package.json`: name, version 1.0.9, bin `mcp-sqlite-server`, dependencies `@modelcontextprotocol/sdk` and `sqlite3`, repository `github.com/jparkerweb/mcp-sqlite`.
- 1.0.9 was published 2026-04-04, more than two weeks ago; pinned to that exact version.
- `npm audit signatures` in an empty folder: 207 packages with verified registry signatures, 22 with verified attestations.
- Note: npm warns that a transitive `tar@6.2.1` (from `sqlite3`'s build tooling) is deprecated. It is only fetched into the npx cache, never into this repo.

## Reproduce

Requires Node 22 (it has `node:sqlite` built in) and the Claude Code CLI. From the repo root:

1. Build the fixture database at the path the config expects, `.mcp-fixtures.db` in the repo root (git-ignored):

   ```sh
   node --no-warnings --import ./docs/evidence/hw5/mcp/ts-resolve.mjs docs/evidence/hw5/mcp/build-fixture-db.mjs .mcp-fixtures.db
   ```

   It reads `packages/session-reader/fixtures/` with `readClaudeCodeSession` and `readAntigravitySession` and writes four tables: `sessions`, `tool_calls`, `skill_invocations`, `warnings`. The Antigravity fixture `ffff…` is skipped on purpose (its main log cannot be read), so 7 Sessions are written. `ts-resolve.mjs` only lets Node load the packages' TypeScript source, whose imports use `.js` specifiers.

2. The server is already configured in project scope, in [`.mcp.json`](../../../../.mcp.json) at the repo root, which was written by:

   ```sh
   claude mcp add --scope project fixtures-db -- npx -y mcp-sqlite@1.0.9 .mcp-fixtures.db
   ```

   The database path is relative, so start Claude Code from the repo root.

3. Approve it once. Claude Code asks before it starts a server from a project's `.mcp.json`: answer the prompt when `claude` starts, or add `"enabledMcpjsonServers": ["fixtures-db"]` to your own `.claude/settings.local.json`.

4. Check it: `claude mcp get fixtures-db` should show `Scope: Project config (shared via .mcp.json)` and `Status: ✔ Connected`. A connected server alone does not prove the path is right (SQLite creates an empty file for a wrong path), so run one query: `SELECT agent, COUNT(*) FROM sessions GROUP BY agent` returns 4 `antigravity` and 3 `claude-code`. In a new Claude Code session (servers load at session start) the tools appear as `mcp__fixtures-db__*`: `db_info`, `list_tables`, `get_table_schema`, `query`, `read_records`, and write tools.

5. Run the demo task headless, allowing only the read tools:

   ```sh
   claude -p "$(cat docs/evidence/hw5/mcp/demo-prompt.md)" --model sonnet \
     --allowedTools "mcp__fixtures-db__db_info,mcp__fixtures-db__list_tables,mcp__fixtures-db__get_table_schema,mcp__fixtures-db__query,mcp__fixtures-db__read_records" \
     --output-format stream-json --verbose > demo.jsonl
   ```

Remove it with `claude mcp remove fixtures-db -s project`.

## Demo

[`demo-prompt.md`](demo-prompt.md) asks Claude to audit how well the fixtures cover the "items that should be filtered out" listed in CLAUDE.md's Testing strategy, using only the MCP server.

- [`demo-session.jsonl`](demo-session.jsonl): the Session log Claude Code wrote for a fresh Session started from the repo root with the command in step 5, with `fixtures-db` loaded from `.mcp.json`; cleaned as described in [`../logs/README.md`](../logs/README.md). Claude found the server with ToolSearch (L2), then called `list_tables` (L4), `get_table_schema` four times (L6–L13) and `query` five times (L14–L23); 0 permission denials, 12 turns.
- [`demo-result.md`](demo-result.md): the report. Malformed log lines are covered for both agents (`3333…`, `dddd…`); Sessions from before installation, Rule Items that don't apply and unapproved excerpts cannot be covered at the Session Reader level and belong to the pipeline, Grader and upload layers; it proposes three fixtures to add (a log cut off mid-line, a Session with no Skill invocation plus a failed Skill call, a Session with missing or zero token usage).

## What it enables

- Questions about Session data become one SQL query each, asked in plain language, with the schema discovered by Claude; before, each question meant a new script.
- It is the shape the planned local store will have, so queries and the schema can be tried before the store exists.
- Access stays local: the server is a local stdio process on a local file, and the read-only tool allowlist keeps a demo from writing.
