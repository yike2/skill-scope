// Runs apps/web/deploy/deploy.sh (#60, docs/dev/deploy.md) against a fake docker and df, written
// into a temp folder first on PATH; every server folder is a temp folder of its own.
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../deploy/deploy.sh', import.meta.url));
const SHA_A = 'a'.repeat(32) + '0123abcd';
const SHA_B = 'b'.repeat(32) + '4567cdef';
const BASE_DOMAIN = '94.72.126.118.sslip.io';
const CADDY_ARGS = ['--config', '/etc/caddy/Caddyfile', '--adapter', 'caddyfile'];
const HIDDEN = 'hidden-site.example';
const TEN_GB_KB = 10485760;

const UNKNOWN_ENV = 'deploy: unknown environment';
const NOT_A_SHA = 'deploy: not a commit SHA';
const NOT_A_PR = 'deploy: not a PR number';
const USAGE = 'deploy: usage: deploy.sh url|load|up <environment> [<commit SHA> [<PR number>]]';
const LOW_DISK = 'deploy: less than 10 GB free for Docker';
const NOT_LOADED = 'deploy: image not loaded';
const UNHEALTHY = 'deploy: the app did not become healthy';
const NOT_VALID = 'deploy: the edge config did not validate; nothing was reloaded';
const NOT_RELOADED = 'deploy: the edge did not reload';
const NOT_EMPTIED = 'deploy: the preview database was not emptied';
const RESET = 'deploy: the preview now holds another PR; its database was emptied';

const OTHER_SITES: Record<string, string> = {
  'other.caddy': 'other.example {\n\trespond "other"\n}\n',
  'other.caddy.prev': 'other.example {\n\trespond "previous"\n}\n',
  'other.caddy.new': 'other.example {\n\trespond "next"\n}\n',
};

// The fake docker: one log line per call (arguments, DOCKER_HOST, IMAGE_SHA, WEB_ALIAS, tab
// separated); on caddy validate, one line of the Skill Scope site files then; on compose down, one
// line of the preview's PR record then; `load` keeps its stdin; FAKE_FAIL names the one call that
// fails.
const FAKE_DOCKER = `#!/usr/bin/env bash
printf '%s\\t%s\\t%s\\t%s\\n' "$*" "\${DOCKER_HOST-<unset>}" "\${IMAGE_SHA-<unset>}" "\${WEB_ALIAS-<unset>}" >> "$FAKE_LOG"
call=other
case "$1 $2" in
  'image inspect') call='image inspect' ;;
  'image rm') call='image rm' ;;
  'load '*) call=load ;;
esac
if [ "$1" = compose ]; then
  for arg in "$@"; do
    [ "$arg" = up ] && call='compose up'
    [ "$arg" = down ] && call='compose down'
  done
fi
if [ "$call" = 'compose down' ]; then
  if [ -e "$SKILL_SCOPE_DIR/preview/pr" ]; then
    base64 < "$SKILL_SCOPE_DIR/preview/pr" | tr -d '\\n' >> "$FAKE_PR_LOG"
    echo >> "$FAKE_PR_LOG"
  else
    echo absent >> "$FAKE_PR_LOG"
  fi
fi
if [ "$1" = exec ]; then
  for arg in "$@"; do
    [ "$arg" = validate ] && call='caddy validate'
    [ "$arg" = reload ] && call='caddy reload'
  done
fi
if [ "$call" = 'caddy validate' ]; then
  record=''
  for name in skill-scope.caddy skill-scope-preview.caddy; do
    [ -e "$FAKE_SITES/$name" ] || record="$record$name=absent;"
  done
  for file in "$FAKE_SITES"/skill-scope*.caddy; do
    [ -e "$file" ] || continue
    record="$record\${file##*/}=$(base64 < "$file" | tr -d '\\n');"
  done
  printf '%s\\n' "$record" >> "$FAKE_VALIDATE_LOG"
fi
if [ "$call" = load ]; then cat > "$FAKE_LOADED"; else cat > /dev/null; fi
if [ "$call" = 'caddy validate' ] || [ "$call" = 'caddy reload' ]; then
  echo "edge: ${HIDDEN} is served here"
  echo "edge: ${HIDDEN} said something" >&2
fi
[ "$call" = "\${FAKE_FAIL-}" ] && exit 1
exit 0
`;

