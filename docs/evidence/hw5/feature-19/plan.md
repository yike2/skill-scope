# Plan: #19 list local Claude Code Session logs

Follows `.feature/19/scope.md`. One new function in the Claude Code Session Reader; no new files, no new dependencies, no fixtures.

## Function

In `packages/session-reader/src/claude-code.ts`:

```ts
// projectsDir = ~/.claude/projects. Lists every <projectsDir>/<slug>/*.jsonl file, sorted.
// Rejects only when the projects folder exists but cannot be read.
export async function listClaudeCodeSessions(
  projectsDir: string = join(homedir(), '.claude', 'projects'),
): Promise<{ paths: string[]; warnings: Warning[] }>;
```

Behaviour:

1. `readdir(projectsDir, { withFileTypes: true })`.
   - ENOENT: return `{ paths: [], warnings: [] }`.
   - Any other error: throw `new Error(\`cannot read projects folder ${projectsDir}: ${errorCode(error)}\`, { cause: error })`.
2. For each entry where `isDirectory()` is true (a project), `readdir(join(projectsDir, entry.name), { withFileTypes: true })`.
   - Any error: push `{ reason: 'cannot read project folder' }` and go on. No folder name, no error code, no `line`.
   - Keep entries where `isFile()` is true and the name ends in `.jsonl`; push `join(projectsDir, project, name)`.
3. Entries that are not directories in the projects folder, and anything in a project that is not a `.jsonl` file (the `<sessionId>/` folder with `subagents/` and `tool-results/`, `.meta.json`, other files, symlinks) are ignored. No recursion, no `stat`, no UUID check, no `resolve()`.
4. Return `{ paths: paths.sort(), warnings }`.

Only folder listings are read; no file is opened, so no Session content can reach a warning or the error message.

## Files to change

| File | Change |
| ---- | ------ |
| `packages/session-reader/src/claude-code.ts` | Add `homedir` import from `node:os`; add `listClaudeCodeSessions` (reuses `errorCode`, `Warning`) |
| `packages/session-reader/src/index.ts` | `export { listClaudeCodeSessions, readClaudeCodeSession } from './claude-code.js';` |
| `packages/session-reader/src/claude-code.test.ts` | New `describe('listClaudeCodeSessions')` block (test step) |
| `docs/tech/session-reader.md` | Sections below |

## Stub (step 6)

```ts
export async function listClaudeCodeSessions(
  projectsDir: string = join(homedir(), '.claude', 'projects'),
): Promise<{ paths: string[]; warnings: Warning[] }> {
  void projectsDir;
  throw new Error('not implemented');
}
```

Plus the `index.ts` export, so `pnpm typecheck` and `pnpm lint` pass.

## Test approach

- Tests sit in `claude-code.test.ts` and import `listClaudeCodeSessions` from `./claude-code.js`.
- Each test builds a projects folder under the existing `tempDir()` helper (removed in `afterEach`) with `mkdir`/`writeFile`; file contents are irrelevant (one placeholder line).
- Always pass the temp folder as `projectsDir`; no test touches the real `~/.claude/projects`.
- Assert on the whole result with `toEqual({ paths: [...], warnings: [...] })`, building expected paths with `join(projectsDir, ...)` and in sorted order, so filtering, sorting and "no extra warnings" are checked at once.
- Unreadable project folder: next to it, a readable sibling project with one `.jsonl` log; `chmod(folder, 0o000)` in a `try/finally` that restores `0o755`, under `it.skipIf(asRoot)` as the existing CC-79 test does (hoist `asRoot` or redefine it in the new block). Expect exactly `{ paths: [<sibling log>], warnings: [{ reason: 'cannot read project folder' }] }`, so "skip and go on" is tested and the warning holds no folder name.
- Projects folder errors: a missing path (inside the temp dir) resolves to empty; a projects path that is a file rejects with a message matching `cannot read projects folder <path>: ENOTDIR`.
- Test data covers what must be filtered out: Subagent logs under `<sessionId>/subagents/`, `.meta.json` and other non-`.jsonl` files, a `.jsonl` folder name inside a project, a file directly in the projects folder, empty project folders.

## Docs

Only `docs/tech/session-reader.md`, edited in place. No GLOSSARY, PRD or `docs/dev/security.md` changes (the security checklist is satisfied: warnings and errors hold no Session content, no shell use).

### 1.1 Responsibilities

- First row's Does not cell: `Find Sessions or skip Sessions from before installation (CLI / daemon)` becomes empty.
- Add a second row: Does `List the main Claude Code Session logs in the projects folder (Subagent logs and other files are left out)` | Does not `Skip Sessions from before installation (CLI / daemon)`.

### 1.2 Files Read

Claude Code row, Read cell, prefix: `Lists ~/.claude/projects/ and each <slug>/ folder;` then the existing text. Final cell: `` Lists `~/.claude/projects/` and each `<slug>/` folder; reads `~/.claude/projects/<slug>/<uuid>.jsonl`; `<uuid>/subagents/agent-<id>.jsonl` and `agent-<id>.meta.json` ``.

### 1.7 Warnings and Errors

Add three rows at the top of the table:

| Case | Result |
| ---- | ------ |
| Projects folder missing | Listing returns no paths and no warnings |
| Projects folder cannot be read (no permission, not a folder) | Listing rejects. The message names the path and error code only |
| Project folder cannot be read | Folder skipped, warning `cannot read project folder` with no folder name |

Change the closing sentence's `(absent for file-level warnings)` to `(absent for warnings about a whole file or folder)`.

### 3. External Interface

- Add to the code block, above `readClaudeCodeSession`:

  ```ts
  // projectsDir defaults to ~/.claude/projects; paths are every <projectsDir>/<slug>/*.jsonl file, sorted
  function listClaudeCodeSessions(projectsDir?: string): Promise<{ paths: string[]; warnings: Warning[] }>;
  ```

- In the `Warning` interface, the comment `// absent for file-level warnings` becomes `// absent for warnings about a whole file or folder`, matching 1.7.
- Bullet `Both functions reject only when the main log cannot be read (1.7). Every other problem is a warning.` becomes `Both read functions reject only when the main log cannot be read, and listClaudeCodeSessions only when the projects folder exists but cannot be read (1.7). Every other problem is a warning.`
- Bullet `` `index.ts` exports the two functions and the types. `readJsonl` is internal. `` becomes `` `index.ts` exports the three functions and the types. `readJsonl` is internal. ``

### 4.1 Modules

- `claude-code.ts` row: `` `readClaudeCodeSession()`, `listClaudeCodeSessions()` ``.
- `index.ts` row: `Exports the three functions and the types`.

### 5. Test Plan

Claude Code unit row, Coverage cell, append: `; listing: only <project>/*.jsonl files returned, sorted; Subagent logs, non-.jsonl files, folders named *.jsonl and files directly in the projects folder left out; empty project folders; missing projects folder gives an empty result; unreadable projects folder rejects; unreadable project folder skipped with a warning that holds no folder name`.
