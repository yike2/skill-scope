// Builds a SQLite database from the Session Reader test fixtures, for the fixtures-db MCP server
// in .mcp.json. Only test fixtures are read; no real Session is touched.
//
// Usage (from the repo root): pnpm fixtures-db
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  readAntigravitySession,
  readClaudeCodeSession,
} from '../../packages/session-reader/src/index.ts';

const out = process.argv[2];
if (!out) throw new Error('usage: build.mjs <out.db>');

const fixtures = fileURLToPath(new URL('../../packages/session-reader/fixtures', import.meta.url));
const claudeDir = join(fixtures, 'claude-code/projects/-home-user-example');
const brainDir = join(fixtures, 'antigravity/brain');

const sessions = [];
for (const name of readdirSync(claudeDir)
  .filter((n) => n.endsWith('.jsonl'))
  .sort()) {
  sessions.push(await readClaudeCodeSession(join(claudeDir, name)));
}
for (const name of readdirSync(brainDir).sort()) {
  try {
    sessions.push(await readAntigravitySession(join(brainDir, name)));
  } catch (error) {
    console.warn(`skipped ${name}: ${error.message}`);
  }
}

rmSync(out, { force: true });
const db = new DatabaseSync(out);
db.exec(`
  CREATE TABLE sessions (
    session_id TEXT PRIMARY KEY, agent TEXT, events INTEGER, warnings INTEGER,
    input_tokens INTEGER, output_tokens INTEGER, subagents INTEGER);
  CREATE TABLE tool_calls (
    session_id TEXT, subagent_type TEXT, name TEXT, is_error INTEGER, has_result INTEGER);
  CREATE TABLE skill_invocations (session_id TEXT, name TEXT, source TEXT);
  CREATE TABLE warnings (session_id TEXT, line INTEGER, reason TEXT);
`);

const insSession = db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?)');
const insTool = db.prepare('INSERT INTO tool_calls VALUES (?, ?, ?, ?, ?)');
const insSkill = db.prepare('INSERT INTO skill_invocations VALUES (?, ?, ?)');
const insWarning = db.prepare('INSERT INTO warnings VALUES (?, ?, ?)');

// Walks a Session and its Subagents, recording rows under the top-level Session's id.
function walk(rootId, session, subagentType) {
  const totals = { input: 0, output: 0, subagents: 0 };
  for (const event of session.events) {
    if (event.type === 'assistant' && event.usage) {
      totals.input += event.usage.input;
      totals.output += event.usage.output;
    }
    if (event.type === 'tool_call') {
      insTool.run(
        rootId,
        subagentType,
        event.name,
        event.result?.isError ? 1 : 0,
        event.result ? 1 : 0,
      );
      if (event.subagent) {
        const sub = walk(rootId, event.subagent.session, event.subagent.subagentType ?? 'unknown');
        totals.input += sub.input;
        totals.output += sub.output;
        totals.subagents += 1 + sub.subagents;
      }
    }
  }
  for (const unlinked of session.unlinkedSubagents) {
    const sub = walk(rootId, unlinked.session, unlinked.subagentType ?? 'unlinked');
    totals.input += sub.input;
    totals.output += sub.output;
    totals.subagents += 1 + sub.subagents;
  }
  return totals;
}

for (const session of sessions) {
  const totals = walk(session.sessionId, session, null);
  insSession.run(
    session.sessionId,
    session.agent,
    session.events.length,
    session.warnings.length,
    totals.input,
    totals.output,
    totals.subagents,
  );
  for (const s of session.skillInvocations ?? []) insSkill.run(session.sessionId, s.name, s.source);
  for (const w of session.warnings) insWarning.run(session.sessionId, w.line ?? null, w.reason);
}
db.close();
console.log(`wrote ${sessions.length} Sessions to ${out}`);
