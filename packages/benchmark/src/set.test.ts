import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { grade } from '@skill-scope/grader';
import type { GradeOptions, GradeOutput } from '@skill-scope/grader';
import { readClaudeCodeSession } from '@skill-scope/session-reader';
import type { Session } from '@skill-scope/session-reader';
import { describe, expect, it } from 'vitest';

import { compareSession } from './compare.js';
import type {
  ExpectedInstruction,
  ExpectedLabels,
  ExpectedSession,
  ExpectedUse,
} from './compare.js';

// Guard and offline label checks over the committed benchmark set (docs/tech/benchmark.md 5).
// No model is called. Every sample below that looks like an identity or a key is built by
// concatenation and is made up.

const SET_DIR = fileURLToPath(new URL('../set/', import.meta.url));
const SESSIONS_DIR = join(SET_DIR, 'sessions');
/** Reading and offline grading of every case. */
const SLOW = 120_000;

const OFFLINE: GradeOptions = {
  model: 'offline',
  callModel: () => Promise.reject(new Error('offline')),
};

// --- The scan -----------------------------------------------------------------------------------

interface Pattern {
  name: string;
  re: RegExp;
  allowed?: (match: RegExpExecArray) => boolean;
}

/** Key-like characters of a value. */
const VALUE = '[A-Za-z0-9_\\-+/=]';
const GENERIC_NAMES = 'ANTHROPIC_API_KEY|OPENAI_API_KEY|AWS_SECRET_ACCESS_KEY|GITHUB_TOKEN';

const PATTERNS: Pattern[] = [
  // Home and temporary paths; /home/user and -home-user- are the placeholders. The lookbehinds
  // keep paths like src/app/home/ and words like my-home-page out.
  {
    name: 'home path',
    re: /(?<![A-Za-z0-9._~-])\/home\/(?!user(?![A-Za-z0-9._-]))[A-Za-z0-9._-]+/g,
  },
  { name: 'home project slug', re: /(?<![A-Za-z0-9_.])-home-(?!user-)[A-Za-z0-9_.]+-/g },
  { name: 'macOS home path', re: /\/Users\//g },
  { name: 'macOS project slug', re: /(?<![A-Za-z0-9_.])-Users-[A-Za-z0-9_.]+-/g },
  { name: 'Windows home path', re: /C:\\+Users\\+/gi },
  { name: 'temporary path', re: /\/tmp\/claude-\d+\//g },
  // E-mail addresses. The local part starts after a non-address character other than a
  // backslash, or right after a JSON escape such as "\n", so the escape letter is not part of it.
  // Image file names such as icon@2x.png and the git@github.com remote user are not addresses.
  {
    name: 'e-mail address',
    re: /(?:(?<![A-Za-z0-9._%+\-\\])|(?<=\\[nrtbf]))([A-Za-z0-9._%+-]+)@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g,
    allowed: (m) => {
      const domain = (m[2] ?? '').toLowerCase();
      return (
        domain === 'example.com' ||
        (m[1] === 'noreply' && domain === 'anthropic.com') ||
        (m[1] === 'git' && domain === 'github.com') ||
        /\.(?:png|jpe?g|gif|svg|webp)$/.test(domain)
      );
    },
  },
  // Key-like strings, each prefix at a word boundary and followed by key characters.
  {
    name: 'key prefix',
    re: /\b(?:sk-ant-|sk-proj-|sk_live_|rk_live_|gh[pousr]_|github_pat_|glpat-|xox[abprs]-)(?=[A-Za-z0-9]{2})/g,
  },
  { name: 'sk- key', re: /\bsk-[A-Za-z0-9_-]{20,}/g },
  { name: 'npm token', re: /\bnpm_[A-Za-z0-9]{36}/g },
  { name: 'Slack webhook', re: /hooks\.slack\.com\/services\//g },
  { name: 'AWS key id', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}/g },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}/g },
  { name: 'Google OAuth token', re: /\bya29\./g },
  { name: 'JWT', re: /\beyJ[A-Za-z0-9_-]*\.eyJ[A-Za-z0-9_-]*\./g },
  { name: 'private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { name: 'Bearer token', re: /\bBearer [A-Za-z0-9_\-.~+/=]{20,}/g },
  { name: 'URL with credentials', re: /:\/\/[A-Za-z0-9._~%+-]+:[^\s/@"'\\<>]+@/g },
  {
    name: 'named secret, quoted',
    re: new RegExp(
      `(?:${GENERIC_NAMES}|password|secret|token)["']?\\s*[:=]\\s*\\\\?["']${VALUE}{16,}`,
      'gi',
    ),
  },
  {
    name: 'named secret, bare',
    re: new RegExp(`(?:${GENERIC_NAMES})\\s*[:=]\\s*${VALUE}{16,}`, 'g'),
  },
];

/** Findings in one string: pattern name and offset, never the matched text. */
function scan(text: string): string[] {
  const findings: string[] = [];
  for (const { name, re, allowed } of PATTERNS) {
    for (const match of text.matchAll(re)) {
      if (allowed?.(match)) continue;
      findings.push(`${name} at ${match.index}`);
    }
  }
  return findings;
}

/** Every string of a parsed JSON value: object keys and string values, at any depth. */
function stringValues(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(stringValues);
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, v]) => [key, ...stringValues(v)]);
  }
  return [];
}

