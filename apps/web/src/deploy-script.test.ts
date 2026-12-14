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
const NEVER_REMOVED = 'deploy: production is never removed';
const USAGE = 'deploy: usage: deploy.sh url|load|up|down';
const LOW_DISK = 'deploy: less than 10 GB free for Docker';
const NOT_LOADED = 'deploy: image not loaded';
const UNHEALTHY = 'deploy: the app did not become healthy';
const NOT_VALID = 'deploy: the edge config did not validate; nothing was reloaded';
const NOT_RELOADED = 'deploy: the edge did not reload';
const REMOVED = 'deploy: the environment was removed; nothing to do';

const OTHER_SITES: Record<string, string> = {
  'other.caddy': 'other.example {\n\trespond "other"\n}\n',
  'other.caddy.prev': 'other.example {\n\trespond "previous"\n}\n',
  'other.caddy.new': 'other.example {\n\trespond "next"\n}\n',
};

// The fake docker: one log line per call (arguments, DOCKER_HOST, IMAGE_SHA, WEB_ALIAS, tab
// separated); on caddy validate, one line of the Skill Scope site files then; `load` keeps its
// stdin; FAKE_FAIL names the one call that fails.
const FAKE_DOCKER = `#!/usr/bin/env bash
printf '%s\\t%s\\t%s\\t%s\\n' "$*" "\${DOCKER_HOST-<unset>}" "\${IMAGE_SHA-<unset>}" "\${WEB_ALIAS-<unset>}" >> "$FAKE_LOG"
call=other
case "$1 $2" in
  'image inspect') call='image inspect' ;;
  'image rm') call='image rm' ;;
  'load '*) call=load ;;
esac
if [ "$1" = compose ]; then
  for arg in "$@"; do [ "$arg" = up ] && call='compose up'; done
fi
if [ "$1" = exec ]; then
  for arg in "$@"; do
    [ "$arg" = validate ] && call='caddy validate'
    [ "$arg" = reload ] && call='caddy reload'
  done
fi
if [ "$call" = 'caddy validate' ]; then
  record=''
  for name in skill-scope.caddy skill-scope-pr-12.caddy; do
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

function clearLogs(): void {
  for (const name of ['docker.log', 'validate.log', 'df.log']) rmSync(file(name), { force: true });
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

function expectUp(env: string, sha: string, extra: Extra = {}): void {
  if (!existsSync(join(envDir(env), 'compose.yaml'))) prepare(env);
  const run = deploy(['up', env, sha], extra);
  expect(run.status, `up ${env}: ${run.output}`).toBe(0);
}

describe('names', () => {
  it('DEPLOY-S-01: url prints the hostname of each environment', () => {
    for (const [env, url] of [
      ['production', `https://skill-scope.${BASE_DOMAIN}`],
      ['pr-12', `https://pr-12.skill-scope.${BASE_DOMAIN}`],
      ['pr-1', `https://pr-1.skill-scope.${BASE_DOMAIN}`],
      ['pr-999999999', `https://pr-999999999.skill-scope.${BASE_DOMAIN}`],
    ] as const) {
      const run = deploy(['url', env]);
      expect(run.status, env).toBe(0);
      expect(run.stdout.replace(/\n$/, ''), env).toBe(url);
    }
    expect(calls()).toEqual([]);
  });

  it('DEPLOY-S-02: up writes exactly the site text, under the right name', () => {
    expectUp('pr-12', SHA_A);
    const preview = join(sitesDir, 'skill-scope-pr-12.caddy');
    expect(existsSync(preview)).toBe(true);
    expect(textOf(preview)).toBe(
      `# Skill Scope pr-12: written by deploy.sh (docs/dev/deploy.md)\npr-12.skill-scope.${BASE_DOMAIN} {\n\treverse_proxy skill-scope-pr-12-web:3000\n}\n`,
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
  /** Exit 2 with exactly `line`, nothing of `refused` in the output, no call, no file touched. */
  function expectRefused(args: string[], line: string, refused?: string): void {
    const skillBefore = snapshot(skillDir);
    const sitesBefore = snapshot(sitesDir);
    const run = deploy(args);
    expect(run.status, run.output).toBe(2);
    expect(run.output.trim()).toBe(line);
    if (refused) expect(run.output).not.toContain(refused);
    expect(calls()).toEqual([]);
    expect(dfCalls()).toEqual([]);
    expect(snapshot(skillDir)).toEqual(skillBefore);
    expect(snapshot(sitesDir)).toEqual(sitesBefore);
  }

  const BAD_ENVS = [
    'pr-0',
    'pr-012',
    'pr-abc',
    'pr-12;id',
    'pr-12 ',
    'pr-12\n',
    'pr-',
    'pr--1',
    'pr-1234567890',
    'staging',
    'production2',
    'PRODUCTION',
    '',
    undefined,
  ];
  const ENV_CASES = BAD_ENVS.flatMap((env) =>
    [['url'], ['load', SHA_A], ['up', SHA_A], ['down']].map(([command = '', ...rest]) => ({
      env,
      args: env === undefined ? [command] : [command, env, ...rest],
    })),
  );

  it.each(ENV_CASES)('DEPLOY-S-03: $args.0 with environment $env is refused', ({ env, args }) => {
    expectRefused(args, UNKNOWN_ENV, env);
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
      ['load', 'pr-12'],
    ].map((prefix) => ({ sha, args: sha === undefined ? prefix : [...prefix, sha] })),
  );

  it.each(SHA_CASES)('DEPLOY-S-04: $args.0 $args.1 with SHA $sha is refused', ({ sha, args }) => {
    expectRefused(args, NOT_A_SHA, sha);
  });

  it.each([
    { args: [], refused: undefined },
    { args: ['rollback', 'production'], refused: 'rollback' },
    { args: ['UP', 'production', SHA_A], refused: 'UP' },
  ])('DEPLOY-S-05: subcommand $args answers the usage line', ({ args, refused }) => {
    const skillBefore = snapshot(skillDir);
    const sitesBefore = snapshot(sitesDir);
    const run = deploy(args);
    expect(run.status, run.output).toBe(2);
    expect(run.lines).toHaveLength(1);
    expect(run.lines[0]?.startsWith(USAGE), run.output).toBe(true);
    if (refused !== undefined) expect(run.output).not.toContain(refused);
    expect(calls()).toEqual([]);
    expect(dfCalls()).toEqual([]);
    expect(snapshot(skillDir)).toEqual(skillBefore);
    expect(snapshot(sitesDir)).toEqual(sitesBefore);
  });

  it('DEPLOY-S-06: down production is refused and touches nothing', () => {
    prepare('production');
    writeFileSync(join(envDir('production'), 'images'), `${SHA_A}\n`);
    writeFileSync(join(envDir('production'), 'app.env'), 'AUTH_SECRET=kept\n', { mode: 0o600 });
    writeFileSync(siteFile('production'), siteText('production'));
    expectRefused(['down', 'production'], NEVER_REMOVED);
  });
});

describe('up', () => {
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

    expectUp('pr-12', SHA_A);
    const preview = appEnv('pr-12');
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

  it.each(['pr-12', 'production'])(
    'DEPLOY-S-09: up %s calls inspect, compose up, validate, reload in order',
    (env) => {
      prepare(env);
      const run = deploy(['up', env, SHA_A]);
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
    expectUp('pr-12', SHA_A);
    clearLogs();
    expectUp('pr-12', SHA_A);
    const log = calls();
    expect(log.length).toBeGreaterThan(0);
    expect(log.filter(isValidate)).toEqual([]);
    expect(log.filter(isReload)).toEqual([]);
    expect(log.filter(isImageRm)).toEqual([]);
    expect(imagesOf('pr-12')).toEqual([SHA_A]);
  });

  it('DEPLOY-S-11: a failed validate puts the old site file back and does not reload', () => {
    prepare('pr-12');
    const old = 'pr-12.old.example {\n\trespond "old"\n}\n';
    writeFileSync(siteFile('pr-12'), old);
    const run = deploy(['up', 'pr-12', SHA_A], { FAKE_FAIL: 'caddy validate' });
    expect(run.status, run.output).toBe(1);
    expect(run.lines).toContain(NOT_VALID);
    expect(existsSync(siteFile('pr-12'))).toBe(true);
    expect(textOf(siteFile('pr-12'))).toBe(old);
    expect(leftovers()).toEqual([]);
    expect(calls().filter(isValidate)).toHaveLength(1);
    expect(calls().filter(isReload)).toEqual([]);
    expect(run.output).not.toContain(HIDDEN);

    rmSync(siteFile('pr-12'));
    clearLogs();
    const fresh = deploy(['up', 'pr-12', SHA_A], { FAKE_FAIL: 'caddy validate' });
    expect(fresh.status, fresh.output).toBe(1);
    expect(fresh.lines).toContain(NOT_VALID);
    expect(existsSync(siteFile('pr-12'))).toBe(false);
    expect(leftovers()).toEqual([]);
    expect(calls().filter(isReload)).toEqual([]);
  });

  it('DEPLOY-S-12: a failed reload exits 1 with its line and no edge output', () => {
    prepare('pr-12');
    const run = deploy(['up', 'pr-12', SHA_A], { FAKE_FAIL: 'caddy reload' });
    expect(run.status, run.output).toBe(1);
    expect(run.lines).toContain(NOT_RELOADED);
    expect(run.output).not.toContain(HIDDEN);
  });

  it.each([
    { before: 'pr-12.old.example {\n\trespond "old"\n}\n', name: 'an old site file' },
    { before: undefined, name: 'no site file' },
  ])(
    'DEPLOY-S-29: a failed reload after a passing validate restores $name; a re-run reloads',
    ({ before }) => {
      prepare('pr-12');
      if (before !== undefined) writeFileSync(siteFile('pr-12'), before);
      const run = deploy(['up', 'pr-12', SHA_A], { FAKE_FAIL: 'caddy reload' });
      expect(run.status, run.output).toBe(1);
      expect(run.lines).toContain(NOT_RELOADED);
      expect(calls().filter(isValidate)).toHaveLength(1);
      if (before === undefined) expect(existsSync(siteFile('pr-12'))).toBe(false);
      else expect(textOf(siteFile('pr-12'))).toBe(before);
      expect(leftovers()).toEqual([]);

      clearLogs();
      expectUp('pr-12', SHA_A);
      expect(calls().filter(isValidate)).toHaveLength(1);
      expect(calls().filter(isReload)).toHaveLength(1);
      expect(textOf(siteFile('pr-12'))).toBe(siteText('pr-12'));
    },
  );

  it('DEPLOY-S-13: (a) compose failing leaves no site file and keeps the SHA on record', () => {
    prepare('pr-12');
    const run = deploy(['up', 'pr-12', SHA_A], { FAKE_FAIL: 'compose up' });
    expect(run.status, run.output).toBe(1);
    expect(run.lines).toContain(UNHEALTHY);
    expect(calls().some((c) => isCompose(c) && c.args.includes('ps'))).toBe(true);
    expect(existsSync(siteFile('pr-12'))).toBe(false);
    expect(calls().filter(isValidate)).toEqual([]);
    expect(calls().filter(isReload)).toEqual([]);
    expect(imagesOf('pr-12')).toEqual([SHA_A]);
  });

  it('DEPLOY-S-13: (b) compose failing on a new SHA removes no image and keeps the site', () => {
    expectUp('pr-12', SHA_A);
    expect(existsSync(siteFile('pr-12'))).toBe(true);
    const site = readFileSync(siteFile('pr-12'));
    clearLogs();
    const run = deploy(['up', 'pr-12', SHA_B], { FAKE_FAIL: 'compose up' });
    expect(run.status, run.output).toBe(1);
    expect(run.lines).toContain(UNHEALTHY);
    expect(imagesOf('pr-12')).toEqual([SHA_A, SHA_B]);
    expect(calls().filter(isImageRm)).toEqual([]);
    expect(readFileSync(siteFile('pr-12')).equals(site)).toBe(true);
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

  it.each(['production', 'pr-12'])(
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

      const failing = deploy(['up', env, SHA_A], { FAKE_FAIL: 'image rm' });
      expect(failing.status, failing.output).toBe(0);
    },
  );

  it('DEPLOY-S-16: a preview removed while up waited is not deployed again', () => {
    const run = deploy(['up', 'pr-12', SHA_A]);
    expect(run.status, run.output).toBe(0);
    expect(run.lines).toContain(REMOVED);
    expect(calls().some((c) => starts(c, 'image', 'rm', `skill-scope-web:${SHA_A}`))).toBe(true);
    expect(calls().filter(isCompose)).toEqual([]);
    expect(calls().filter(isValidate)).toEqual([]);
    expect(existsSync(siteFile('pr-12'))).toBe(false);
    expect(existsSync(envDir('pr-12'))).toBe(false);

    // Filtered out: production never takes that path.
    clearLogs();
    mkdirSync(envDir('production'));
    const production = deploy(['up', 'production', SHA_A]);
    expect(production.status, production.output).toBe(0);
    expect(production.lines).not.toContain(REMOVED);
    expect(calls().some(isComposeUp)).toBe(true);
    expect(calls().filter(isImageRm)).toEqual([]);
  });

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
    prepare('pr-12');
    const bytes = Buffer.from([0x1f, 0x8b, 0x00, 0xff, 0x0a, 0x41, 0x00, 0x42]);
    const run = deploy(['load', 'pr-12', SHA_A], {}, bytes);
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
    const exactly = deploy(['load', 'pr-12', SHA_A], { FAKE_DF_AVAIL: String(TEN_GB_KB) }, bytes);
    expect(exactly.status, exactly.output).toBe(0);
  });

  it('DEPLOY-S-20: under 10 GB free, load refuses before any docker call', () => {
    prepare('pr-12');
    const run = deploy(['load', 'pr-12', SHA_A], { FAKE_DF_AVAIL: String(TEN_GB_KB - 1) });
    expect(run.status, run.output).toBe(1);
    expect(run.lines).toContain(LOW_DISK);
    expect(calls()).toEqual([]);
  });

  it('DEPLOY-S-21: an image missing after the load exits 1', () => {
    prepare('pr-12');
    const run = deploy(['load', 'pr-12', SHA_A], { FAKE_FAIL: 'image inspect' }, Buffer.from('x'));
    expect(run.status, run.output).toBe(1);
    expect(run.lines).toContain(NOT_LOADED);
  });

  it('DEPLOY-S-31: a load records its SHA, so a down without any up removes the image', () => {
    prepare('pr-12');
    const first = deploy(['load', 'pr-12', SHA_A], {}, Buffer.from('image'));
    expect(first.status, first.output).toBe(0);
    expect(imagesOf('pr-12')).toEqual([SHA_A]);
    const again = deploy(['load', 'pr-12', SHA_A], {}, Buffer.from('image'));
    expect(again.status, again.output).toBe(0);
    expect(imagesOf('pr-12')).toEqual([SHA_A]);
    const other = deploy(['load', 'pr-12', SHA_B], {}, Buffer.from('image'));
    expect(other.status, other.output).toBe(0);
    expect(imagesOf('pr-12')).toEqual([SHA_A, SHA_B]);

    clearLogs();
    const down = deploy(['down', 'pr-12']);
    expect(down.status, down.output).toBe(0);
    for (const sha of [SHA_A, SHA_B]) {
      expect(calls().some((c) => starts(c, 'image', 'rm', `skill-scope-web:${sha}`))).toBe(true);
    }
    expect(existsSync(envDir('pr-12'))).toBe(false);
  });
});

