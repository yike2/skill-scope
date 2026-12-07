# HW5 deliverables

- **Repository and branch:** [yike2/skill-scope, branch `hw-5-min`](https://github.com/yike2/skill-scope/tree/hw-5-min)
- **Custom skill with v1 → v2 iteration**
  - Skill (v2): [`.claude/skills/feature/SKILL.md`](../../../.claude/skills/feature/SKILL.md), started with `/feature <issue#>` or loaded by Claude from its description
  - v1: [`SKILL.md` at commit `d3f1bd8`](https://github.com/yike2/skill-scope/blob/d3f1bd8cc4e45553b7c347ed787cf0c5c7deae65/.claude/skills/feature/SKILL.md); the v1 → v2 change: [commit `4af0485`](https://github.com/yike2/skill-scope/commit/4af04853a6c09021cb968f2e1c45490188272a90); what changed and why: [`skill-iteration.md`](skill-iteration.md)
  - Run 1 (#18, v1): [annotated session log](feature-18/session-log.md), [findings](feature-18/run-notes.md), [step outputs](feature-18/)
  - Run 2 (#19, v2): [annotated session log](feature-19/session-log.md), [findings and v1 comparison](feature-19/run-notes.md), [step outputs](feature-19/)
  - Skill loading in a fresh Session, from its description and as `/feature 19`: [`logs/README.md`](logs/README.md)
- **MCP integration**
  - Configuration: [`.mcp.json`](../../../.mcp.json) (project scope, `fixtures-db` SQLite server)
  - Setup, vetting and reproduction: [`mcp/README.md`](mcp/README.md)
  - Demo: [prompt](mcp/demo-prompt.md), [session log](mcp/demo-session.jsonl), [result](mcp/demo-result.md)
- **Session logs:** [`logs/`](logs/README.md): the fresh Sessions of runs 1 and 2 with every subagent's Session, the MCP demo Session, and the skill-loading Sessions
- **Retrospective:** [`retrospective.md`](retrospective.md)