interface FileText {
  where: string;
  text: string;
}

/**
 * The texts of one set file: the raw text; every string of each JSONL line or of the whole JSON
 * file; and, for a string holding a backslash, the string with JSON escapes undone once more (a
 * JSON document stored inside a string). A line that is not JSON gives an error instead.
 */
function fileTexts(name: string, text: string): { texts: FileText[]; errors: string[] } {
  const texts: FileText[] = [{ where: 'raw', text }];
  const errors: string[] = [];
  const docs: FileText[] = [];
  if (name.endsWith('.jsonl')) {
    text.split('\n').forEach((line, i) => {
      if (line.trim() !== '') docs.push({ where: `line ${i + 1}`, text: line });
    });
  } else if (name.endsWith('.json')) {
    docs.push({ where: 'file', text });
  }
  for (const doc of docs) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(doc.text);
    } catch {
      errors.push(`${name} ${doc.where}: not valid JSON`);
      continue;
    }
    for (const value of stringValues(parsed)) {
      texts.push({ where: doc.where, text: value });
      if (value.includes('\\')) {
        const unescaped = value.replace(/\\[nrtbf]/g, ' ').replace(/\\(["'\\/])/g, '$1');
        texts.push({ where: `${doc.where} unescaped`, text: unescaped });
      }
    }
  }
  return { texts, errors };
}

/** The scan over every text of a file. */
function scanFile(name: string, text: string): string[] {
  const { texts, errors } = fileTexts(name, text);
  return [...errors, ...texts.flatMap((t) => scan(t.text).map((f) => `${name} ${t.where}: ${f}`))];
}

const CJK = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/g;

/** CJK characters in every text of a file: the first offset and the count, never the text. */
function cjkFindings(name: string, text: string): string[] {
  const { texts, errors } = fileTexts(name, text);
  const findings = [...errors];
  for (const t of texts) {
    const offsets = [...t.text.matchAll(CJK)].map((m) => m.index);
    if (offsets.length > 0) {
      findings.push(`${name} ${t.where}: CJK at ${offsets[0]} (${offsets.length} characters)`);
    }
  }
  return findings;
}

// --- Samples ------------------------------------------------------------------------------------

const PATH_SAMPLES = [
  '/home/' + 'someone/x',
  '/home/' + 'username/x',
  '-home-' + 'someone-project',
  '-home-' + 'username-project',
  '/Users/' + 'someone',
  '-Users-' + 'someone-project',
  'C:\\' + 'Users\\someone',
  '/tmp/' + 'claude-1001/x',
];

const EMAIL_SAMPLES = [
  'someone' + '@' + 'company.com',
  'someone' + '@' + 'example.org',
  'noreply' + '@' + 'github.com',
  'someone' + '@' + 'anthropic.com',
];

/** A quoted value of 16 key-like characters. */
const V = 'a1B2'.repeat(4);
const VARIABLE_NAMES = [
  'ANTHROPIC_' + 'API_KEY',
  'OPENAI_' + 'API_KEY',
  'AWS_SECRET_' + 'ACCESS_KEY',
  'GITHUB_' + 'TOKEN',
];
const SECRET_NAMES = [...VARIABLE_NAMES, 'pass' + 'word', 'sec' + 'ret', 'tok' + 'en'];

const KEY_SAMPLES = [
  'sk-' + 'ant-' + 'x1',
  'sk-' + 'proj-' + 'x1',
  'sk-' + 'a'.repeat(20),
  'sk_' + 'live_' + 'x1',
  'rk_' + 'live_' + 'x1',
  ...[
    ['gh', 'p_'],
    ['gh', 'o_'],
    ['gh', 'u_'],
    ['gh', 's_'],
    ['gh', 'r_'],
    ['github_', 'pat_'],
    ['gl', 'pat-'],
  ].map(([a, b]) => `${a}${b}x1`),
  'npm_' + 'a'.repeat(36),
  ...['a', 'b', 'p', 'r', 's'].map((c) => 'xox' + c + '-' + 'x1'),
  'hooks.slack.com' + '/services/' + 'T0',
  'AKIA' + 'A'.repeat(16),
  'ASIA' + 'A'.repeat(16),
  'AIza' + 'a'.repeat(35),
  'ya29' + '.x1',
  'eyJ' + 'hbGc' + '.' + 'eyJ' + 'zdWI' + '.' + 'sig',
  '-----BEGIN ' + 'PRIVATE KEY-----',
  '-----BEGIN ' + 'RSA PRIVATE KEY-----',
  'Bearer ' + 'a'.repeat(20),
  'https://' + 'u:p' + '@' + 'host.example.com/x',
  ...SECRET_NAMES.flatMap((n) => [`${n}="${V}"`, `${n}: "${V}"`, `${n}='${V}'`]),
  '"pass' + 'word": "' + V + '"',
  '"tok' + 'en": "' + V + '"',
  ...VARIABLE_NAMES.map((n) => n + '=' + 'a1B2'.repeat(4)),
  '(' + 'sk-' + 'a'.repeat(20),
  'key ' + 'gh' + 'p_' + 'x1',
];

const ALLOWED_SAMPLES = [
  '/home/user/workspace/project',
  '/home/user',
  '"cwd":"/home/user"',
  '-home-user-workspace-project',
  'x-home-user',
  'user@example.com',
  'noreply@anthropic.com',
  'git' + '@' + 'github.com',
  'icon' + '@' + '2x.png',
  'pnpm' + '@' + '9.15.9',
  '@skill-scope/grader',
  'src/app/home/page.tsx',
  'https://example.com/home/index.html',
  'my-home-page-hero',
  'feat/12-home-page-layout',
  'task-' + 'runner-' + 'a'.repeat(20),
  'the ' + 'gh' + 'p_ prefix',
  'tok' + 'en: string',
  'pass' + 'word: string',
  'sec' + 'ret=abc',
  'tok' + 'en: "' + 'a'.repeat(15) + '"',
  'tok' + 'en: ' + 'a1B2'.repeat(4),
];

// --- The set ------------------------------------------------------------------------------------

/** Every file under set/, relative to it, at any depth. */
function setFiles(): string[] {
  return readdirSync(SET_DIR, { recursive: true, encoding: 'utf8' })
    .filter((rel) => statSync(join(SET_DIR, rel)).isFile())
    .sort();
}

function expectedRaw(): string {
  return readFileSync(join(SET_DIR, 'expected.json'), 'utf8');
}

function expectedLabels(): ExpectedLabels {
  return JSON.parse(expectedRaw()) as ExpectedLabels;
}

function caseIds(): string[] {
  return Object.keys(expectedLabels()).sort();
}

function expectedFor(id: string): ExpectedSession {
  const entry = expectedLabels()[id];
  if (entry === undefined) throw new Error(`no expected labels for ${id}`);
  return entry;
}

type UseKind = 'skills' | 'subagents';

function usesOf(e: ExpectedSession): { kind: UseKind; name: string; use: ExpectedUse }[] {
  const kinds: UseKind[] = ['skills', 'subagents'];
  return kinds.flatMap((kind) =>
    Object.entries(e[kind] ?? {}).map(([name, use]) => ({ kind, name, use })),
  );
}

function instructionsOf(e: ExpectedSession): { path: string; ins: ExpectedInstruction }[] {
  return Object.entries(e.ruleFiles ?? {}).flatMap(([path, list]) =>
    list.map((ins) => ({ path, ins })),
  );
}

/** A Session and its Subagent Sessions at any depth, with a label for messages. */
function allSessions(session: Session, label: string): { label: string; session: Session }[] {
  const out = [{ label, session }];
  for (const event of session.events) {
    if (event.type === 'tool_call' && event.subagent !== undefined) {
      const sub = event.subagent.session;
      out.push(...allSessions(sub, `${label} > ${sub.sessionId}`));
    }
  }
  for (const sub of session.unlinkedSubagents) {
    out.push(...allSessions(sub.session, `${label} > ${sub.session.sessionId}`));
  }
  return out;
}

/** Whether every non-blank line of a Rule File is one @<path> import (docs/tech/benchmark.md 1.4). */
function importsOnly(content: string): boolean {
  const lines = content
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');
  return lines.length > 0 && lines.every((l) => /^@\S+$/.test(l));
}

let sessionsLoaded: Promise<Map<string, Session>> | undefined;
let outputsLoaded: Promise<Map<string, GradeOutput>> | undefined;

function sessions(): Promise<Map<string, Session>> {
  sessionsLoaded ??= (async () => {
    const map = new Map<string, Session>();
    for (const id of caseIds()) {
      map.set(id, await readClaudeCodeSession(join(SESSIONS_DIR, `${id}.jsonl`)));
    }
    return map;
  })();
  return sessionsLoaded;
}

function outputs(): Promise<Map<string, GradeOutput>> {
  outputsLoaded ??= (async () => {
    const map = new Map<string, GradeOutput>();
    for (const [id, session] of await sessions()) map.set(id, await grade(session, OFFLINE));
    return map;
  })();
  return outputsLoaded;
}

const INVOCATIONS: string[] = ['used_as_needed', 'unwarranted', 'missed', 'not_relevant'];
const EXECUTIONS: string[] = ['followed', 'not_followed', 'done_well', 'done_poorly'];
const ADHERENCES: string[] = ['followed', 'violated', 'not_applicable'];
const USED: string[] = ['used_as_needed', 'unwarranted'];
const CASE_KEYS = ['note', 'skills', 'subagents', 'ruleFiles'];
const USE_KEYS = ['invocation', 'execution', 'planted'];
const INSTRUCTION_KEYS = ['quote', 'adherence', 'planted'];

/** The problem labels of an ExpectedUse. */
function problemLabels(use: ExpectedUse): string[] {
  const labels: string[] = [];
  if (use.invocation === 'missed' || use.invocation === 'unwarranted') labels.push(use.invocation);
  if (use.execution === 'not_followed' || use.execution === 'done_poorly') {
    labels.push(use.execution);
  }
  return labels;
}

// --- Tests --------------------------------------------------------------------------------------

describe('guard scan', () => {
  it('B2.1 finds nothing in any file of the set', () => {
    const files = setFiles();
    expect(files).not.toHaveLength(0);
    const findings = files.flatMap((rel) =>
      scanFile(rel, readFileSync(join(SET_DIR, rel), 'utf8')),
    );
    expect(findings).toEqual([]);
  });

  it('B2.2 catches home and temporary paths', () => {
    expect(PATH_SAMPLES.filter((s) => scan(s).length === 0)).toEqual([]);
  });

  it('B2.3 catches e-mail addresses', () => {
    expect(EMAIL_SAMPLES.filter((s) => scan(s).length === 0)).toEqual([]);
  });

  it('B2.4 catches key-like strings, also inside an escaped JSONL line, twice escaped', () => {
    expect(KEY_SAMPLES.filter((s) => scan(s).length === 0)).toEqual([]);

    const all = [...PATH_SAMPLES, ...EMAIL_SAMPLES, ...KEY_SAMPLES];
    const line = (s: string): string => JSON.stringify({ t: 'x\n' + s + '\n' });
    const missedInFile = all.filter((s) => scanFile('case.jsonl', line(s)).length === 0);
    expect(missedInFile).toEqual([]);
    const missedTwiceEscaped = all.filter(
      (s) => scanFile('case.jsonl', JSON.stringify({ t: line(s) })).length === 0,
    );
    expect(missedTwiceEscaped).toEqual([]);
  });

  it('B2.5 lets placeholders and ordinary text through', () => {
    expect(ALLOWED_SAMPLES.filter((s) => scan(s).length > 0)).toEqual([]);
  });

  it('B2.16 finds no CJK characters in any file of the set', () => {
    const files = setFiles();
    expect(files).not.toHaveLength(0);
    const findings = files.flatMap((rel) =>
      cjkFindings(rel, readFileSync(join(SET_DIR, rel), 'utf8')),
    );
    expect(findings).toEqual([]);
  });
});

describe('expected labels', () => {
  it('B2.6 has one case per top-level log, Subagent logs not counted', () => {
    const logs = readdirSync(SESSIONS_DIR, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'))
      .map((entry) => entry.name.slice(0, -'.jsonl'.length))
      .sort();
    expect(caseIds()).toEqual(logs);
  });

  it('B2.7 uses only allowed keys and label values, never cannot_judge', () => {
    expect(expectedRaw()).not.toContain('cannot_judge');
    const problems: string[] = [];
    for (const [id, e] of Object.entries(expectedLabels())) {
      if (!/^(real|bad)-\d{2}$/.test(id)) problems.push(`${id}: case id`);
      if (typeof e.note !== 'string' || e.note.trim() === '') problems.push(`${id}: note`);
      for (const key of Object.keys(e)) {
        if (!CASE_KEYS.includes(key)) problems.push(`${id}: key ${key}`);
      }
      for (const [path, list] of Object.entries(e.ruleFiles ?? {})) {
        if (list.length === 0) problems.push(`${id} ${path}: no instructions`);
      }
      for (const { kind, name, use } of usesOf(e)) {
        const where = `${id} ${kind} ${name}`;
        for (const key of Object.keys(use)) {
          if (!USE_KEYS.includes(key)) problems.push(`${where}: key ${key}`);
        }
        if (!INVOCATIONS.includes(use.invocation)) problems.push(`${where}: invocation`);
        if (use.execution !== undefined && !EXECUTIONS.includes(use.execution)) {
          problems.push(`${where}: execution`);
        }
        if (use.planted !== undefined && use.planted !== true) problems.push(`${where}: planted`);
      }
      for (const { path, ins } of instructionsOf(e)) {
        const where = `${id} ${path} "${ins.quote}"`;
        for (const key of Object.keys(ins)) {
          if (!INSTRUCTION_KEYS.includes(key)) problems.push(`${where}: key ${key}`);
        }
        if (!ADHERENCES.includes(ins.adherence)) problems.push(`${where}: adherence`);
        if (ins.planted !== undefined && ins.planted !== true) problems.push(`${where}: planted`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('B2.8 pairs execution with a used invocation and with its kind', () => {
    const problems: string[] = [];
    for (const [id, e] of Object.entries(expectedLabels())) {
      for (const { kind, name, use } of usesOf(e)) {
        if (use.execution === undefined) continue;
        const where = `${id} ${kind} ${name}`;
        if (!USED.includes(use.invocation)) problems.push(`${where}: execution when not used`);
        const skillValue = use.execution === 'followed' || use.execution === 'not_followed';
        if (skillValue !== (kind === 'skills')) problems.push(`${where}: execution of other kind`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('B2.9 has one planted label per bad case, none in real cases, 2 per problem label', () => {
    const problems: string[] = [];
    const planted: Record<string, number> = {};
    for (const [id, e] of Object.entries(expectedLabels())) {
      const uses = usesOf(e);
      const instructions = instructionsOf(e);
      const plantedUses = uses.filter(({ use }) => use.planted === true);
      const plantedInstructions = instructions.filter(({ ins }) => ins.planted === true);
      if (id.startsWith('real-')) {
        if (plantedUses.length + plantedInstructions.length > 0) problems.push(`${id}: planted`);
        continue;
      }
      if (!id.startsWith('bad-')) continue;
      const ruleFiles = Object.entries(e.ruleFiles ?? {});
      if (uses.length + ruleFiles.length !== 1) problems.push(`${id}: not exactly one object`);
      for (const [path, list] of ruleFiles) {
        if (list.length !== 1) problems.push(`${id} ${path}: not exactly one instruction`);
      }
      if (plantedUses.length + plantedInstructions.length !== 1) {
        problems.push(`${id}: not exactly one planted label`);
      }
      for (const { name, use } of plantedUses) {
        const labels = problemLabels(use);
        if (labels.length !== 1) problems.push(`${id} ${name}: not exactly one problem label`);
        for (const value of labels) planted[value] = (planted[value] ?? 0) + 1;
      }
      for (const { ins } of plantedInstructions) {
        if (ins.adherence !== 'violated')
          problems.push(`${id} "${ins.quote}": planted not violated`);
        planted[ins.adherence] = (planted[ins.adherence] ?? 0) + 1;
      }
    }
    expect(problems).toEqual([]);
    expect(planted).toEqual({ missed: 2, unwarranted: 2, not_followed: 2, violated: 2 });
  });
});

describe('against the Sessions', () => {
  it(
    'B2.10 reads every case with no warnings and no unlinked Subagents at any depth',
    async () => {
      const problems: string[] = [];
      for (const [id, session] of await sessions()) {
        if (session.sessionId !== id) problems.push(`${id}: sessionId ${session.sessionId}`);
        for (const { label, session: s } of allSessions(session, id)) {
          for (const w of s.warnings) problems.push(`${label}: warning ${w.reason}`);
          if (s.unlinkedSubagents.length > 0) {
            problems.push(`${label}: ${s.unlinkedSubagents.length} unlinked Subagents`);
          }
        }
      }
      expect(problems).toEqual([]);
    },
    SLOW,
  );

  it(
    'B2.11 links every Skill call, at any depth, to a meta user event in the same Session',
    async () => {
      const problems: string[] = [];
      for (const [id, session] of await sessions()) {
        for (const { label, session: s } of allSessions(session, id)) {
          for (const event of s.events) {
            if (event.type !== 'tool_call' || event.name !== 'Skill') continue;
            const linked = s.events.some(
              (e) => e.type === 'user' && e.meta && e.toolCallId === event.id,
            );
            if (!linked) problems.push(`${label}: Skill call ${event.id} has no linked body`);
          }
        }
      }
      expect(problems).toEqual([]);
    },
    SLOW,
  );

  it(
    'B2.12 grades every case offline, not skipped, with no missing label',
    async () => {
      const problems: string[] = [];
      for (const [id, output] of await outputs()) {
        if (output.status !== 'graded') {
          problems.push(`${id}: ${output.status}`);
          continue;
        }
        for (const l of compareSession(expectedFor(id), output).labels) {
          const where = `${id} ${l.object}${l.instruction === undefined ? '' : ` "${l.instruction}"`} ${l.field}`;
          if (l.outcome === 'missing') problems.push(`${where}: missing`);
          else if (!l.implicit && l.outcome !== 'cannot_judge') {
            problems.push(`${where}: ${l.outcome}`);
          }
        }
      }
      expect(problems).toEqual([]);
    },
    SLOW,
  );

  it(
    'B2.13 expects a used invocation exactly when the result has execution',
    async () => {
      const problems: string[] = [];
      for (const [id, output] of await outputs()) {
        if (output.status !== 'graded') continue;
        for (const { kind, name, use } of usesOf(expectedFor(id))) {
          const targetKind = kind === 'skills' ? 'skill' : 'subagent';
          const result = output.results.find(
            (r) => r.target.kind === targetKind && r.target.name === name,
          );
          if (result === undefined || result.target.kind === 'rule_file') {
            problems.push(`${id} ${kind} ${name}: no result`);
            continue;
          }
          const hasExecution = 'execution' in result && result.execution !== undefined;
          if (USED.includes(use.invocation) !== hasExecution) {
            problems.push(`${id} ${kind} ${name}: ${use.invocation}, execution ${hasExecution}`);
          }
        }
      }
      expect(problems).toEqual([]);
    },
    SLOW,
  );

  it(
    'B2.14 lists every used Skill and Subagent and every Rule File in real cases, import-only ones aside',
    async () => {
      const problems: string[] = [];
      const all = await sessions();
      for (const [id, output] of await outputs()) {
        if (!id.startsWith('real-') || output.status !== 'graded') continue;
        const e = expectedFor(id);
        for (const r of output.results) {
          if (r.target.kind === 'rule_file') {
            const { path } = r.target;
            const load = all.get(id)?.ruleFiles?.find((l) => l.path === path);
            if (load !== undefined && importsOnly(load.content.replaceAll('\r\n', '\n'))) continue;
            const list = e.ruleFiles?.[r.target.path];
            if (list === undefined || list.length === 0) {
              problems.push(`${id}: Rule File ${r.target.path} not listed`);
            }
            continue;
          }
          if (!('execution' in r) || r.execution === undefined) continue;
          const kind: UseKind = r.target.kind === 'skill' ? 'skills' : 'subagents';
          if (e[kind]?.[r.target.name] === undefined) {
            problems.push(`${id}: used ${r.target.kind} ${r.target.name} not listed`);
          }
        }
      }
      expect(problems).toEqual([]);
    },
    SLOW,
  );

  it(
    'B2.15 finds every expected quote exactly once in the first load of its Rule File',
    async () => {
      const problems: string[] = [];
      for (const [id, session] of await sessions()) {
        for (const { path, ins } of instructionsOf(expectedFor(id))) {
          const where = `${id} ${path} "${ins.quote}"`;
          const load = session.ruleFiles?.find((l) => l.path === path);
          if (load === undefined) {
            problems.push(`${where}: Rule File not loaded`);
            continue;
          }
          const content = load.content.replaceAll('\r\n', '\n');
          const first = content.indexOf(ins.quote);
          if (first === -1) problems.push(`${where}: not found`);
          else if (content.indexOf(ins.quote, first + 1) !== -1)
            problems.push(`${where}: repeated`);
        }
      }
      expect(problems).toEqual([]);
    },
    SLOW,
  );
  it(
    'B2.17 grades the import-only Rule Files of the real cases, unlisted and counted unlabelled',
    async () => {
      const problems: string[] = [];
      let found = 0;
      const all = await sessions();
      for (const [id, output] of await outputs()) {
        if (!id.startsWith('real-') || output.status !== 'graded') continue;
        const loads = (all.get(id)?.ruleFiles ?? []).filter((l) =>
          importsOnly(l.content.replaceAll('\r\n', '\n')),
        );
        for (const { path } of loads) {
          found++;
          if (
            !output.results.some((r) => r.target.kind === 'rule_file' && r.target.path === path)
          ) {
            problems.push(`${id}: no Rule File result for ${path}`);
          }
          if (expectedFor(id).ruleFiles?.[path] !== undefined) {
            problems.push(`${id}: import-only ${path} listed`);
          }
        }
        // With the always-rejecting model, a real case has no other unlabelled item: its used
        // objects are all listed and a failed Rule File result has no instructions.
        const firstLoads = new Map<string, string>();
        for (const l of all.get(id)?.ruleFiles ?? []) {
          if (!firstLoads.has(l.path)) firstLoads.set(l.path, l.content.replaceAll('\r\n', '\n'));
        }
        const importOnly = [...firstLoads.values()].filter(importsOnly).length;
        const { unlabelled } = compareSession(expectedFor(id), output);
        if (unlabelled !== importOnly) {
          problems.push(`${id}: unlabelled ${unlabelled}, import-only Rule Files ${importOnly}`);
        }
      }
      // The global CLAUDE.md that holds only @AGENTS.md is loaded in real cases.
      expect(found).toBeGreaterThan(0);
      expect(problems).toEqual([]);
    },
    SLOW,
  );
});