describe('down', () => {
  it('DEPLOY-S-22: down removes one preview in order and nothing else', () => {
    expectUp('production', SHA_B);
    expectUp('pr-12', SHA_A);
    expectUp('pr-13', SHA_B);
    const kept = {
      production: snapshot(envDir('production')),
      pr13: snapshot(envDir('pr-13')),
      productionSite: textOf(siteFile('production')),
      pr13Site: textOf(siteFile('pr-13')),
    };
    clearLogs();
    const run = deploy(['down', 'pr-12']);
    expect(run.status, run.output).toBe(0);
    const log = calls();
    const validate = log.findIndex(isValidate);
    const reload = log.findIndex(isReload);
    const down = log.findIndex(isComposeDown);
    const rm = log.findIndex((c) => starts(c, 'image', 'rm', `skill-scope-web:${SHA_A}`));
    expect(validate).toBeGreaterThanOrEqual(0);
    expect(reload).toBeGreaterThan(validate);
    expect(down).toBeGreaterThan(reload);
    expect(rm).toBeGreaterThan(down);
    expect(validateRecords()[0]?.['skill-scope-pr-12.caddy']).toBe('absent');
    const dir = envDir('pr-12');
    const compose = log[down];
    expect(compose?.args.slice(0, 8)).toEqual([
      'compose',
      '--project-name',
      'skill-scope-pr-12',
      '--project-directory',
      dir,
      '--file',
      join(dir, 'compose.yaml'),
      'down',
    ]);
    expect(compose?.args).toContain('--volumes');
    expect(compose?.args).toContain('--remove-orphans');
    expect(compose?.imageSha).toBe(SHA_A);
    expect(compose?.webAlias).toBe('skill-scope-pr-12-web');
    expect(existsSync(siteFile('pr-12'))).toBe(false);
    expect(existsSync(dir)).toBe(false);
    expect({
      production: snapshot(envDir('production')),
      pr13: snapshot(envDir('pr-13')),
      productionSite: textOf(siteFile('production')),
      pr13Site: textOf(siteFile('pr-13')),
    }).toEqual(kept);
    expect(kept.pr13Site).toBe(siteText('pr-13'));
  });

  it('DEPLOY-S-23: down of a preview that is not there does nothing and exits 0', () => {
    const run = deploy(['down', 'pr-99']);
    expect(run.status, run.output).toBe(0);
    expect(calls().filter(isCompose)).toEqual([]);
    expect(calls().filter(isValidate)).toEqual([]);
    expect(calls().filter(isReload)).toEqual([]);
  });

  it('DEPLOY-S-24: down without an image record runs compose with IMAGE_SHA=none', () => {
    prepare('pr-12');
    // An environment that ran compose has its app.env (DEPLOY-S-30: without one, no compose).
    writeFileSync(join(envDir('pr-12'), 'app.env'), 'AUTH_SECRET=placeholder\n', { mode: 0o600 });
    const run = deploy(['down', 'pr-12']);
    expect(run.status, run.output).toBe(0);
    const downs = calls().filter(isComposeDown);
    expect(downs).toHaveLength(1);
    expect(downs[0]?.imageSha).toBe('none');
    expect(downs[0]?.webAlias).toBe('skill-scope-pr-12-web');
    expect(calls().filter(isImageRm)).toEqual([]);
  });

  it('DEPLOY-S-25: a failed validate after removing the site file stops down there', () => {
    expectUp('pr-12', SHA_A);
    clearLogs();
    const run = deploy(['down', 'pr-12'], { FAKE_FAIL: 'caddy validate' });
    expect(run.status, run.output).toBe(1);
    expect(run.lines).toContain(NOT_VALID);
    expect(existsSync(siteFile('pr-12'))).toBe(false);
    expect(calls().filter(isReload)).toEqual([]);
    expect(run.output).not.toContain(HIDDEN);
    expect(calls().filter(isComposeDown)).toEqual([]);
    expect(existsSync(envDir('pr-12'))).toBe(true);
  });

  it('DEPLOY-S-26: (a) a site file without a folder is removed, no compose', () => {
    writeFileSync(siteFile('pr-12'), siteText('pr-12'));
    const run = deploy(['down', 'pr-12']);
    expect(run.status, run.output).toBe(0);
    expect(existsSync(siteFile('pr-12'))).toBe(false);
    expect(calls().some(isValidate)).toBe(true);
    expect(calls().some(isReload)).toBe(true);
    expect(calls().filter(isCompose)).toEqual([]);
  });

  it('DEPLOY-S-26: (b) a folder with images but no compose.yaml is removed, no compose', () => {
    mkdirSync(envDir('pr-12'));
    writeFileSync(join(envDir('pr-12'), 'images'), `${SHA_A}\n`);
    const run = deploy(['down', 'pr-12']);
    expect(run.status, run.output).toBe(0);
    expect(calls().filter(isCompose)).toEqual([]);
    expect(calls().some((c) => starts(c, 'image', 'rm', `skill-scope-web:${SHA_A}`))).toBe(true);
    expect(existsSync(envDir('pr-12'))).toBe(false);
  });

  it('DEPLOY-S-30: a folder with compose.yaml but no app.env is removed without compose', () => {
    prepare('pr-12');
    writeFileSync(join(envDir('pr-12'), 'images'), `${SHA_A}\n`);
    const run = deploy(['down', 'pr-12']);
    expect(run.status, run.output).toBe(0);
    expect(calls().filter(isCompose)).toEqual([]);
    expect(calls().some((c) => starts(c, 'image', 'rm', `skill-scope-web:${SHA_A}`))).toBe(true);
    expect(existsSync(envDir('pr-12'))).toBe(false);
  });
});

describe("isolation from the server's other apps", () => {
  const ALLOWED_SITES = [
    ...Object.keys(OTHER_SITES),
    'skill-scope.caddy',
    'skill-scope-pr-12.caddy',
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
    prepare('pr-12');
    const runs: [string[], Extra, number][] = [
      [['up', 'production', SHA_A], {}, 0],
      // The failing validate comes first, while pr-12 has no site file, so validate runs.
      [['up', 'pr-12', SHA_B], { FAKE_FAIL: 'caddy validate' }, 1],
      [['up', 'pr-12', SHA_A], {}, 0],
      [['down', 'pr-12'], {}, 0],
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
          ['skill-scope', 'skill-scope-pr-12'].includes(args[2] ?? '')) ||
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
