# HW5: Custom Skill + MCP Integration — deliverables index

Individual HW5 work by Yike, built on the Skill Scope (Project 3) repository. Everything lives on
the [`hw5-Yike`](https://github.com/yike2/skill-scope/tree/hw5-Yike) branch and is deliberately
not merged into `main`, so it does not change the shared project until the team decides to adopt
it.

| Deliverable | Where |
| --- | --- |
| Custom skill (`/open-pr`) | [`.claude/skills/open-pr/SKILL.md`](../../../.claude/skills/open-pr/SKILL.md) |
| Skill v1 | commit [`1661993`](https://github.com/yike2/skill-scope/commit/1661993) |
| Skill v2 | commit [`8e4a9cc`](https://github.com/yike2/skill-scope/commit/8e4a9cc) |
| v1 → v2: what changed and why | [`hw5-05-skill-v1-to-v2.md`](hw5-05-skill-v1-to-v2.md), [PR #24 comment](https://github.com/yike2/skill-scope/pull/24#issuecomment-7463923898) |
| Real task 1 (v1) | [PR #24](https://github.com/yike2/skill-scope/pull/24), log `hw5-02-open-pr-v1-task1.txt` |
| Real task 2 (v2) | the PR for issue #22, log `hw5-04-open-pr-v2-task2.txt` |
| MCP configuration | [`.mcp.json`](../../../.mcp.json), added in [PR #23](https://github.com/yike2/skill-scope/pull/23) |
| MCP setup and reproduction | [`hw5-06-mcp-setup.md`](hw5-06-mcp-setup.md) |
| MCP used in a real task | logs `hw5-01-mcp-docs-and-skill-v1.txt` and `hw5-03-open-pr-v2.txt` |
| Retrospective | [`hw5-07-retrospective.md`](hw5-07-retrospective.md) |

Issues: [#20](https://github.com/yike2/skill-scope/issues/20) (MCP),
[#21](https://github.com/yike2/skill-scope/issues/21) (skill),
[#22](https://github.com/yike2/skill-scope/issues/22) (evidence and retrospective), all labelled
`hw5-Yike`.

## Evidence files

| File | What it shows |
| --- | --- |
| `hw5-01-a-mcp-approval.png` | Claude Code asks to approve the project-scoped server from `.mcp.json` |
| `hw5-01-c-mcp-tools.png` | `/mcp`: the two read-only tools of `claude-code-docs` |
| `hw5-01-mcp-docs-and-skill-v1.txt` | Session log: v1 planned with `claude-code-docs` MCP queries, then written |
| `hw5-01-skill-v1-plan.md` | The v1 plan, citing the doc pages found through MCP |
| `hw5-01-d-skill-v1-plan.png` | Plan approval step for v1 |
| `hw5-02-a-skill-invoked.png` | `/open-pr` listed as a project skill and invoked |
| `hw5-02-b-v1-draft.png` | v1 draft: the base branch problem |
| `hw5-02-c-v1-finding.png` | v1 reports its own limitation, which became the v2 requirement |
| `hw5-02-open-pr-v1-task1.txt` | Session log: real task 1, v1 opens PR #24 |
| `hw5-03-a-v2-mcp-query.png` | v2 planning: MCP query for `argument-hint`, `arguments` and `$name` |
| `hw5-03-b-v2-plan.png` | v2 plan written |
| `hw5-03-skill-v2-plan.md` | The v2 plan, citing the doc sections found through MCP |
| `hw5-03-open-pr-v2.txt` | Session log: v2 planned and written |
| `hw5-04-open-pr-v2-task2.txt` | Session log: real task 2, v2 opens the PR for #22 |

## AI disclosure

- Skill and MCP work: Claude Code (Claude Opus 5.5) in plan mode; every plan and diff reviewed by
  hand before approval or commit.
- These evidence documents: first drafts by Claude (chat), reviewed and edited by me.
