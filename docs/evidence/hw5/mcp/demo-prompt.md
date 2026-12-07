Use only the `fixtures-db` MCP server. It holds the Session Reader test fixtures of this repo, already parsed by the Session Reader: tables `sessions`, `tool_calls`, `skill_invocations`, `warnings`.

Task: audit how well the fixtures cover the "items that should be filtered out" that CLAUDE.md's Testing strategy asks test data to include (Sessions from before installation, Skills that were never relevant, Rule Items that don't apply, malformed log lines, excerpts the user did not approve).

1. Look at the schema first (list the tables and describe them).
2. With SQL queries, find: Sessions per agent; every warning with its Session; tool calls that errored or have no result; Skill invocations by source; token totals per Session.
3. Answer in a short Markdown report: a table of each filtered-out category → which fixture Session(s) cover it (or "not covered", and whether it can be covered at the Session Reader level at all), then the three most useful fixtures to add next.

Show every SQL query you ran. Do not write to the database.
