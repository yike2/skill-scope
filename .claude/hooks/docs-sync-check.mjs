// Stop hook: when the working tree has changes this hook has not reminded about yet, block the
// stop once and ask Claude to check that the docs match them (CLAUDE.md, Keeping docs in sync).
// A fingerprint of the changes is kept in the git dir, so the same changes are not raised twice,
// and `stop_hook_active` lets the follow-up stop through. Anything unexpected (bad input, no git,
// not a repo) exits quietly, so the hook never blocks by itself.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();

let input;
try {
  input = JSON.parse(readFileSync(0, 'utf8'));
} catch {
  process.exit(0);
}
if (input?.stop_hook_active === true) process.exit(0);

const git = (args) => {
  const result = spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) process.exit(0);
  return result.stdout;
};

// Paths with changes against HEAD, untracked files included; `-z` keeps odd names intact.
const entries = git(['status', '--porcelain=v1', '-z', '--untracked-files=all']).split('\0');
const paths = [];
for (let i = 0; i < entries.length; i++) {
  const entry = entries[i];
  if (!entry) continue;
  paths.push(entry.slice(3));
  if (entry[0] === 'R' || entry[0] === 'C') i++; // a rename's source path follows; skip it
}
if (paths.length === 0) process.exit(0);

// The fingerprint changes whenever a tracked diff or an untracked file changes.
const hash = createHash('sha256').update(git(['diff', 'HEAD', '--binary']));
for (const path of paths.sort()) {
  let stamp = 'missing';
  try {
    const stat = statSync(join(root, path));
    stamp = `${stat.size}:${stat.mtimeMs}`;
  } catch {
    // deleted file: its removal is already in the diff
  }
  hash.update(`\0${path}\0${stamp}`);
}
const fingerprint = hash.digest('hex');

const stateFile = git(['rev-parse', '--git-path', 'claude-docs-sync']).trim();
const statePath = isAbsolute(stateFile) ? stateFile : join(root, stateFile);
let last = '';
try {
  last = readFileSync(statePath, 'utf8').trim();
} catch {
  // first run
}
if (last === fingerprint) process.exit(0);
try {
  writeFileSync(statePath, fingerprint + '\n');
} catch {
  process.exit(0); // without a record the hook would ask again on every stop
}

const isDoc = (path) =>
  /^(docs\/|GLOSSARY\.md$|CLAUDE\.md$|README\.md$)/.test(path) || /\.md$/.test(path);
const docs = paths.filter(isDoc);
const other = paths.filter((path) => !isDoc(path));
const list = (items) => items.map((path) => `  - ${path}`).join('\n') || '  (none)';

const reason = `Docs sync check (CLAUDE.md, Keeping docs in sync). Changed since the last commit:
Code and config:
${list(other)}
Docs:
${list(docs)}
Before you finish, check that every doc describing these changes says the same thing, that each fact lives in one place, and that docs/tech/<module>.md matches the code. Fix what is out of step. If everything already matches, say so in one line and stop.`;

process.stdout.write(JSON.stringify({ decision: 'block', reason }));
