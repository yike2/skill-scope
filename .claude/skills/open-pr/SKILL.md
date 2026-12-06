---
name: open-pr
description: Draft a pull request for the current branch following docs/dev/workflow.md (title, body sections, AI Disclosure, Closes/Part of), show it, and run gh pr create only after the user approves.
disable-model-invocation: true
---

# Open a pull request

Turn the current branch into a pull request against `main` that follows `docs/dev/workflow.md`.
Stay read-only until the user approves the draft; the only command that changes anything is the
final `gh pr create`.

## Steps

1. **Branch.** Run `git branch --show-current`. Stop if the branch is `main` or the name does not
   match `<type>/<issue#>-<slug>` (e.g. `feat/21-open-pr-skill`). Take `type` and the issue
   number `N` from the name.
2. **Existing PR.** Run `gh pr view`. If it shows a PR for this branch, report its URL and stop.
   A non-zero exit ("no pull requests found") is the normal case: continue.
3. **Issue.** Run `gh issue view N`. Note the issue title and its acceptance criteria.
4. **Commits.** Run `git log --oneline main..HEAD` and `git diff --stat main...HEAD`. Stop if
   there are no commits. Run `git status -sb`: if the branch has no upstream or is ahead of it,
   stop and ask the user to push the branch, then wait.
5. **Checks.** Run each of these and record whether it passed (and the coverage numbers from
   `pnpm test:unit`):
   - `pnpm format:check`
   - `pnpm lint`
   - `pnpm typecheck`
   - `pnpm test:unit`
   - `pnpm audit --audit-level high`

   Report real results only; if one fails, say so in the draft and point it out to the user.

6. **Title.** Format `type(scope): summary (#N)`:
   - `type` from the branch: one of `feat`, `fix`, `docs`, `test`, `refactor`, `chore`, `ci`.
   - `scope` from the commits, e.g. `repo`, `claude`, `core`, `session-reader`, `grader`.
   - Exactly one issue number. At most 72 characters: count them and shorten the summary if
     needed.
7. **Body.** Read the PR template in `docs/dev/workflow.md` (section "Pull requests") and use its
   sections in order:
   - **Summary**: what changed and why, tied to the issue.
   - **Commits**: one line per commit from step 4.
   - **Checks**: the results from step 5, plus whether the security checklist in
     `docs/dev/security.md` was reviewed (ask the user if unknown; leave `TODO`).
   - **Out of scope**: what the branch deliberately does not do, including any acceptance
     criteria it leaves unchecked.
   - **AI Disclosure**: `Tool: Claude Code (<current model>)`; `Approx. % AI-generated: TODO`;
     `Human review: TODO`. The user fills in the TODOs.
   - Last line: `Closes #N` if the commits meet every acceptance criterion, otherwise
     `Part of #N`. Say which you chose and why.
8. **Show and stop.** Print the full title and body. Ask the user to approve or edit, and to fill
   in every `TODO`. Do nothing else until the user explicitly approves. After any edit, show the
   full draft again.
9. **Create.** Only after approval, and only if the body contains no `TODO`, run:

   ```sh
   gh pr create --base main --title "<title>" --body "$(cat <<'EOF'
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
