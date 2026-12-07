# Issue #18 — settled scope (Explore step, approved by the owner)

- `sessionTokenUsage(session: Session): TokenUsage` in new `packages/session-reader/src/usage.ts`; `import type` only, no runtime deps. Re-exported as a value from `packages/session-reader/src/index.ts` next to the two reader functions; `export type * from './session.js'` stays.
- Plain recursive function (no visitor / generic walk helper): sums `AssistantEvent.usage` in `events`, recurses into every `ToolCallEvent.subagent.session` and every `unlinkedSubagents[].session`, at any depth.
- No dedupe: the readers put each Subagent Session in exactly one place, so the tree walk counts each once.
- `cacheRead` / `cacheWrite` present (even as 0) when at least one response anywhere in the tree recorded the field, summed over the responses that have it; absent otherwise. No responses or none with usage → `{ input: 0, output: 0 }`.
- Out of scope: cost, per-model split.
- Docs: edit `docs/tech/session-reader.md` in place — section 3 line "`index.ts` exports the two functions and the types", 4.1 Modules table (`usage.ts` row, `index.ts` row), 4.2 layout (`usage.ts`, `usage.test.ts`), section 5 test row, and a short new section on the function. One line per paragraph, no hard wraps. No glossary or PRD change.
- Tests: `packages/session-reader/src/usage.test.ts`, hand-built Sessions, no new fixtures. Cases: no responses; responses without usage; user/tool_call events add nothing; cache fields absent; `cacheRead: 0` present; mixed (one response has cacheRead, another not); linked and unlinked Subagent each counted exactly once; a Subagent with no usage next to one with usage; nested Subagents.
