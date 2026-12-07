# Scope: #19 list local Claude Code Session logs

## Decisions

1. Signature: `listClaudeCodeSessions(projectsDir = join(homedir(), '.claude', 'projects')): Promise<{ paths: string[]; warnings: Warning[] }>` in `packages/session-reader/src/claude-code.ts`, exported from `index.ts`. Reuses the existing `Warning` type, with no `line`.
2. A project folder that cannot be read is skipped with the fixed warning `{ reason: 'cannot read project folder' }`: no folder name (the slug shows the user's working directory) and no error code.
3. Missing projects folder (ENOENT) gives `{ paths: [], warnings: [] }`. Any other error reading the projects folder (EACCES, it is a file, ...) rejects with `cannot read projects folder ${projectsDir}: ${errorCode(error)}`, reusing `errorCode`.
4. Use `readdir(..., { withFileTypes: true })`. A project is an entry where `isDirectory()` is true; anything else directly in the projects folder is ignored. A main Session log is an entry inside a project where `isFile()` is true and the name ends in `.jsonl`; no UUID check. Symlinks are ignored (Dirent behaviour, no `stat`).
5. Paths are `join(projectsDir, project, name)`, sorted with plain `.sort()`. No `resolve()`.
6. Docs: update `docs/tech/session-reader.md` in place only: 1.1 (reader now lists main Session logs; keep "skip Sessions from before installation (CLI / daemon)" in Does not), 1.7 (rows for the three cases), 3 (signature), 4.1 (`claude-code.ts` and `index.ts` rows), 5 (listing cases in the Claude Code unit row), 1.2 only if it reads naturally. No GLOSSARY or PRD changes.
7. Tests build temp folders with `mkdtemp` in `claude-code.test.ts` (existing helper); `chmod` for the unreadable project folder, as existing tests do. No new committed fixtures.

## Out of scope

- Filtering Sessions from before installation and unfinished Sessions (rest of #16)
- Antigravity
- Parsing a Session (#8)
- Recursing deeper than `<project>/*.jsonl`, following symlinks, UUID validation of file names
