---
name: open-pr
description: Draft a pull request for the current branch against an optional base branch (default main) following docs/dev/workflow.md (title, body sections, AI Disclosure, Closes/Part of), show it, and run gh pr create only after the user approves.
argument-hint: '[base]'
arguments: [base]
disable-model-invocation: true
---

# Open a pull request

Turn the current branch into a pull request against a base branch (`$base` if given, otherwise
`main`) that follows `docs/dev/workflow.md`. Stay read-only until the user approves the draft; the
only command that changes anything is the final `gh pr create`.

Base argument (empty if none was given): "$base"

## Steps

1. **Branch.** Run `git branch --show-current`. Stop if the branch is `main` or the name does not
   match `<type>/<issue#>-<slug>` (e.g. `feat/21-open-pr-skill`). Take `type` and the issue
   number `N` from the name.
2. **Existing PR.** Run `gh pr view`. If it shows a PR for this branch, report its URL and stop.
   A non-zero exit ("no pull requests found") is the normal case: continue.
3. **Issue.** Run `gh issue view N`. Note the issue title and its acceptance criteria.
4. **Base.** Run `git fetch origin`. Always compare against `origin/<base>`, never a local branch.
   - `<base>` is the base argument if given, otherwise `main`. Stop if
     `git rev-parse --verify origin/<base>` fails.
   - Run `git log --oneline --no-merges origin/<base>..HEAD`. If any commit subject does not end
     in `(#N)` (including commits with no issue number), stop: list those commits, run
     `git branch -r --contains <newest such commit>`, suggest the listed remote branches (except
     `origin/HEAD` and this branch's own remote) as the base, ask the user to choose, and wait.
     Repeat this step with the chosen base.
5. **Commits.** Run `git log --oneline origin/<base>..HEAD` and
   `git diff --stat origin/<base>...HEAD`. Stop if there are no commits. Run `git status -sb`:
   if the branch has no upstream or is ahead of it, stop and ask the user to push the branch,
   then wait.
6. **Checks.** Run each of these and record whether it passed (and the coverage numbers from
   `pnpm test:unit`):
   - `pnpm format:check`
   - `pnpm lint`
   - `pnpm typecheck`
   - `pnpm test:unit`
   - `pnpm audit --audit-level high`

   Report real results only; if one fails, say so in the draft and point it out to the user.

7. **Title.** Format `type(scope): summary (#N)`:
   - `type` from the branch: one of `feat`, `fix`, `docs`, `test`, `refactor`, `chore`, `ci`.
   - `scope` from the commits, e.g. `repo`, `claude`, `core`, `session-reader`, `grader`.
   - Exactly one issue number. At most 72 characters: count them and shorten the summary if
     needed.
8. **Body.** Read the PR template in `docs/dev/workflow.md` (section "Pull requests") and use its
   sections in order:
   - **Summary**: what changed and why, tied to the issue.
   - **Commits**: one line per commit from step 5.
   - **Checks**: the results from step 6, plus whether the security checklist in
     `docs/dev/security.md` was reviewed (ask the user if unknown; leave `TODO`).
   - **Out of scope**: what the branch deliberately does not do, including any acceptance
     criteria it leaves unchecked.
   - **AI Disclosure**: `Tool: Claude Code (<current model>)`; `Approx. % AI-generated: TODO`;
     `Human review: TODO`. The user fills in the TODOs.
   - Last line: `Closes #N` if the commits meet every acceptance criterion, otherwise
     `Part of #N`. Say which you chose and why.
9. **Show and stop.** Print `Base: <base>` as the first line, then the full title and body. Ask
   the user to approve or edit, and to fill in every `TODO`. Do nothing else until the user
   explicitly approves. After any edit, show the full draft again.
10. **Create.** Only after approval, and only if the body contains no `TODO`, run:

    ```sh
    gh pr create --base <base> --title "<title>" --body "$(cat <<'EOF'
    <body>
    EOF
    )"
    ```

    Report the PR URL.

## Rules

- Never commit, merge, rebase, push with `--force`, or create or edit files.
- Never run `gh pr create` before the user approves the draft or while the body contains `TODO`.
- Never put secrets, tokens, model keys, `.env` content, raw Session content or full diffs in the
  PR body; summarise instead.
- Write everything in English and use the terms in `GLOSSARY.md`.
