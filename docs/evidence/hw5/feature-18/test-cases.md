# Issue #18: test case list for `packages/session-reader/src/usage.test.ts`

Function under test: `sessionTokenUsage(session: Session): TokenUsage`. All Sessions are hand-built in the test file with the local builders from the plan (`session(events, unlinked?)`, `assistant(usage?)`, `user()`, `toolCall(subagent?)`); no fixtures. Placeholder text only, no real Session content.

Notation: `A{i,o}` is an `assistant` event with `usage: { input: i, output: o }`; extra cache fields are written inside the braces (`A{7,3,cacheRead:0}`). `A{}` is an `assistant` event without `usage`. `U` is a `user` event, `T` a `tool_call` event without `subagent`, `T(X)` a `tool_call` event whose `subagent.session` is Session X. `unlinked: [X]` puts Session X in `unlinkedSubagents`.

"Absent" means the key is not on the result object at all, checked with `not.toHaveProperty('cacheRead')` / `not.toHaveProperty('cacheWrite')` next to `toEqual`.

Entries marked **[filtered]** contain items that must add nothing to the total (responses without `usage`, `user` events, `tool_call` events without a Subagent, Subagent Sessions with no usage).

| Id | Description | Input | Expected `TokenUsage` |
| -- | ----------- | ----- | --------------------- |
| TU-01 | A Session with no responses and no Subagents returns zero input and output and no cache keys | `session([])`, `unlinkedSubagents: []` | `{ input: 0, output: 0 }`; `cacheRead` and `cacheWrite` absent |
| TU-02 | **[filtered]** Responses without `usage` are skipped | `session([A{}, A{}])` | `{ input: 0, output: 0 }`; `cacheRead` and `cacheWrite` absent |
| TU-03 | **[filtered]** `user` events and `tool_call` events without a Subagent add nothing; only the responses count | `session([U, A{10,2}, T, U, A{5,1}])` (one `T` carries a `result`, one `U` has `meta: true`) | `{ input: 15, output: 3 }`; `cacheRead` and `cacheWrite` absent |
| TU-04 | Responses with input and output only are summed and the cache fields stay absent when no response recorded them | `session([A{1,2}, A{30,40}])` | `{ input: 31, output: 42 }`; `cacheRead` and `cacheWrite` absent |
| TU-05 | Cache fields recorded as 0 are present as 0: `cacheRead: 0` on one response and `cacheWrite: 0` on another both show up in the total | `session([A{7,3,cacheRead:0}, A{1,1,cacheWrite:0}])` | `{ input: 8, output: 4, cacheRead: 0, cacheWrite: 0 }` |
| TU-06 | Mixed cache fields: each is summed over only the responses that recorded it, independently of the other | `session([A{10,1,cacheRead:100}, A{20,2}, A{30,3,cacheRead:5,cacheWrite:50}])` | `{ input: 60, output: 6, cacheRead: 105, cacheWrite: 50 }` |
| TU-07 | A linked Subagent (under a tool call) and an unlinked Subagent are each counted exactly once (distinct magnitudes make a double count visible) | Main: `session([A{1,2}, T(L)], unlinked: [N])`; L: `session([A{10,20}])`; N: `session([A{100,200}])` | `{ input: 111, output: 222 }`; `cacheRead` and `cacheWrite` absent |
| TU-08 | **[filtered]** A Subagent with no usage next to one with usage: the empty ones add nothing | Main: `session([A{1,2}, T(E1), T(L)], unlinked: [E2])`; E1: `session([U, A{}])`; L: `session([A{10,20}])`; E2: `session([])` | `{ input: 11, output: 22 }`; `cacheRead` and `cacheWrite` absent |
| TU-09 | Nested Subagents at any depth, through both tool calls and `unlinkedSubagents`, are all summed; a cache field recorded only at the deepest level still appears in the total | Main: `session([A{1,2}, T(SA)], unlinked: [SD])`; SA: `session([A{10,20}], unlinked: [SB])`; SB: `session([A{100,200}, T(SC)])`; SC: `session([A{1000,2000,cacheRead:9}])`; SD: `session([T(SE)])`; SE: `session([A{10000,20000}])` | `{ input: 11111, output: 22222, cacheRead: 9 }`; `cacheWrite` absent |

Case count: 9. Filtered-item cases: TU-02, TU-03, TU-08 (TU-01, TU-04 and TU-07 also check that unrecorded cache fields are left out of the result).
