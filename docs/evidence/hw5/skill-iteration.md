# /feature skill: v1 → v2

The skill is `.claude/skills/feature/SKILL.md`.

- **v1:** [`SKILL.md` at `d3f1bd8`](https://github.com/yike2/skill-scope/blob/d3f1bd8cc4e45553b7c347ed787cf0c5c7deae65/.claude/skills/feature/SKILL.md)
- **v2:** [`SKILL.md` on `hw-5-min`](../../../.claude/skills/feature/SKILL.md)
- **The change:** [commit `4af0485`](https://github.com/yike2/skill-scope/commit/4af04853a6c09021cb968f2e1c45490188272a90), or `git diff d3f1bd8 4af0485 -- .claude/skills/feature/SKILL.md .gitignore`

v1 moved the Feature workflow out of `docs/dev/workflow.md` into the skill, so the skill is the only source for the workflow, branch names, commits, staging, PRs and merging, and Claude can load it by itself from its description. v2 changes only what run 1 ([`feature-18/run-notes.md`](feature-18/run-notes.md)) showed to be wrong or missing. Line references point into [`logs/run1/session.jsonl`](logs/run1/session.jsonl).

| Problem in run 1 | Evidence | v2 change |
| --- | --- | --- |
| O3 no place for step outputs | L27: the scope went to the Session's own scratchpad under `/tmp` | Step outputs go in `.feature/<issue#>/` (git-ignored): `scope.md`, `plan.md`, `test-cases.md` |
| O4 Explore has no output | L27: the parent wrote the scope file without being asked | Explore ends when no open question is left and writes the decisions and what is out of scope to `scope.md` |
| O9 plan missed a doc edit | L76, L84: the code reviewer found a doc table missing from the plan; it was left out | The plan includes every doc that must change, section by section |
| O7 red = "module not found" | L66, L71: the test commit has no `usage.ts`, so typecheck fails and no assertion runs | The test author adds a stub with the planned signature that throws `not implemented`; red means every new test fails and none for another reason (import, syntax, helper); the stub goes into the `test(...)` commit |
| N1 step 5 approval vs the owner's preference | L64, L84: the parent skipped the approval because the owner's saved preference says to go straight to tests | Step 5 ends when the review is clean; the user approval node before step 6 is removed from the diagram |

Not changed, because run 1 did not show a problem there: who re-runs the Definition of Done checks (the parent did, L78–L80), whether reviewers re-check after fixes (they did, L39–L42, L59–L62), and the size of the test case list (9 cases).

Run 2 ([`feature-19/run-notes.md`](feature-19/run-notes.md)) uses v2 and checks each change.