const FAKE_DF = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$FAKE_DF_LOG"
echo 'Filesystem     1024-blocks      Used Available Capacity Mounted on'
echo "/dev/fake        400000000 100000000 \${FAKE_DF_AVAIL:-200000000}      34% /"
`;

interface Run {
  status: number | null;
  stdout: string;
  output: string;
  lines: string[];
}

interface Call {
  line: string;
  args: string[];
  dockerHost: string;
  imageSha: string;
  webAlias: string;
}

let tmp: string;
let skillDir: string;
let sitesDir: string;
let dataDir: string;
let binDir: string;

function file(name: string): string {
  return join(tmp, name);
}

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'skill-scope-deploy-')));
  skillDir = file('skill-scope');
  sitesDir = file('sites');
  dataDir = file('docker-data');
  binDir = file('bin');
  for (const dir of [skillDir, sitesDir, dataDir, binDir]) mkdirSync(dir);
  for (const [name, text] of Object.entries(OTHER_SITES)) writeFileSync(join(sitesDir, name), text);
  writeFileSync(join(binDir, 'docker'), FAKE_DOCKER, { mode: 0o755 });
  writeFileSync(join(binDir, 'df'), FAKE_DF, { mode: 0o755 });
  chmodSync(join(binDir, 'docker'), 0o755);
  chmodSync(join(binDir, 'df'), 0o755);
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

type Extra = Record<string, string | undefined>;

function envFor(extra: Extra = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of ['DOCKER_HOST', 'IMAGE_SHA', 'WEB_ALIAS', 'FAKE_FAIL', 'FAKE_DF_AVAIL']) {
    delete env[name];
  }
  Object.assign(env, {
    PATH: `${binDir}:${process.env.PATH ?? ''}`,
    SKILL_SCOPE_DIR: skillDir,
    EDGE_SITES_DIR: sitesDir,
    DOCKER_DATA_DIR: dataDir,
    FAKE_LOG: file('docker.log'),
    FAKE_VALIDATE_LOG: file('validate.log'),
    FAKE_LOADED: file('loaded'),
    FAKE_SITES: sitesDir,
    FAKE_DF_LOG: file('df.log'),
    FAKE_PR_LOG: file('pr.log'),
  });
  for (const [name, value] of Object.entries(extra)) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  return env;
}

function locks(): string[] {
  return existsSync(skillDir) ? readdirSync(skillDir).filter((n) => n.endsWith('.lock')) : [];
}

/** Runs deploy.sh; after every run no lock folder is left. */
function deploy(args: string[], extra: Extra = {}, input: Buffer = Buffer.alloc(0)): Run {
  const result = spawnSync('bash', [SCRIPT, ...args], {
    env: envFor(extra),
    input,
    timeout: 60_000,
  });
  const stdout = result.stdout.toString();
  const output = stdout + result.stderr.toString();
  expect(locks(), 'lock folders left').toEqual([]);
  return { status: result.status, stdout, output, lines: output.split('\n').filter((l) => l) };
}

function textOf(path: string): string {
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

function calls(): Call[] {
  return textOf(file('docker.log'))
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const [argText = '', dockerHost = '', imageSha = '', webAlias = ''] = line.split('\t');
      return { line, args: argText.split(' '), dockerHost, imageSha, webAlias };
    });
}

/** The Skill Scope site files at each caddy validate: name → content, or 'absent'. */
function validateRecords(): Record<string, string>[] {
  return textOf(file('validate.log'))
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const record: Record<string, string> = {};
      for (const entry of line.split(';').filter((e) => e !== '')) {
        const at = entry.indexOf('=');
        const value = entry.slice(at + 1);
        record[entry.slice(0, at)] =
          value === 'absent' ? 'absent' : Buffer.from(value, 'base64').toString('utf8');
      }
      return record;
    });
}

function dfCalls(): string[] {
  return textOf(file('df.log'))
    .split('\n')
    .filter((line) => line !== '');
}

/** The preview's PR record at each compose down: its content, or 'absent'. */
function prRecords(): string[] {
  return textOf(file('pr.log'))
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => (line === 'absent' ? line : Buffer.from(line, 'base64').toString('utf8')));
}

function clearLogs(): void {
  for (const name of ['docker.log', 'validate.log', 'df.log', 'pr.log']) {
    rmSync(file(name), { force: true });
  }
}

/** Whether `text` holds `word` (trimmed) with no letter, digit or `_` right before or after it. */
function hasWord(text: string, word: string): boolean {
  const trimmed = word.trim();
  if (trimmed === '') return false;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`).test(text);
}

function starts(call: Call, ...prefix: string[]): boolean {
  return prefix.every((token, i) => call.args[i] === token);
}

const isInspect = (sha: string) => (c: Call) =>
  starts(c, 'image', 'inspect', `skill-scope-web:${sha}`);
const isImageRm = (c: Call) => starts(c, 'image', 'rm');
const isCompose = (c: Call) => starts(c, 'compose');
const isComposeUp = (c: Call) => isCompose(c) && c.args.includes('up');
const isComposeDown = (c: Call) => isCompose(c) && c.args.includes('down');
const isValidate = (c: Call) => starts(c, 'exec', 'edge-caddy-1', 'caddy', 'validate');
const isReload = (c: Call) => starts(c, 'exec', 'edge-caddy-1', 'caddy', 'reload');

function envDir(env: string): string {
  return join(skillDir, env);
}

function projectOf(env: string): string {
  return env === 'production' ? 'skill-scope' : `skill-scope-${env}`;
}

function aliasOf(env: string): string {
  return `${projectOf(env)}-web`;
}

function siteFile(env: string): string {
  return join(sitesDir, `${projectOf(env)}.caddy`);
}

function siteText(env: string): string {
  const host =
    env === 'production' ? `skill-scope.${BASE_DOMAIN}` : `${env}.skill-scope.${BASE_DOMAIN}`;
  return (
    `# Skill Scope ${env}: written by deploy.sh (docs/dev/deploy.md)\n` +
    `${host} {\n\treverse_proxy ${aliasOf(env)}:3000\n}\n`
  );
}

/** The placeholder compose.yaml the workflow's copy step leaves in the environment folder. */
function prepare(env: string): void {
  mkdirSync(envDir(env), { recursive: true });
  writeFileSync(join(envDir(env), 'compose.yaml'), 'services: {}\n');
}

function imagesOf(env: string): string[] {
  const path = join(envDir(env), 'images');
  expect(existsSync(path), `${env}/images exists`).toBe(true);
  return textOf(path)
    .split('\n')
    .filter((line) => line !== '');
}

/** Every file and folder under `dir`: relative path → content (or '<dir>'). */
function snapshot(dir: string): Record<string, string> {
  const found: Record<string, string> = {};
  if (!existsSync(dir)) return found;
  for (const entry of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    const path = join(dir, entry);
    found[entry] = statSync(path).isDirectory() ? '<dir>' : readFileSync(path, 'base64');
  }
  return found;
}

