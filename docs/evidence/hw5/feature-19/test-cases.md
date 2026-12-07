# Test cases: #19 list local Claude Code Session logs

All cases go in a new `describe('listClaudeCodeSessions')` block in `packages/session-reader/src/claude-code.test.ts`. Each builds its folders under the existing `tempDir('session-reader-list-')` helper; CC-81 to CC-84 pass that folder as `projectsDir`, and no case touches the real `~/.claude/projects`. File contents are one placeholder line. Each case asserts the whole result with `toEqual({ paths, warnings })` (CC-83 asserts the rejection), with expected paths built by `join(...)` in sorted order.

## CC-81 returns only main Session logs, sorted, from every project

- Setup: projects folder `p`. Create the projects in the order `proj-c`, `proj-a`, `proj-b`, and the logs inside each project in the order listed:
  - `p/proj-c/s2.jsonl`, `p/proj-c/s1.jsonl` (main Session logs)
  - `p/proj-a/s3.jsonl`, `p/proj-a/s1.jsonl`, `p/proj-a/s4.jsonl`, `p/proj-a/s2.jsonl` (main Session logs)
  - `p/proj-b/s1.jsonl` (main Session log)
  - `p/proj-b/s1/subagents/agent-x.jsonl` and `p/proj-b/s1/subagents/agent-x.meta.json` (Subagent log and its meta, filtered out)
  - `p/proj-b/s1/tool-results/r.txt` (filtered out)
  - `p/proj-b/notes.txt` and `p/proj-b/s1.meta.json` (non-`.jsonl` files, filtered out)
  - `p/proj-b/dir.jsonl/` (folder named `*.jsonl`, filtered out)
  - `p/proj-b/link.jsonl`, a symlink to `p/proj-a/s1.jsonl` (filtered out)
  - `p/proj-link`, a symlink to the `p/proj-a` folder (filtered out; `proj-a` logs must not appear twice)
  - `p/stray.jsonl` (file directly in the projects folder, filtered out)
  - `p/proj-empty/` (empty project folder, contributes nothing)
- Expected: `{ paths: [proj-a/s1, proj-a/s2, proj-a/s3, proj-a/s4, proj-b/s1, proj-c/s1, proj-c/s2 (each joined under p with .jsonl)], warnings: [] }`.
- Note: the sort check relies on at least 4 logs in one project and logs in at least 3 projects, created in mixed order; `readdir` order is not guaranteed (hash order on ext4, newest first on tmpfs), so with fewer entries the test could pass without `.sort()`. Keep these counts.

## CC-82 gives an empty result for a missing projects folder

- Setup: `projectsDir` is a path inside the temp dir that does not exist.
- Expected: resolves to `{ paths: [], warnings: [] }`.

## CC-83 rejects when the projects folder cannot be read

- Setup: `projectsDir` is a regular file `file` inside the temp dir.
- Expected: `rejects.toThrow(\`cannot read projects folder ${file}: ENOTDIR\`)` (string match, not a regex).

## CC-84 skips an unreadable project folder with a warning that names no folder

- Setup: `it.skipIf(asRoot)`. Projects folder with `locked/s1.jsonl` and `open/s2.jsonl`; `chmod(locked, 0o000)`, restored to `0o755` in `finally`.
- Expected: `{ paths: [<projectsDir>/open/s2.jsonl], warnings: [{ reason: 'cannot read project folder' }] }` (exact warning object, so it holds no folder name, error code or `line`).

## CC-85 defaults to ~/.claude/projects

- Setup: temp dir `dir`; `vi.stubEnv('HOME', dir)`, restored with `vi.unstubAllEnvs()`; create `dir/.claude/projects/proj/s1.jsonl`. Call `listClaudeCodeSessions()` with no argument.
- Expected: `{ paths: [join(dir, '.claude', 'projects', 'proj', 's1.jsonl')], warnings: [] }`.
