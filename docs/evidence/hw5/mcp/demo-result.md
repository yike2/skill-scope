# Fixture coverage audit for filtered-out items

I used only the `fixtures-db` MCP server, and ran read-only queries (no writes).

## Schema

I called `list_tables` and `get_table_schema` on each table:

| Table | Columns |
|---|---|
| `sessions` | `session_id` (pk), `agent`, `events`, `warnings`, `input_tokens`, `output_tokens`, `subagents` |
| `tool_calls` | `session_id`, `subagent_type`, `name`, `is_error`, `has_result` |
| `skill_invocations` | `session_id`, `name`, `source` |
| `warnings` | `session_id`, `line`, `reason` |

## SQL queries

```sql
-- 1. Sessions per agent
SELECT agent, COUNT(*) AS sessions, SUM(events) AS events, SUM(warnings) AS warnings FROM sessions GROUP BY agent

-- 2. Every warning with its Session
SELECT w.session_id, s.agent, w.line, w.reason FROM warnings w LEFT JOIN sessions s USING (session_id) ORDER BY w.session_id, w.line

-- 3. Tool calls that errored or have no result
SELECT t.session_id, s.agent, t.subagent_type, t.name, t.is_error, t.has_result FROM tool_calls t LEFT JOIN sessions s USING (session_id) WHERE t.is_error = 1 OR t.has_result = 0

-- 4. Skill invocations by source
SELECT source, COUNT(*) AS invocations, COUNT(DISTINCT session_id) AS sessions, GROUP_CONCAT(DISTINCT name) AS skills FROM skill_invocations GROUP BY source

-- 5. Token totals per Session
SELECT session_id, agent, events, warnings, input_tokens, output_tokens, input_tokens + output_tokens AS total_tokens, subagents FROM sessions ORDER BY total_tokens DESC
```

## Findings

- **Sessions per agent:** 4 antigravity (43 events, 5 warnings) and 3 claude-code (47 events, 12 warnings). That is 7 Sessions and 17 warnings. The warnings table matches the per-Session `warnings` column.
- **Warnings:**
  - `33333333…` (claude-code) has 8 malformed or unknown lines: invalid JSON, a non-object line, no type, three unknown record types, non-list assistant content and an orphan tool result.
  - `dddddddd…` (antigravity) has 3: invalid JSON, an unknown `FUTURE_STEP` and an orphan tool result.
  - `11111111…` (claude-code) has 4 Subagent-linking warnings, such as a missing meta file or toolUseId.
  - `aaaaaaaa…` (antigravity) has 2: an unreadable Subagent log and a Subagent tool call that was not found.
- **Errored or resultless tool calls:**
  - `11111111…` has 3 errored calls (Read, Bash, Bash) and 1 Bash call with no result.
  - `aaaaaaaa…` has 1 errored `run_command` and 1 `run_command` with no result.
- **Skill invocations by source:**
  - `model`: 3 invocations in 1 Session.
  - `user`: 3 invocations in 2 Sessions.
  - `unknown`: 3 invocations in 1 Session (`antigravity_guide` and `example-skill`).
- **Tokens:** the largest total is `aaaaaaaa…` (21,436); the next is `11111111…` (417). The five others are between 3 and 220. No Session has zero or missing usage.

## Coverage of filtered-out categories

| Category | Fixture Session(s) | Coverable at Session Reader level? |
|---|---|---|
| Malformed log lines | `33333333…` (claude-code, 8 warnings); `dddddddd…` (antigravity, 3). Subagent-link failures are covered by `11111111…` and `aaaaaaaa…`. | Yes. Covered well for both agents. |
| Sessions from before installation | Not covered. | No. The Reader sees only a log. Version records come from the start hook, so this filter belongs in the store or queue stage. |
| Skills that were never relevant | Not covered. The table only holds invoked Skills, so a never-relevant Skill has no row. At most 4 of 7 Sessions have any invocation, so at least 3 have none. That is incidental, not deliberate. | Only partly. The Reader can show "no Skill invoked". Relevance is decided by the Grader. |
| Rule Items that don't apply | Not covered. No table holds Rule Files or Rule Items. | No. This needs the Grader or Rule File parsing, not the Session Reader. |
| Excerpts the user did not approve | Not covered. | No. Approval is an upload and UI step after grading. |

## Three most useful fixtures to add

1. **A Session log that was cut off.** It would be an empty file or one whose last line is truncated mid-JSON, such as a crashed agent. The current malformed-line fixtures only have bad lines in the middle. This is the most common real-world failure and the Reader should return a partial Session without throwing.
2. **A Session with no Skill invocations, plus a failed Skill call.** Use one Session with zero Skill calls and one where the Skill call itself errors or names a Skill that doesn't exist. This is the closest Reader-level stand-in for "Skills that were never relevant". It also shows whether `skill_invocations` should record failed invocations, since it has no error column today.
3. **A Session with missing or zero token usage.** Today every Session has populated tokens. A fixture with no `usage` field, or zeros, would test the Reader's null handling and keep Evaluation Results from dividing by zero.

I would handle the other three categories (pre-installation, Rule Items that don't apply, unapproved excerpts) as tests in the store, Grader and upload modules, not as Session Reader fixtures.
