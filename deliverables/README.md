# Deliverables

- Repository: https://github.com/yike2/skill-scope (Claude Code setup: see the README's "Claude Code setup" section)
- Production app: https://skill-scope.94.72.126.118.sslip.io
- CI/CD: https://github.com/yike2/skill-scope/actions
- Blog post: https://dev.to/yikeli/grading-claude-code-skills-from-real-sessions-how-we-built-skill-scope-with-claude-code-2bd5
- Demo video (8 min): https://drive.google.com/file/d/1xbegy5zIg-ki0KM7rh7Awfn9-LI9TziW/view
- Individual reflection (yike2): [reflection-yike2.md](reflection-yike2.md)
- Individual reflection (Pha-e-thon): [reflection-pha-e-thon.md](reflection-pha-e-thon.md)
- Sprint planning and retrospectives: [docs/sprints/](../docs/sprints/)
- Project board (issues by sprint and status): https://github.com/users/Pha-e-thon/projects/3
- Async standups: [GitHub Discussions](https://github.com/yike2/skill-scope/discussions)

## Demo account

The demo account shows an example of the grading results on the web page. Log in at https://skill-scope.94.72.126.118.sslip.io/login:

- Email: `demo@skill-scope.dev`
- Password: `SkillScope-Demo-2026`

It holds example Evaluation Results from three machines (and one revoked one) over several days. The account is shared and public: do not connect your own machine to it or upload your own results.

## Claude Code evidence

- Session logs: [evidence/](evidence/)
- Auto-memory: [evidence/auto-memory/](evidence/auto-memory/), a feedback memory Claude Code saved after it proposed commit titles over our 72-character limit (copied from `~/.claude/projects/<project>/memory/`)
- Skill iterated from v1 to v2: [history of the web-design skill](https://github.com/yike2/skill-scope/commits/main/.claude/skills/web-design)
- Parallel worktrees: the WebSocket server (#88) and the runtime daemon (#89) were built at the same time in two worktrees (PRs #99 and #100)
- Writer/reviewer with C.L.E.A.R. and AI disclosure: every pull request, for example #99 and #122
- Claude Code usage evidence (Subagents, Skills, MCP): [claude-code-usage.md](claude-code-usage.md)
