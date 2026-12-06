# HW5 Retrospective

Yike — Skill Scope (Project 3)

## How did the custom skill change my workflow? What became easier?

Before `/open-pr`, opening a pull request meant restating the same rules in every prompt: the
`type(scope): summary (#issue)` title, the five body sections from `docs/dev/workflow.md`, the AI
Disclosure, choosing `Closes` or `Part of`, and "show me the draft before you create anything".
For PR #23 in this homework I still wrote the body by hand. With the skill, the same result takes
one command: I type `/open-pr` and review a draft.

Three things became easier. First, the PR is consistent: the title is counted against the
72-character limit, and the body follows the current template because the skill reads it from
`workflow.md` at run time. Second, the Checks section is now true: the skill runs format, lint,
typecheck, unit tests with coverage and the audit, and reports the real results instead of
leaving a list for me to fill in from memory. Third, the review is focused. The skill leaves
`TODO` only for what Claude cannot know (how much was AI-generated, what I reviewed) and refuses
to create the PR until I fill them in, so the AI Disclosure is never invented.

Iterating on the skill taught me that real use finds problems a plan does not. v1 followed
`workflow.md` exactly ("PRs target `main`"), which looked right in review. The first real run
was on a branch cut from `hw5-Yike`, and comparing with `main` pulled in another issue's commit.
Claude worked around it, but only by improvising. v2 turns that improvisation into a rule: fetch
first, compare against `origin/<base>`, and stop when the commits do not all belong to the
issue.

I also confirmed the limit I wrote about in HW4: a skill is guidance, not enforcement. What
actually stopped `gh pr create` was the `ask` rule in `.claude/settings.json`, which overrode
auto mode and asked me to confirm. The skill and the permission rules work together; the rules
are the guarantee.

## What did MCP integration enable that wasn't possible before?

The `claude-code-docs` server let Claude Code ground its plans in the current Claude Code
documentation instead of its training data, and it took one command with no token. Before, I had
two options: trust the model's memory of a tool that changes almost weekly, or read the docs
myself and paste the relevant parts into the prompt.

The difference showed in the plans. Each one listed the doc sections it relied on, so in plan
review I could check every design decision against its source. Three decisions came straight
from the docs: `disable-model-invocation: true` for a skill with side effects; not using
`allowed-tools` for `gh pr create`, because that grant is temporary and the auto-mode classifier
can still block it; and, in v2, using a named `$base` argument because it expands to an empty
string when no value is given, while `$0` stays literal. I would not have known the last one, and
guessing wrong would have made "no base given" ambiguous.

## What would I build next?

- **A PreToolUse hook** that blocks reading `.env` files through `grep`, `sed` and similar
  commands. HW4 found that the permission deny rules only cover `Read` and a few `cat`-style
  commands.
- **A Stop hook** that runs `pnpm test:unit`, so a task cannot end with failing tests. This is
  the quality hook Project 3 requires.
- **A reviewer sub-agent** in `.claude/agents/` that reviews a PR with the C.L.E.A.R. framework
  and posts the review as a PR comment. With `/open-pr` as the writer, this gives the
  writer/reviewer pattern Project 3 asks for.
- **An `/add-feature` skill** for the other repeated prompt from HW4: which files may change, no
  commits, list open questions, show the plan and stop.
- **Playwright MCP**, once `apps/web` exists, for E2E tests and checking pages from Claude Code.

Before any of this goes to `main`, my partner and I need to agree on it. `workflow.md` still says
PRs always target `main`, which v2 now handles with its base argument.
