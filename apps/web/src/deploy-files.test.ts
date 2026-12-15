// Rules for the deploy files (#60, docs/dev/deploy.md): the image, the Compose file, deploy.sh and
// the deploy job of ci.yml that runs them. Plain text checks: no YAML parser is a dependency.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const DOCKERFILE = 'apps/web/Dockerfile';
const COMPOSE = 'apps/web/deploy/compose.yaml';
const DEPLOY_SCRIPT = 'apps/web/deploy/deploy.sh';
const CI = '.github/workflows/ci.yml';
const WORKFLOWS = '.github/workflows';
const TEARDOWN = '.github/workflows/preview-teardown.yml';
const SAME_REPO = 'github.event.pull_request.head.repo.full_name == github.repository';

/** The file's text; asserts first that it exists, so a missing file fails as an assertion. */
function read(path: string): string {
  const full = join(ROOT, path);
  expect(existsSync(full), `${path} exists`).toBe(true);
  return existsSync(full) ? readFileSync(full, 'utf8') : '';
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

/** The text of job `name` under `jobs:`: from `  name:` to the next job or top-level key. */
function jobText(workflow: string, name: string): string {
  const lines = workflow.split('\n');
  const start = lines.findIndex((line) => line === `  ${name}:` || line.startsWith(`  ${name}: `));
  if (start === -1) return '';
  const end = lines.findIndex(
    (line, i) => i > start && line.trim() !== '' && indentOf(line) <= 2 && !line.startsWith('  #'),
  );
  return lines.slice(start, end === -1 ? undefined : end).join('\n');
}

/** The deploy job of ci.yml; asserts it is there. */
function deployJob(): string {
  const job = jobText(read(CI), 'deploy');
  expect(job, 'the deploy job in ci.yml').not.toBe('');
  return job;
}

/**
 * Each value of key `key` (e.g. `run`, `if`): a one-line value, or the lines after a block
 * indicator (`|`, `>`, with `-`/`+`) indented deeper than the key, joined by newlines.
 */
function valuesOf(text: string, key: string): string[] {
  const lines = text.split('\n');
  const values: string[] = [];
  const keyRe = new RegExp(`^(\\s*(?:- )?)${key}:(?:\\s+(.*))?$`);
  lines.forEach((line, i) => {
    const match = keyRe.exec(line);
    if (match === null) return;
    const column = (match[1] ?? '').length;
    const value = (match[2] ?? '').trim();
    const block: string[] = [];
    for (const next of lines.slice(i + 1)) {
      if (next.trim() !== '' && indentOf(next) <= column) break;
      block.push(next);
    }
    if (/^[|>][-+0-9]*(\s+#.*)?$/.test(value)) values.push(block.join('\n'));
    else values.push([value, ...block].join('\n'));
  });
  return values;
}

/** `${{` inside any `run:` value of the text. */
function runsWithExpressions(text: string): string[] {
  return valuesOf(text, 'run').filter((value) => value.includes('${{'));
}

const SECRET_LINE = /^\s*([A-Z][A-Z0-9_]*): \$\{\{ secrets\.([A-Z][A-Z0-9_]*) \}\}\s*$/;

/** Lines holding `${{ secrets.` that are not `NAME: ${{ secrets.NAME }}` directly under `env:`. */
function badSecretLines(text: string): string[] {
  const lines = text.split('\n');
  return lines.filter((line, i) => {
    if (!/\$\{\{\s*secrets\./.test(line)) return false;
    const match = SECRET_LINE.exec(line);
    if (match === null || match[1] !== match[2]) return true;
    const parent = lines
      .slice(0, i)
      .reverse()
      .find((above) => above.trim() !== '' && indentOf(above) < indentOf(line));
    return parent === undefined || !/^\s*(- )?env:\s*$/.test(parent);
  });
}

/** An image reference with an exact `x.y.z` tag, optionally followed by a variant. */
function exactTag(image: string): boolean {
  return /^[a-z0-9][a-z0-9._/-]*:\d+\.\d+\.\d+(-[A-Za-z0-9.-]+)?$/.test(image);
}

/** The images of the Dockerfile's FROM lines, skipping the names of earlier stages. */
function baseImages(dockerfile: string): string[] {
  const stages: string[] = [];
  const images: string[] = [];
  for (const line of dockerfile.split('\n')) {
    const match = /^\s*FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i.exec(line);
    if (match === null) continue;
    const image = match[1] ?? '';
    if (!stages.includes(image.toLowerCase())) images.push(image);
    if (match[2] !== undefined) stages.push(match[2].toLowerCase());
  }
  return images;
}

/** Top-level `services:` entries of a Compose file: name and the text of its block. */
function services(compose: string): { name: string; text: string }[] {
  const lines = compose.split('\n');
  const start = lines.findIndex((line) => /^services:\s*$/.test(line));
  if (start === -1) return [];
  const found: { name: string; text: string }[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    if (indentOf(line) === 0) break;
    const match = /^ {2}([A-Za-z0-9._-]+):\s*$/.exec(line);
    if (match !== null) found.push({ name: match[1] ?? '', text: '' });
    else {
      const last = found.at(-1);
      if (last !== undefined) last.text += line + '\n';
    }
  }
  return found;
}

describe('the checks themselves', () => {
  it('DEPLOY-F-01 (the check): refuse loose image tags and accept exact ones', () => {
    for (const image of [
      'node',
      'node:latest',
      'node:22',
      'node:22-slim',
      'node:22.22-bookworm-slim',
    ]) {
      expect(exactTag(image), image).toBe(false);
    }
    expect(exactTag('node:22.22.2-bookworm-slim')).toBe(true);
    expect(exactTag('postgres:19.0.1')).toBe(true);
    expect(baseImages('FROM node:22.22.2-bookworm-slim AS base\nFROM base AS build\n')).toEqual([
      'node:22.22.2-bookworm-slim',
    ]);
  });

  it('DEPLOY-F-12 (the check): find ${{ in every shape of run: value', () => {
    const job = [
      '  deploy:',
      '    steps:',
      '      - run: echo ${{ github.head_ref }}',
      '      - name: block',
      '        run: |',
      '          echo fine',
      '          echo ${{ github.event.pull_request.title }}',
      '      - name: folded',
      '        run: >-',
      '          echo ${{ github.head_ref }}',
      '      - name: env is fine',
      '        env:',
      '          REF: ${{ github.head_ref }}',
      '        run: echo "$REF"',
    ].join('\n');
    expect(runsWithExpressions(job)).toHaveLength(3);
    expect(valuesOf(job, 'run')).toHaveLength(4);
  });

  it('DEPLOY-F-11 (the check): refuse secrets outside env: lines of the NAME: ${{ secrets.NAME }} shape', () => {
    const text = [
      '    steps:',
      '      - env:',
      '          DEPLOY_SSH_KEY: ${{ secrets.DEPLOY_SSH_KEY }}',
      '        run: |',
      '          echo ${{ secrets.DEPLOY_SSH_KEY }}',
      '      - uses: some/action@0123456789abcdef0123456789abcdef01234567',
      '        with:',
      '          key: ${{ secrets.DEPLOY_SSH_KEY }}',
      '      - env:',
      '          KEY: ${{ secrets.DEPLOY_KNOWN_HOSTS }}',
    ].join('\n');
    expect(badSecretLines(text)).toEqual([
      '          echo ${{ secrets.DEPLOY_SSH_KEY }}',
      '          key: ${{ secrets.DEPLOY_SSH_KEY }}',
      '          KEY: ${{ secrets.DEPLOY_KNOWN_HOSTS }}',
    ]);
  });
});

describe('Dockerfile', () => {
  it('DEPLOY-F-01: every base image uses an exact x.y.z tag', () => {
    const images = baseImages(read(DOCKERFILE));
    expect(images.length).toBeGreaterThan(0);
    for (const image of images) expect(exactTag(image), image).toBe(true);
  });

  it('DEPLOY-F-02: the Node major of the node: image equals .nvmrc', () => {
    const nvmrc = read('.nvmrc').trim();
    const node = baseImages(read(DOCKERFILE)).filter((image) => image.startsWith('node:'));
    expect(node.length).toBeGreaterThan(0);
    for (const image of node) expect(/^node:(\d+)\./.exec(image)?.[1], image).toBe(nvmrc);
  });

  it('DEPLOY-F-03: the image never uses the mock or the seed', () => {
    const text = read(DOCKERFILE);
    expect(text).not.toContain('USE_MOCK');
    expect(text).not.toMatch(/seed/i);
  });
});

describe('compose.yaml', () => {
  it('DEPLOY-F-04: Postgres is postgres:19.0, the tag of the CI service', () => {
    const compose = read(COMPOSE);
    const ciTags = [...read(CI).matchAll(/image:\s*(postgres:\S+)/g)].map((m) => m[1]);
    expect(ciTags).toEqual(['postgres:19.0']);
    const tags = [...compose.matchAll(/image:\s*['"]?(postgres:[^\s'"]+)/g)].map((m) => m[1]);
    expect(tags).toEqual(ciTags);
  });

  it('DEPLOY-F-05: no published ports, no mock, no seed', () => {
    const text = read(COMPOSE);
    expect(text).not.toMatch(/^\s*ports:/m);
    expect(text).not.toContain('USE_MOCK');
    expect(text).not.toMatch(/seed/i);
  });

  it('DEPLOY-F-06: both services have mem_limit and cpus; none is named web', () => {
    const found = services(read(COMPOSE));
    expect(found).toHaveLength(2);
    for (const { name, text } of found) {
      expect(name).not.toBe('web');
      expect(text, name).toMatch(/^\s+mem_limit:\s*\S+/m);
      expect(text, name).toMatch(/^\s+cpus:\s*\S+/m);
    }
  });

  it('DEPLOY-F-14: every service rotates its logs (logging with max-size and max-file)', () => {
    const found = services(read(COMPOSE));
    expect(found.length).toBeGreaterThan(0);
    for (const { name, text } of found) {
      expect(text, name).toMatch(/^\s+logging:\s*$/m);
      expect(text, name).toMatch(/^\s+max-size:\s*['"]?\d+[kmg]?['"]?\s*$/m);
      expect(text, name).toMatch(/^\s+max-file:\s*['"]?\d+['"]?\s*$/m);
    }
  });
});

describe('deploy.sh', () => {
  it('DEPLOY-F-07: bash, strict mode, umask 077, no trace, no mock, no seed', () => {
    const text = read(DEPLOY_SCRIPT);
    expect(text.split('\n')[0]).toBe('#!/usr/bin/env bash');
    expect(text).toMatch(/^set -euo pipefail$/m);
    expect(text).toMatch(/^umask 077$/m);
    expect(text).not.toMatch(/set\s+-[a-wyz]*x/);
    expect(text).not.toContain('xtrace');
    expect(text).not.toContain('bash -x');
    expect(text).not.toContain('USE_MOCK');
    expect(text).not.toMatch(/seed/i);
  });
});

describe('workflows', () => {
  it('DEPLOY-F-08: the deploy job needs the ci job', () => {
    expect(deployJob()).toMatch(/^ {4}needs: (ci|\[ci\])\s*$/m);
  });

  it('DEPLOY-F-09: deploys run only for main and same-repo PRs, never pull_request_target', () => {
    const deployIf = valuesOf(deployJob(), 'if').slice(0, 1);
    expect(deployIf).toHaveLength(1);
    expect(deployIf[0]).toContain(SAME_REPO);
    expect(deployIf[0]).toContain("github.ref == 'refs/heads/main'");
    expect(read(CI)).not.toContain('pull_request_target');
  });

  it('DEPLOY-F-11: secrets appear only as NAME: ${{ secrets.NAME }} env lines', () => {
    const job = deployJob();
    for (const secret of ['DEPLOY_SSH_KEY', 'DEPLOY_KNOWN_HOSTS']) {
      expect(job, secret).toMatch(
        new RegExp(`^\\s+${secret}: \\$\\{\\{ secrets\\.${secret} \\}\\}\\s*$`, 'm'),
      );
    }
    expect(badSecretLines(job)).toEqual([]);
  });

  it('DEPLOY-F-12: no run: value interpolates ${{ … }} into a shell', () => {
    const job = deployJob();
    expect(valuesOf(job, 'run').length).toBeGreaterThan(0);
    expect(runsWithExpressions(job)).toEqual([]);
  });

  it('DEPLOY-F-13: the deploy job checks the host key', () => {
    const job = deployJob();
    expect(job).toContain('StrictHostKeyChecking yes');
    expect(job).not.toMatch(/StrictHostKeyChecking(\s+|\s*=\s*)no/i);
  });

  it('DEPLOY-F-15: no teardown workflow and no workflow runs deploy.sh down', () => {
    expect(existsSync(join(ROOT, TEARDOWN)), `${TEARDOWN} is gone`).toBe(false);
    const files = readdirSync(join(ROOT, WORKFLOWS));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(readFileSync(join(ROOT, WORKFLOWS, file), 'utf8'), file).not.toContain(
        'deploy.sh down',
      );
    }
  });

  it('DEPLOY-F-16: every PR deploy shares one preview concurrency group, never cancelled', () => {
    const concurrency = valuesOf(deployJob(), 'concurrency')[0] ?? '';
    expect(concurrency, 'the concurrency block of the deploy job').not.toBe('');
    const group = valuesOf(concurrency, 'group');
    expect(group).toHaveLength(1);
    expect(group[0]).toContain('deploy-preview');
    expect(group[0]).not.toContain('pull_request.number');
    expect(valuesOf(concurrency, 'cancel-in-progress')).toEqual(['false']);
  });
});