function leftovers(): string[] {
  return readdirSync(sitesDir).filter(
    (name) => name.startsWith('skill-scope') && (name.endsWith('.new') || name.endsWith('.prev')),
  );
}

/** The arguments of `up`: the preview takes a PR number, production none. */
function upArgs(env: string, sha: string, pr = '12'): string[] {
  return env === 'preview' ? ['up', env, sha, pr] : ['up', env, sha];
}

function expectUp(env: string, sha: string, extra: Extra = {}, pr = '12'): Run {
  if (!existsSync(join(envDir(env), 'compose.yaml'))) prepare(env);
  const run = deploy(upArgs(env, sha, pr), extra);
  expect(run.status, `up ${env}: ${run.output}`).toBe(0);
  return run;
}

function prFile(): string {
  return join(envDir('preview'), 'pr');
}

function appEnv(env: string): Record<string, string> {
  const path = join(envDir(env), 'app.env');
  expect(existsSync(path), `${env}/app.env exists`).toBe(true);
  const values: Record<string, string> = {};
  for (const line of textOf(path)
    .split('\n')
    .filter((l) => l !== '')) {
    const at = line.indexOf('=');
    values[line.slice(0, at)] = line.slice(at + 1);
  }
  return values;
}

describe('names', () => {
  it('DEPLOY-S-01: url prints the hostname of each environment', () => {
    for (const [env, url] of [
      ['production', `https://skill-scope.${BASE_DOMAIN}`],
      ['preview', `https://preview.skill-scope.${BASE_DOMAIN}`],
    ] as const) {
      const run = deploy(['url', env]);
      expect(run.status, env).toBe(0);
      expect(run.stdout.replace(/\n$/, ''), env).toBe(url);
    }
    expect(calls()).toEqual([]);
  });

  it('DEPLOY-S-02: up writes exactly the site text, under the right name', () => {
    expectUp('preview', SHA_A);
    const preview = join(sitesDir, 'skill-scope-preview.caddy');
    expect(existsSync(preview)).toBe(true);
    expect(textOf(preview)).toBe(
      `# Skill Scope preview: written by deploy.sh (docs/dev/deploy.md)\npreview.skill-scope.${BASE_DOMAIN} {\n\treverse_proxy skill-scope-preview-web:3000\n}\n`,
    );
    expectUp('production', SHA_A);
    const production = join(sitesDir, 'skill-scope.caddy');
    expect(existsSync(production)).toBe(true);
    expect(textOf(production)).toBe(
      `# Skill Scope production: written by deploy.sh (docs/dev/deploy.md)\nskill-scope.${BASE_DOMAIN} {\n\treverse_proxy skill-scope-web:3000\n}\n`,
    );
    expect(leftovers()).toEqual([]);
  });
});

describe('refused input', () => {
  /**
   * Exit 2 with exactly `line`, no word of `refused` in the output, no call, no file or lock
   * touched.
   */
  function expectRefused(args: string[], line: string, refused: (string | undefined)[] = []): void {
    const skillBefore = snapshot(skillDir);
    const sitesBefore = snapshot(sitesDir);
    const run = deploy(args);
    expect(run.status, run.output).toBe(2);
    expect(run.output.trim()).toBe(line);
    for (const word of refused) {
      if (word !== undefined) expect(hasWord(run.output, word), `${word} printed`).toBe(false);
    }
    expect(calls()).toEqual([]);
    expect(dfCalls()).toEqual([]);
    expect(snapshot(skillDir)).toEqual(skillBefore);
    expect(snapshot(sitesDir)).toEqual(sitesBefore);
  }

  const BAD_ENVS = [
    'pr-12',
    'pr-1',
    'Preview',
    'preview2',
    'preview ',
    'preview\n',
    'pr-0',
    'pr-012',
    'pr-abc',
    'pr-12;id',
    'pr-12 ',
    'pr-12\n',
    'pr-',
    'pr--1',
    'pr-1234567890',
    'pr-999999999',
    'staging',
    'production2',
    'PRODUCTION',
    '',
    undefined,
  ];
  const ENV_CASES = BAD_ENVS.flatMap((env) =>
    [['url'], ['load', SHA_A], ['up', SHA_A, '12']].map(([command = '', ...rest]) => ({
      env,
      args: env === undefined ? [command] : [command, env, ...rest],
    })),
  );

  it.each(ENV_CASES)('DEPLOY-S-03: $args.0 with environment $env is refused', ({ env, args }) => {
    expectRefused(args, UNKNOWN_ENV, [env]);
  });

  const BAD_SHAS = [
    'a'.repeat(39),
    'A'.repeat(40),
    'a'.repeat(41),
    'a'.repeat(20) + ';' + 'a'.repeat(19),
    'a'.repeat(40) + '\n',
    '',
    undefined,
  ];
  const SHA_CASES = BAD_SHAS.flatMap((sha) =>
    [
      ['up', 'production'],
      ['load', 'preview'],
    ].map((prefix) => ({ sha, args: sha === undefined ? prefix : [...prefix, sha] })),
  );

  it.each(SHA_CASES)('DEPLOY-S-04: $args.0 $args.1 with SHA $sha is refused', ({ sha, args }) => {
    expectRefused(args, NOT_A_SHA, [sha]);
  });

  const BAD_SHA = 'a'.repeat(39);
  const USAGE_ROWS: { args: string[]; refused: string[] }[] = [
    { args: [], refused: [] },
    { args: ['rollback', 'production'], refused: ['rollback'] },
    { args: ['UP', 'production', SHA_A], refused: ['UP'] },
    { args: ['down', 'preview'], refused: ['down'] },
    { args: ['down', 'production'], refused: ['down'] },
    { args: ['url', 'preview', 'x'], refused: ['x'] },
    { args: ['load', 'preview', SHA_A, 'x'], refused: ['x'] },
    { args: ['up', 'production', SHA_A, '12'], refused: ['12'] },
    { args: ['up', 'preview', SHA_A, '12', 'x'], refused: ['x'] },
    { args: ['up', 'preview', SHA_A, 'abc', 'x'], refused: ['abc', 'x'] },
  ];
  // Each row with a SHA runs again with a bad SHA in its place: the usage line still wins.
  const USAGE_CASES = USAGE_ROWS.flatMap((row) =>
    row.args.includes(SHA_A)
      ? [
          row,
          {
            args: row.args.map((arg) => (arg === SHA_A ? BAD_SHA : arg)),
            refused: [...row.refused, BAD_SHA],
          },
        ]
      : [row],
  ).map((row) => ({ ...row, name: row.args.join(' ') || '(nothing)' }));

  it.each(USAGE_CASES)('DEPLOY-S-05: $name answers the usage line', ({ args, refused }) => {
    expectRefused(args, USAGE, refused);
  });

  it('DEPLOY-S-05: (filtered out) the environment is checked before extra arguments', () => {
    expectRefused(['url', 'pr-12', 'x'], UNKNOWN_ENV, ['pr-12', 'x']);
  });

  const BAD_PRS = ['0', '012', 'abc', '12;id', '12 ', '12\n', '-1', '1234567890', '', undefined];

  it.each(BAD_PRS.map((pr) => ({ pr })))(
    'DEPLOY-S-32: up preview with PR $pr is refused',
    ({ pr }) => {
      const args = ['up', 'preview', SHA_A];
      expectRefused(pr === undefined ? args : [...args, pr], NOT_A_PR, [pr]);
    },
  );

  it('DEPLOY-S-32: the SHA is checked before the PR number; 9 digits are accepted', () => {
    expectRefused(['up', 'preview', BAD_SHA, '0'], NOT_A_SHA, [BAD_SHA, '0']);
    expectUp('preview', SHA_A, {}, '999999999');
  });
});

