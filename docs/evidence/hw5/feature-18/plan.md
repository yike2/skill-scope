# Issue #18: plan

Total token usage of a Session, including its Subagents. Scope: `18-scope.md` (binding). Branch `feat/18-session-token-usage`.

## 1. Files

| File | Change |
| ---- | ------ |
| `packages/session-reader/src/usage.ts` | New. `sessionTokenUsage()`; `import type` from `./session.js` only |
| `packages/session-reader/src/usage.test.ts` | New. Hand-built Sessions, no fixtures |
| `packages/session-reader/src/index.ts` | Add `export { sessionTokenUsage } from './usage.js';` next to the two reader exports; `export type * from './session.js'` unchanged |
| `docs/tech/session-reader.md` | In-place edits listed in section 3 |

No change to `session.ts`, `package.json`, fixtures, glossary or PRD. No new dependencies.

## 2. Function

```ts
import type { Session, TokenUsage } from './session.js';

/** Summed usage of every response in the Session and its Subagent Sessions, at any depth. */
export function sessionTokenUsage(session: Session): TokenUsage;
```

Behaviour:

- Start from `{ input: 0, output: 0 }`.
- For each event in `session.events`: an `assistant` event with `usage` adds `usage.input` and `usage.output`; an `assistant` event without `usage` adds nothing; a `tool_call` event with `subagent` recurses into `subagent.session`; `user` events and `tool_call` events without `subagent` add nothing.
- Then recurse into each `session.unlinkedSubagents[i].session`.
- Cache fields: when a response's `usage.cacheRead` is defined, the total gets `cacheRead = (total.cacheRead ?? 0) + usage.cacheRead`; the same for `cacheWrite`. So a cache field is present (possibly `0`) once any response anywhere in the tree recorded it, summed over only the responses that have it, and absent when none did. The two fields are independent.
- No dedupe: the readers place each Subagent Session in exactly one spot (under its spawning call or in `unlinkedSubagents`), so walking the tree counts each once.
- No responses, or no response with `usage` → `{ input: 0, output: 0 }` (no cache keys).
- Agent-independent: reads only the `Session` shape.

Implementation shape (KISS): one exported function that creates the total and calls a private recursive `addSession(total, session)` which mutates the local accumulator. No visitor, no generic walk helper, no options.

## 3. Doc edits, `docs/tech/session-reader.md`

One line per paragraph, no hard wraps, edited in place.

a) Section 3 code block: after the `readAntigravitySession` declaration (line 169), add:

```ts

// Summed over the Session and all its Subagent Sessions
function sessionTokenUsage(session: Session): TokenUsage;
```

b) Section 3, line 287: replace `` - Both functions reject only when the main log cannot be read (1.7). Every other problem is a warning. `` with:

`` - Both reader functions reject only when the main log cannot be read (1.7). Every other problem is a warning. ``

c) Section 3, line 289: replace `` `index.ts` exports the two functions and the types. `readJsonl` is internal. `` with:

`` `index.ts` exports the two reader functions, `sessionTokenUsage` and the types. `readJsonl` is internal. ``

d) New subsection right after line 289 (end of section 3, before `## 4. Class Architecture`):

```md
### 3.1 Token Usage

`sessionTokenUsage(session)` returns the summed `TokenUsage` of every `AssistantEvent` in the Session and in all its Subagent Sessions, both those nested under a tool call and those in `unlinkedSubagents`, at any depth. Each Subagent Session sits in exactly one of those places, so each is counted once.

- Responses without `usage` are skipped. With no usage at all the result is `{ input: 0, output: 0 }`.
- `cacheRead` and `cacheWrite` are each present when at least one response recorded that field, summed over those responses, and absent otherwise.
- It reads only the `Session` shape, so it works the same for every agent. It does not compute cost or split usage by model.
```

e) Section 4.1 Modules table: insert a row after `antigravity.ts` (line 300):

`` | `usage.ts` | `sessionTokenUsage()`: summed token usage of a Session and its Subagents | ``

and change the `index.ts` row (line 301) to:

`` | `index.ts` | Exports both reader functions, `sessionTokenUsage()` and the types | ``

f) Section 4.2 layout: after `│   ├── antigravity.test.ts` (line 318) add:

```text
│   ├── usage.ts
│   ├── usage.test.ts
```

g) Section 5 table: add a row after the Antigravity row (line 342):

`` | Unit | `sessionTokenUsage`: Session with no responses; responses without usage skipped; user and tool call events add nothing; responses with input and output only summed; cache fields absent when never recorded, present as 0 when recorded as 0, summed over only the responses that have them; linked and unlinked Subagents each counted once; a Subagent without usage next to one with usage; nested Subagents, incl. a cache field recorded only at the deepest level | `packages/session-reader/src/usage.test.ts` | ``

The doc edits go in the `feat(...)` commit together with the code (the doc describes shipped behaviour).

## 4. Tests (`usage.test.ts`)

Small local builders (`session(events, unlinked?)`, `assistant(usage?)`, `user()`, `toolCall(subagent?)`) inside the test file; no shared helper module. Cases, from the scope:

1. Session with no events and no Subagents → `{ input: 0, output: 0 }`, no cache keys (`toEqual` plus `not.toHaveProperty('cacheRead')`).
2. Only responses without `usage` → `{ input: 0, output: 0 }`.
3. `user` events and `tool_call` events without a Subagent next to responses → only the responses count.
4. Responses with input/output only → summed, cache keys absent.
5. One response with `cacheRead: 0` → `cacheRead: 0` present, `cacheWrite` absent.
6. Mixed: one response with `cacheRead`, another without; `cacheWrite` on a different response → each summed over the responses that have it.
7. Linked Subagent (under a `tool_call`) and an unlinked Subagent → each added exactly once (distinct numbers so a double count is visible).
8. A Subagent with no usage next to one with usage.
9. Nested Subagents (Subagent inside a Subagent, via both a tool call and `unlinkedSubagents`) → all levels summed; cache field recorded only at the deepest level still appears in the total.

## 5. Commit sequence

1. `test(session-reader): token usage of a Session (#18)`: `usage.test.ts` only, red (import of `./usage.js` fails).
2. `feat(session-reader): total token usage of a Session (#18)`: `usage.ts`, `index.ts` export, `docs/tech/session-reader.md` edits. All checks green.
3. `refactor(session-reader): ... (#18)` only if code review asks for one.

Stage by name, `git diff --cached --stat` before each commit. Definition of Done: `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test:unit` (coverage ≥ 70%), `pnpm audit --audit-level high`.

## 6. Security checklist (`docs/dev/security.md`)

| Item | Applies | Note |
| ---- | ------- | ---- |
| No code path uploads raw Session content, code, tokens or model keys | Yes | Pure in-memory function, no I/O, no network. Returns only numbers |
| Server queries scoped by team | No | No server code |
| SQL parameterized; no shell interpolation | No | No SQL, no shell, no file paths |
| No secrets or Session content in logs, errors, tests or fixtures | Yes | Test Sessions are hand-built with placeholder text; the function logs and throws nothing |
| Hook changes idempotent and removable | No | No hooks |
| New or bumped dependencies pinned, two weeks old, audit clean | Yes (trivially) | No dependency change; `pnpm audit` still runs |

A10 (exceptional conditions): the function trusts the `Session` shape the readers produce; it adds no parsing and cannot fail on valid input.
