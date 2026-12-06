# MCP: Claude Code docs server — setup and reproduction

## What it is

`claude-code-docs` is the hosted Claude Code documentation MCP server
(`https://code.claude.com/docs/mcp`). It exposes two read-only tools: **Search documentation** and
**Query documentation filesystem** (`hw5-01-c-mcp-tools.png`). It needs no account, token or
local install.

Note: this is not the "claude.ai Claude Docs" connector that may also appear in `/mcp` (a
document-editing connector from a claude.ai account). Prompts name `claude-code-docs` explicitly so
Claude uses the right one.

## How it was added

From the repo root, in a normal shell (not inside Claude Code):

```sh
claude mcp add --scope project --transport http claude-code-docs https://code.claude.com/docs/mcp
pnpm exec prettier --write .mcp.json   # the generated file has no trailing newline; format:check would fail
```

`--scope project` writes `.mcp.json` at the repo root, so the configuration is shared through git.
The committed file contains only the server type and URL, no secrets:

```json
{
  "mcpServers": {
    "claude-code-docs": {
      "type": "http",
      "url": "https://code.claude.com/docs/mcp"
    }
  }
}
```

## How to reproduce

1. Clone the repo and check out `hw5-Yike`.
2. Run `claude` in the repo root.
3. Claude Code shows "New MCP server found in this project: claude-code-docs"
   (`hw5-01-a-mcp-approval.png`). Choose **Use this MCP server**. Avoid "Use this and all future
   MCP servers in this project": it would also approve any server someone adds to `.mcp.json`
   later.
4. Run `/mcp`. `claude-code-docs` should show a check mark and 2 tools.

To undo: `claude mcp remove claude-code-docs --scope project`. To be asked again about project
servers: `claude mcp reset-project-choices`.

## What it enabled

Both skill versions were planned against the current docs instead of the model's memory. Claude
Code changes quickly (the session ran on v2.1.337), so remembered details can be out of date. The
plans cite the doc sections they used, so I could check each design decision against its source
during plan review. Examples that ended up in the skill:

- `disable-model-invocation: true` is the documented choice for workflows with side effects.
- `allowed-tools` only pre-approves tools for the turn that invokes the skill, and the auto-mode
  classifier can still block listed commands. I therefore kept `gh pr create` under the `ask`
  permission rule instead of granting it in the skill.
- A named argument (`$base`) with no value expands to an empty string; an indexed one (`$0`)
  stays literal. This decided the v2 argument design.