describe('up', () => {
  it('DEPLOY-S-07: the first up writes app.env 0600 with fresh secrets, never printed', () => {
    prepare('production');
    const run = deploy(['up', 'production', SHA_A]);
    expect(run.status, run.output).toBe(0);
    const path = join(envDir('production'), 'app.env');
    expect(existsSync(path)).toBe(true);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const values = appEnv('production');
    const password = values.POSTGRES_PASSWORD ?? '';
    const secret = values.AUTH_SECRET ?? '';
    expect(password).toMatch(/^[0-9a-f]{64}$/);
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(values.DATABASE_URL).toBe(
      `postgres://skill_scope:${password}@skill-scope-db:5432/skill_scope`,
    );
    const log = textOf(file('docker.log'));
    for (const hidden of [password, secret]) {
      expect(run.output).not.toContain(hidden);
      expect(log).not.toContain(hidden);
    }
    expect(existsSync(join(envDir('production'), 'app.env.new'))).toBe(false);

    expectUp('preview', SHA_A);
    const preview = appEnv('preview');
    expect(preview.POSTGRES_PASSWORD).not.toBe(password);
    expect(preview.AUTH_SECRET).not.toBe(secret);
  });

  it('DEPLOY-S-08: a second up leaves app.env byte for byte unchanged', () => {
    expectUp('production', SHA_A);
    const path = join(envDir('production'), 'app.env');
    expect(existsSync(path)).toBe(true);
    const before = readFileSync(path);
    expectUp('production', SHA_A);
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  it.each(['preview', 'production'])(
    'DEPLOY-S-09: up %s calls inspect, compose up, validate, reload in order',
    (env) => {
      prepare(env);
      const run = deploy(upArgs(env, SHA_A));
      expect(run.status, run.output).toBe(0);
      const dir = envDir(env);
      const log = calls();
      expect(log.map((c) => c.line)).toHaveLength(4);
      const [inspect, compose, validate, reload] = log;
      expect(inspect?.args).toEqual(['image', 'inspect', `skill-scope-web:${SHA_A}`]);
      expect(compose?.args.slice(0, 10)).toEqual([
        'compose',
        '--project-name',
        projectOf(env),
        '--project-directory',
        dir,
        '--file',
        join(dir, 'compose.yaml'),
        'up',
        '--detach',
        '--wait',
      ]);
      expect(compose?.imageSha).toBe(SHA_A);
      expect(compose?.webAlias).toBe(aliasOf(env));
      expect(validate?.args).toEqual(['exec', 'edge-caddy-1', 'caddy', 'validate', ...CADDY_ARGS]);
      expect(reload?.args).toEqual(['exec', 'edge-caddy-1', 'caddy', 'reload', ...CADDY_ARGS]);
      const [record] = validateRecords();
      expect(record?.[`${projectOf(env)}.caddy`]).toBe(siteText(env));
      expect(run.output).not.toContain(HIDDEN);
      expect(imagesOf(env)).toEqual([SHA_A]);
    },
  );

  it('DEPLOY-S-10: an up with the site file already right does not reload the edge', () => {
    expectUp('preview', SHA_A);
    clearLogs();
    expectUp('preview', SHA_A);
    const log = calls();
    expect(log.length).toBeGreaterThan(0);
    expect(log.filter(isValidate)).toEqual([]);
    expect(log.filter(isReload)).toEqual([]);
    expect(log.filter(isImageRm)).toEqual([]);
    expect(imagesOf('preview')).toEqual([SHA_A]);
  });

  it('DEPLOY-S-11: a failed validate puts the old site file back and does not reload', () => {
    prepare('preview');
    const old = 'preview.old.example {\n\trespond "old"\n}\n';
    writeFileSync(siteFile('preview'), old);
    const run = deploy(['up', 'preview', SHA_A, '12'], { FAKE_FAIL: 'caddy validate' });
    expect(run.status, run.output).toBe(1);
    expect(run.lines).toContain(NOT_VALID);
    expect(existsSync(siteFile('preview'))).toBe(true);
    expect(textOf(siteFile('preview'))).toBe(old);
    expect(leftovers()).toEqual([]);
    expect(calls().filter(isValidate)).toHaveLength(1);
    expect(calls().filter(isReload)).toEqual([]);
    expect(run.output).not.toContain(HIDDEN);

    rmSync(siteFile('preview'));
    clearLogs();
    const fresh = deploy(['up', 'preview', SHA_A, '12'], { FAKE_FAIL: 'caddy validate' });
    expect(fresh.status, fresh.output).toBe(1);
    expect(fresh.lines).toContain(NOT_VALID);
    expect(existsSync(siteFile('preview'))).toBe(false);
    expect(leftovers()).toEqual([]);
    expect(calls().filter(isReload)).toEqual([]);
  });

  it('DEPLOY-S-12: a failed reload exits 1 with its line and no edge output', () => {
    prepare('preview');
    const run = deploy(['up', 'preview', SHA_A, '12'], { FAKE_FAIL: 'caddy reload' });
    expect(run.status, run.output).toBe(1);
    expect(run.lines).toContain(NOT_RELOADED);
    expect(run.output).not.toContain(HIDDEN);
  });

  it.each([
    { before: 'preview.old.example {\n\trespond "old"\n}\n', name: 'an old site file' },
    { before: undefined, name: 'no site file' },
  ])(
    'DEPLOY-S-29: a failed reload after a passing validate restores $name; a re-run reloads',
    ({ before }) => {
      prepare('preview');
      if (before !== undefined) writeFileSync(siteFile('preview'), before);
      const run = deploy(['up', 'preview', SHA_A, '12'], { FAKE_FAIL: 'caddy reload' });
      expect(run.status, run.output).toBe(1);
      expect(run.lines).toContain(NOT_RELOADED);
      expect(calls().filter(isValidate)).toHaveLength(1);
      if (before === undefined) expect(existsSync(siteFile('preview'))).toBe(false);
      else expect(textOf(siteFile('preview'))).toBe(before);
      expect(leftovers()).toEqual([]);

      clearLogs();
      expectUp('preview', SHA_A);
      expect(calls().filter(isValidate)).toHaveLength(1);
      expect(calls().filter(isReload)).toHaveLength(1);
      expect(textOf(siteFile('preview'))).toBe(siteText('preview'));
    },
  );

  it('DEPLOY-S-13: (a) compose failing leaves no site file and keeps the SHA on record', () => {
    prepare('preview');
    const run = deploy(['up', 'preview', SHA_A, '12'], { FAKE_FAIL: 'compose up' });
    expect(run.status, run.output).toBe(1);
    expect(run.lines).toContain(UNHEALTHY);
    expect(calls().some((c) => isCompose(c) && c.args.includes('ps'))).toBe(true);
    expect(existsSync(siteFile('preview'))).toBe(false);
    expect(calls().filter(isValidate)).toEqual([]);
    expect(calls().filter(isReload)).toEqual([]);
    expect(imagesOf('preview')).toEqual([SHA_A]);
  });

  it('DEPLOY-S-13: (b) compose failing on a new SHA removes no image and keeps the site', () => {
    expectUp('preview', SHA_A);
    expect(existsSync(siteFile('preview'))).toBe(true);
    const site = readFileSync(siteFile('preview'));
    clearLogs();
    const run = deploy(['up', 'preview', SHA_B, '12'], { FAKE_FAIL: 'compose up' });
    expect(run.status, run.output).toBe(1);
    expect(run.lines).toContain(UNHEALTHY);
    expect(imagesOf('preview')).toEqual([SHA_A, SHA_B]);
    expect(calls().filter(isImageRm)).toEqual([]);
    expect(readFileSync(siteFile('preview')).equals(site)).toBe(true);
  });

  it('DEPLOY-S-14: an image not loaded stops up before compose', () => {
    prepare('production');
    const run = deploy(['up', 'production', SHA_A], { FAKE_FAIL: 'image inspect' });
    expect(run.status, run.output).toBe(1);
    expect(run.lines).toContain(NOT_LOADED);
    expect(calls().filter(isCompose)).toEqual([]);
    expect(existsSync(join(envDir('production'), 'app.env'))).toBe(false);
    expect(existsSync(join(envDir('production'), 'images'))).toBe(false);
    expect(existsSync(siteFile('production'))).toBe(false);
  });

  it.each(['production', 'preview'])(
    'DEPLOY-S-15: up %s with a new SHA removes the old image only',
    (env) => {
      expectUp(env, SHA_A);
      clearLogs();
      expectUp(env, SHA_B);
      const log = calls();
      const composeUp = log.findIndex(isComposeUp);
      const removeOld = log.findIndex((c) => starts(c, 'image', 'rm', `skill-scope-web:${SHA_A}`));
      expect(composeUp).toBeGreaterThanOrEqual(0);
      expect(removeOld).toBeGreaterThan(composeUp);
      expect(
        log.filter((c) => isImageRm(c) && c.args.includes(`skill-scope-web:${SHA_B}`)),
      ).toEqual([]);
      expect(imagesOf(env)).toEqual([SHA_B]);

      const failing = deploy(upArgs(env, SHA_A), { FAKE_FAIL: 'image rm' });
      expect(failing.status, failing.output).toBe(0);
    },
  );

  it('DEPLOY-S-17: up waits for the lock of its environment', { timeout: 15_000 }, async () => {
    prepare('production');
    const lock = join(skillDir, 'production.lock');
    mkdirSync(lock);
    const child = spawn('bash', [SCRIPT, 'up', 'production', SHA_A], { env: envFor() });
    child.stdin.end();
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    const exited = new Promise<number | null>((resolve) => child.on('close', resolve));
    try {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(child.exitCode, output).toBeNull();
      expect(calls().filter(isCompose)).toEqual([]);
      rmSync(lock, { recursive: true, force: true });
      expect(await exited, output).toBe(0);
      expect(calls().some(isComposeUp)).toBe(true);
      expect(locks()).toEqual([]);
    } finally {
      rmSync(lock, { recursive: true, force: true });
      child.kill();
    }
  });

  it.each([
    {
      name: 'unset',
      value: undefined,
      expected: `unix:///run/user/${process.getuid?.()}/docker.sock`,
    },
    { name: 'set', value: 'unix:///tmp/test.sock', expected: 'unix:///tmp/test.sock' },
  ])('DEPLOY-S-18: with DOCKER_HOST $name docker gets $expected', ({ value, expected }) => {
    expectUp('production', SHA_A, { DOCKER_HOST: value });
    const log = calls();
    expect(log.length).toBeGreaterThan(0);
    for (const call of log) expect(call.dockerHost, call.line).toBe(expected);
  });
});

describe('load', () => {
  it('DEPLOY-S-19: load passes stdin to docker load, then checks the image', () => {
    prepare('preview');
    const bytes = Buffer.from([0x1f, 0x8b, 0x00, 0xff, 0x0a, 0x41, 0x00, 0x42]);
    const run = deploy(['load', 'preview', SHA_A], {}, bytes);
    expect(run.status, run.output).toBe(0);
    expect(existsSync(file('loaded'))).toBe(true);
    expect(readFileSync(file('loaded')).equals(bytes)).toBe(true);
    const log = calls();
    const load = log.findIndex((c) => c.args[0] === 'load');
    const inspect = log.findIndex(isInspect(SHA_A));
    expect(load).toBeGreaterThanOrEqual(0);
    expect(inspect).toBeGreaterThan(load);
    expect(dfCalls().some((line) => line.split(' ').includes(dataDir))).toBe(true);

    clearLogs();
    const exactly = deploy(['load', 'preview', SHA_A], { FAKE_DF_AVAIL: String(TEN_GB_KB) }, bytes);
    expect(exactly.status, exactly.output).toBe(0);
  });

  it('DEPLOY-S-20: under 10 GB free, load refuses before any docker call', () => {
    prepare('preview');
    const run = deploy(['load', 'preview', SHA_A], { FAKE_DF_AVAIL: String(TEN_GB_KB - 1) });
    expect(run.status, run.output).toBe(1);
    expect(run.lines).toContain(LOW_DISK);
    expect(calls()).toEqual([]);
  });

  it('DEPLOY-S-21: an image missing after the load exits 1', () => {
    prepare('preview');
    const run = deploy(
      ['load', 'preview', SHA_A],
      { FAKE_FAIL: 'image inspect' },
      Buffer.from('x'),
    );
    expect(run.status, run.output).toBe(1);
    expect(run.lines).toContain(NOT_LOADED);
  });

  it('DEPLOY-S-31: a load records its SHA, so a later up removes the image', () => {
    prepare('preview');
    const first = deploy(['load', 'preview', SHA_A], {}, Buffer.from('image'));
    expect(first.status, first.output).toBe(0);
    expect(imagesOf('preview')).toEqual([SHA_A]);
    const again = deploy(['load', 'preview', SHA_A], {}, Buffer.from('image'));
    expect(again.status, again.output).toBe(0);
    expect(imagesOf('preview')).toEqual([SHA_A]);
    const other = deploy(['load', 'preview', SHA_B], {}, Buffer.from('image'));
    expect(other.status, other.output).toBe(0);
    expect(imagesOf('preview')).toEqual([SHA_A, SHA_B]);

    clearLogs();
    expectUp('preview', SHA_B);
    expect(calls().some((c) => starts(c, 'image', 'rm', `skill-scope-web:${SHA_A}`))).toBe(true);
    expect(calls().filter((c) => starts(c, 'image', 'rm', `skill-scope-web:${SHA_B}`))).toEqual([]);
  });
});

describe("the preview's PR record", () => {
  /** compose down of the preview, with the arguments and environment of a reset to `sha`. */
  function expectReset(call: Call | undefined, sha: string): void {
    const dir = envDir('preview');
    expect(call?.args).toEqual([
      'compose',
      '--project-name',
      'skill-scope-preview',
      '--project-directory',
      dir,
      '--file',
      join(dir, 'compose.yaml'),
      'down',
      '--volumes',
      '--remove-orphans',
    ]);
    expect(call?.imageSha).toBe(sha);
    expect(call?.webAlias).toBe('skill-scope-preview-web');
  }

  function bytesOf(path: string): Buffer {
    expect(existsSync(path), `${path} exists`).toBe(true);
    return readFileSync(path);
  }

  /** DEPLOY-S-33: the first up of the preview. */
  function firstUp(): void {
    prepare('preview');
    const run = deploy(['up', 'preview', SHA_A, '12']);
    expect(run.status, run.output).toBe(0);
    expect(calls().filter(isComposeDown)).toEqual([]);
    expect(existsSync(prFile()), 'preview/pr exists').toBe(true);
    expect(textOf(prFile())).toBe('12\n');
    expect(existsSync(`${prFile()}.new`)).toBe(false);
    expect(hasWord(run.output, '12'), run.output).toBe(false);
    expect(run.lines).not.toContain(RESET);
  }

  /** DEPLOY-S-34: then an up of the same PR keeps the database. */
  function samePrUp(): void {
    const appEnvBefore = bytesOf(join(envDir('preview'), 'app.env'));
    const prBefore = bytesOf(prFile());
    clearLogs();
    const run = deploy(['up', 'preview', SHA_B, '12']);
    expect(run.status, run.output).toBe(0);
    expect(calls().filter(isComposeDown)).toEqual([]);
    expect(run.lines).not.toContain(RESET);
    expect(bytesOf(join(envDir('preview'), 'app.env')).equals(appEnvBefore)).toBe(true);
    expect(bytesOf(prFile()).equals(prBefore)).toBe(true);
  }

  it('DEPLOY-S-33: the first up records the PR, with no reset and nothing printed of it', () => {
    firstUp();
  });

  it('DEPLOY-S-34: an up of the same PR keeps the database and the record', () => {
    firstUp();
    samePrUp();
  });

  it('DEPLOY-S-35: an up of another PR empties the database first, then records the PR', () => {
    firstUp();
    samePrUp();
    const appEnvBefore = bytesOf(join(envDir('preview'), 'app.env'));
    const secrets = Object.values(appEnv('preview'));
    clearLogs();
    const run = deploy(['up', 'preview', SHA_B, '13']);
    expect(run.status, run.output).toBe(0);
    const log = calls();
    const inspect = log.findIndex(isInspect(SHA_B));
    const down = log.findIndex(isComposeDown);
    const up = log.findIndex(isComposeUp);
    expect(inspect).toBeGreaterThanOrEqual(0);
    expect(down).toBeGreaterThan(inspect);
    expect(up).toBeGreaterThan(down);
    expect(log.filter(isComposeDown)).toHaveLength(1);
    expectReset(log[down], SHA_B);
    expect(prRecords()).toEqual(['12\n']);
    expect(textOf(prFile())).toBe('13\n');
    expect(bytesOf(join(envDir('preview'), 'app.env')).equals(appEnvBefore)).toBe(true);
    expect(run.lines).toContain(RESET);
    expect(log.filter(isValidate)).toEqual([]);
    expect(log.filter(isReload)).toEqual([]);
    expect(hasWord(run.output, '12'), run.output).toBe(false);
    expect(hasWord(run.output, '13'), run.output).toBe(false);
    for (const secret of secrets) expect(run.output).not.toContain(secret);
  });

  it('DEPLOY-S-36: a failed reset keeps the record and touches nothing; the next up resets', () => {
    firstUp();
    samePrUp();
    const dir = envDir('preview');
    const before = {
      site: bytesOf(siteFile('preview')),
      appEnv: bytesOf(join(dir, 'app.env')),
      images: bytesOf(join(dir, 'images')),
    };
    clearLogs();
    const run = deploy(['up', 'preview', SHA_B, '13'], { FAKE_FAIL: 'compose down' });
    expect(run.status, run.output).toBe(1);
    expect(run.lines).toContain(NOT_EMPTIED);
    expect(run.lines).not.toContain(RESET);
    const downs = calls().filter(isComposeDown);
    expect(downs).toHaveLength(1);
    expectReset(downs[0], SHA_B);
    expect(textOf(prFile())).toBe('12\n');
    expect(calls().filter(isComposeUp)).toEqual([]);
    expect(calls().filter(isValidate)).toEqual([]);
    expect(calls().filter(isReload)).toEqual([]);
    expect(bytesOf(siteFile('preview')).equals(before.site)).toBe(true);
    expect(bytesOf(join(dir, 'app.env')).equals(before.appEnv)).toBe(true);
    expect(bytesOf(join(dir, 'images')).equals(before.images)).toBe(true);
    expect(existsSync(`${prFile()}.new`)).toBe(false);
    expect(existsSync(join(skillDir, 'preview.lock'))).toBe(false);

    clearLogs();
    const retry = deploy(['up', 'preview', SHA_B, '13']);
    expect(retry.status, retry.output).toBe(0);
    expect(calls().filter(isComposeDown)).toHaveLength(1);
    expect(textOf(prFile())).toBe('13\n');
  });

  it('DEPLOY-S-37: a missing or malformed record with app.env counts as another PR', () => {
    prepare('preview');
    writeFileSync(join(envDir('preview'), 'app.env'), 'AUTH_SECRET=placeholder\n', { mode: 0o600 });
    const run = deploy(['up', 'preview', SHA_A, '12']);
    expect(run.status, run.output).toBe(0);
    const log = calls();
    const down = log.findIndex(isComposeDown);
    expect(down).toBeGreaterThanOrEqual(0);
    expect(log.findIndex(isComposeUp)).toBeGreaterThan(down);
    expectReset(log[down], SHA_A);
    expect(prRecords()).toEqual(['absent']);
    expect(run.lines).toContain(RESET);
    expect(textOf(prFile())).toBe('12\n');

    writeFileSync(prFile(), 'abc\n');
    clearLogs();
    const malformed = deploy(['up', 'preview', SHA_B, '13']);
    expect(malformed.status, malformed.output).toBe(0);
    expect(calls().filter(isComposeDown)).toHaveLength(1);
    const switched = calls();
    const switchDown = switched.findIndex(isComposeDown);
    expect(switchDown).toBeGreaterThanOrEqual(0);
    expect(switched.findIndex(isComposeUp)).toBeGreaterThan(switchDown);
    expectReset(switched[switchDown], SHA_B);
    expect(prRecords()).toEqual(['abc\n']);
    expect(malformed.lines).toContain(RESET);
    expect(textOf(prFile())).toBe('13\n');
  });

  it('DEPLOY-S-37: (a) an image not loaded stops up before any reset, with no record', () => {
    prepare('preview');
    writeFileSync(join(envDir('preview'), 'app.env'), 'AUTH_SECRET=placeholder\n', { mode: 0o600 });
    const run = deploy(['up', 'preview', SHA_A, '12'], { FAKE_FAIL: 'image inspect' });
    expect(run.status, run.output).toBe(1);
    expect(run.lines).toContain(NOT_LOADED);
    expect(calls().filter(isCompose)).toEqual([]);
    expect(existsSync(prFile())).toBe(false);
  });

  it('DEPLOY-S-37: (b) an image not loaded on a PR switch keeps the record and the database', () => {
    prepare('preview');
    writeFileSync(join(envDir('preview'), 'app.env'), 'AUTH_SECRET=placeholder\n', { mode: 0o600 });
    writeFileSync(prFile(), '12\n');
    const run = deploy(['up', 'preview', SHA_B, '13'], { FAKE_FAIL: 'image inspect' });
    expect(run.status, run.output).toBe(1);
    expect(run.lines).toContain(NOT_LOADED);
    expect(calls().filter(isComposeDown)).toEqual([]);
    expect(textOf(prFile())).toBe('12\n');
  });

  it('DEPLOY-S-38: production never resets and never touches a pr file', () => {
    prepare('production');
    const stray = join(envDir('production'), 'pr');
    writeFileSync(stray, '99\n');
    const before = readFileSync(stray);
    for (const sha of [SHA_A, SHA_A, SHA_B]) {
      const run = expectUp('production', sha);
      expect(run.lines).not.toContain(RESET);
    }
    expect(calls().filter(isComposeDown)).toEqual([]);
    expect(existsSync(stray)).toBe(true);
    expect(readFileSync(stray).equals(before)).toBe(true);
  });
});

describe("isolation from the server's other apps", () => {
  const ALLOWED_SITES = [
    ...Object.keys(OTHER_SITES),
    'skill-scope.caddy',
    'skill-scope-preview.caddy',
  ];

  /** The runs of DEPLOY-S-27; after each, the other sites are untouched. */
  function runAll(): void {
    const before = Object.keys(OTHER_SITES).map((name) => {
      const path = join(sitesDir, name);
      return { name, bytes: readFileSync(path), mtime: statSync(path).mtimeMs };
    });
    const checkSites = (): void => {
      for (const { name, bytes, mtime } of before) {
        const path = join(sitesDir, name);
        expect(existsSync(path), name).toBe(true);
        expect(readFileSync(path).equals(bytes), name).toBe(true);
        expect(statSync(path).mtimeMs, name).toBe(mtime);
      }
      for (const name of readdirSync(sitesDir)) expect(ALLOWED_SITES, name).toContain(name);
    };
    prepare('production');
    prepare('preview');
    const runs: [string[], Extra, number][] = [
      [['up', 'production', SHA_A], {}, 0],
      // The failing validate comes first, while the preview has no site file, so validate runs.
      [['up', 'preview', SHA_B, '12'], { FAKE_FAIL: 'caddy validate' }, 1],
      [['up', 'preview', SHA_A, '12'], {}, 0],
      // A PR switch: the preview's compose down.
      [['up', 'preview', SHA_B, '13'], {}, 0],
    ];
    for (const [args, extra, status] of runs) {
      const run = deploy(args, extra);
      expect(run.status, `${args.join(' ')}: ${run.output}`).toBe(status);
      checkSites();
    }
  }

  it("DEPLOY-S-27: other sites' files are untouched", () => {
    runAll();
  });

  it('DEPLOY-S-28: docker is called only on its own projects, images and the edge', () => {
    prepare('production');
    const load = deploy(['load', 'production', SHA_A], {}, Buffer.from('image'));
    expect(load.status, load.output).toBe(0);
    runAll();
    const log = calls();
    expect(log.length).toBeGreaterThan(0);
    expect(log.some(isComposeUp)).toBe(true);
    expect(log.some(isComposeDown)).toBe(true);
    const image = /^skill-scope-web:[0-9a-f]{40}$/;
    for (const call of log) {
      const { args } = call;
      const named = args.slice(2).filter((t) => !t.startsWith('-'));
      const allowed =
        (args[0] === 'load' && args.slice(1).every((t) => t.startsWith('-'))) ||
        ((starts(call, 'image', 'inspect') || starts(call, 'image', 'rm')) &&
          named.length > 0 &&
          named.every((t) => image.test(t))) ||
        (starts(call, 'compose', '--project-name') &&
          ['skill-scope', 'skill-scope-preview'].includes(args[2] ?? '') &&
          (!isComposeDown(call) || args[2] === 'skill-scope-preview')) ||
        (args.length === 8 &&
          starts(call, 'exec', 'edge-caddy-1', 'caddy') &&
          ['validate', 'reload'].includes(args[3] ?? '') &&
          args.slice(4).join(' ') === CADDY_ARGS.join(' '));
      expect(allowed, call.line).toBe(true);
      for (const token of ['prune', '--rmi', 'restart', 'system']) {
        expect(args, call.line).not.toContain(token);
      }
      args.forEach((token, i) => {
        if (token === 'rm') expect(['network', 'volume'], call.line).not.toContain(args[i - 1]);
      });
    }
  });
});
