# /open-pr v2: choosable, fetched base branch (issue #21)

## Context
First real use of `/open-pr` v1 (PR #24) showed the base is hard-coded to `main`: the branch was cut
from `hw5-Yike`, so `main..HEAD` included #20's commits, the comparison used a stale local `main`,
and step 9 forced `--base main`. v2 adds an optional base argument, always fetches and compares
against `origin/<base>`, and stops when foreign-issue commits show the default base is wrong.

Only file changed: `.claude/skills/open-pr/SKILL.md`. No commit, no other files.

## Doc confirmation (claude-code-docs MCP)
Source: https://code.claude.com/docs/en/skills
- **Frontmatter reference** (`#frontmatter-reference`): `argument-hint` = "Hint shown during
  autocomplete to indicate expected arguments. Example: `[issue-number]`"; `arguments` = "Named
  positional arguments for `$name` substitution … Names map to argument positions in order."
- **Available string substitutions** (`#available-string-substitutions`): `$name` expands to the
  argument declared in `arguments`; `$0` / `$ARGUMENTS[0]` index form also exists.
- **Pass arguments to skills** (`#pass-arguments-to-skills`): "A named placeholder from the
  `arguments` frontmatter with no matching argument expands to an empty string" (an indexed one like
  `$0` stays literal). → Use the named form so "no base given" reads as empty, not `$0`.

## Edits to SKILL.md
1. **Frontmatter**: add
   ```yaml
   argument-hint: '[base]'
   arguments: [base]
   ```
   Description: replace nothing except mention "against an optional base branch (default main)".
2. **Intro**: "against `main`" → "against a base branch (`$base` if given, otherwise `main`)". Add a
   line: `Base argument (empty if none was given): "$base"`.
3. **New step 4 "Base"** (inserted after Issue; later steps renumbered 5–10):
   - Run `git fetch origin`. Always compare against `origin/<base>`, never a local branch.
   - If `$base` was given: use it; stop if `git rev-parse --verify origin/<base>` fails.
   - If not: base = `main`. Run `git log --oneline --no-merges origin/main..HEAD`. If any commit
     subject does not end in `(#N)`, stop: list those commits, run
     `git branch -r --contains <newest such commit>` and suggest the listed remote branches (minus
     `origin/HEAD` and this branch's own remote) as the base, then ask the user to choose and wait.
4. **Commits step**: `main..HEAD` → `origin/<base>..HEAD`, `main...HEAD` → `origin/<base>...HEAD`.
5. **Show and stop**: print `Base: <base>` as the first line of the draft, above the title.
6. **Create step**: `--base main` → `--base <base>`.
7. **Rules**: unchanged (fetch is read-only for the working tree; `git fetch` only updates
   remote-tracking refs, which is consistent with "never … create or edit files").

Everything else in v1 stays verbatim.

## Open questions
1. **Foreign-commit test**: I treat a commit as "issue ≠ N" when its subject does not end in
   `(#N)` (the commit format in workflow.md). Commits with no issue number at all (e.g. a stray
   fixup) also trigger the stop. OK, or only flag subjects with a *different* `(#M)`?
2. **Explicit base**: when the user passes a base, I skip the foreign-commit check (as the task
   specifies only for the default case). Should the check run for explicit bases too?
3. **Workflow doc**: `docs/dev/workflow.md` may say PRs always target `main`. Out of scope per the
   "edit only SKILL.md" constraint; flag for a separate change if it does.

## Verification
- Read the final SKILL.md diff (`git diff`) and confirm only that file changed; `pnpm format:check`
  (Prettier covers `.claude/`, so keep single-quoted YAML / wrapped lines at 100).
- Dry-run on this branch: `/open-pr` with no argument → expects fetch, `origin/main..HEAD`, and
  either a clean proceed or a stop listing foreign commits; `/open-pr hw5-Yike` → `Base: hw5-Yike`
  at the top of the draft. Stop at the draft; do not create a PR.
