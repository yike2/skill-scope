# Plan: `/open-pr` skill (issue #21)

## Context
Issue #21 asks for a project skill that turns the current branch into a PR following
`docs/dev/workflow.md`, so the PR instructions stop being retyped in every prompt. Acceptance
criteria (from `gh issue view 21`): skill at `.claude/skills/open-pr/SKILL.md` with `name` +
`description`; title `type(scope): summary (#issue)` ≤ 72 chars; body with Summary / Commits /
Checks / Out of scope / AI Disclosure ending in `Closes #N` / `Part of #N`; draft shown and
approved before `gh pr create`. (The "used on 2 real tasks" and "v2" criteria are later work,
not this change.)

## Docs used (claude-code-docs MCP server)
- `/en/skills` → *Frontmatter reference*: all fields optional, `description` recommended;
  `name` defaults to the directory name; `disable-model-invocation: true` = "Claude can't invoke
  the skill on its own. Use this for workflows with side effects … like `/commit`, `/deploy`";
  `allowed-tools` pre-approves tools only for the invoking turn; `argument-hint`, `arguments`.
- `/en/skills` → *Pass arguments to skills* / *Available string substitutions*: `$ARGUMENTS`,
  `$0`/`$ARGUMENTS[N]`, named `$name`; if no placeholder, args are appended as `ARGUMENTS: …`.
- `/en/skills` → *Inject dynamic context*: `` !`cmd` `` runs before the prompt is sent.
- `/en/glossary#skill` and `/en/large-codebases`: project skills live at
  `.claude/skills/<name>/SKILL.md` and are invoked as `/<name>`.
- `/en/claude-directory#frontmatter-fields-by-file`: field list for `skills/<name>/SKILL.md`.

## File to create (only this one)
`.claude/skills/open-pr/SKILL.md`

### Frontmatter
```yaml
---
name: open-pr
description: Draft a pull request for the current branch following docs/dev/workflow.md (title, body sections, AI Disclosure, Closes/Part of), show it, and run gh pr create only after the user approves.
disable-model-invocation: true
---
```
- `disable-model-invocation: true`: creating a PR is an outward-facing side effect; only the
  user starts it with `/open-pr`.
- No `allowed-tools`: the read-only commands it needs (`git branch --show-current`, `git log *`,
  `git diff *`, `gh issue view *`, `gh pr view *`) are already allowed in
  `.claude/settings.json`, and `gh pr create *` stays in `ask`, giving a second approval gate.
- No arguments (YAGNI); base branch is always `main` per workflow.md.

### Body (English, plain numbered steps)
1. **Branch**: `git branch --show-current`. Stop if on `main` or the name doesn't match
   `<type>/<issue#>-<slug>`; extract `type` and issue number `N`.
2. **Existing PR**: `gh pr view` — if a PR already exists for the branch, report its URL and stop.
3. **Issue**: `gh issue view N`; note title and acceptance criteria.
4. **Commits**: `git log --oneline main..HEAD` (and `git diff --stat main...HEAD` for the
   summary). Stop if there are none. Check the branch is pushed and up to date with its
   upstream (`git status -sb`); if not, stop and ask the user to push (see Q1).
5. **Title**: `type(scope): summary (#N)`; `type` from the branch (one of feat, fix, docs, test,
   refactor, chore, ci), `scope` from the commits (e.g. `claude`, `core`), exactly one issue
   number, ≤ 72 chars (count it; shorten the summary if needed).
6. **Body**: the exact template from `docs/dev/workflow.md` (read it at run time rather than
   copying it, so the skill follows the doc if it changes):
   - Summary: what changed and why, tied to the issue.
   - Commits: one line per commit from step 4.
   - Checks: per Q2.
   - Out of scope: what the branch deliberately doesn't do, incl. unchecked acceptance criteria.
   - AI Disclosure: Tool = Claude Code + current model; % and Human review per Q3.
   - Last line `Closes #N` if the commits meet all acceptance criteria, else `Part of #N`; say
     which and why.
   - Append the PR attribution line from the system reminder.
7. **Show and stop**: print the full title and body; ask for approval or edits; do nothing else
   until the user explicitly approves. Re-show after edits.
8. **Create**: only after approval, `gh pr create --base main --title "…" --body "$(cat <<'EOF' … EOF)"`
   (heredoc, no temp file). Report the PR URL.

### Rules section
- Never commit, merge, push with `--force`, rebase, or edit/create files.
- Never put secrets, tokens, model keys, `.env` content, raw Session content or full diffs in
  the PR body; summarise instead.
- Write everything in English; use GLOSSARY.md terms.

## Open questions
1. **Unpushed branch**: should the skill stop and ask the user to push (recommended; keeps it
   read-only until `gh pr create`), or run a plain `git push -u origin <branch>` after approval?
2. **Checks section**: should the skill run `pnpm format:check / lint / typecheck / test:unit /
   audit` and report real results (recommended: the body must be truthful; all are allowed in
   settings), or leave the list for the user to fill?
3. **AI Disclosure %** and **Human review**: leave as `TODO` placeholders the user fills in at
   the approval step (recommended), or have Claude estimate?
4. Is the PR attribution line wanted in addition to the AI Disclosure section?

## Verification
- Read the file back; confirm frontmatter starts on line 1 and parses (only `name`,
  `description`, `disable-model-invocation`).
- `pnpm format:check` (Prettier also covers `.claude/`) — fix formatting if it fails.
- `git status` shows only the new file; nothing committed.
- Manual dry run (by the user): type `/open-pr` on this branch, check it stops at the draft.
