#!/usr/bin/env node
// Stands in for the `claude` CLI in claude-cli.test.ts. Never calls a model or the network.
//
// FAKE_CLAUDE_MODE picks the behaviour (default 'success'). FAKE_CLAUDE_RECORD names a file that
// receives { pid, argv, cwd, cwdMode, apiKey } at start and the same plus { stdin } once stdin is
// read. The ANTHROPIC_API_KEY value is echoed to stderr in every mode, inside the stdout text in
// 'not-json' and 'exit1', and as an extra top-level field of the success JSON. A key without the
// test prefix (for example a real one) makes it exit 2 before it saves or echoes anything.
// 'grandchild' starts a detached process that inherits stdout and records its pid as
// grandchildPid, then hangs, so stdout stays open after the fake itself is killed.
import { spawn } from 'node:child_process';
import { statSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { setInterval } from 'node:timers';

const key = process.env.ANTHROPIC_API_KEY ?? '';
if (!key.startsWith('fake-model-key-for-tests-')) process.exit(2);

const mode = process.env.FAKE_CLAUDE_MODE ?? 'success';
const recordPath = process.env.FAKE_CLAUDE_RECORD;

const record = {
  pid: process.pid,
  argv: process.argv.slice(2),
  cwd: process.cwd(),
  cwdMode: statSync(process.cwd()).mode & 0o777,
  apiKey: key,
};

function save(extra) {
  if (recordPath) writeFileSync(recordPath, JSON.stringify({ ...record, ...extra }));
}

function print(value) {
  process.stdout.write(typeof value === 'string' ? value : JSON.stringify(value));
}

save({});
process.stderr.write(`fake claude stderr ${key}\n`);

if (mode === 'no-stdin') {
  // Exit at once without reading stdin, so a large prompt hits a closed pipe (EPIPE).
  process.exit(0);
}

let stdin = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) stdin += chunk;
save({ stdin });

const structuredOutput = { reason: 'Fake reason.', invocation: 'not_relevant', evidence: [] };
const modelUsage = {
  'fake-model-a': {
    inputTokens: 1,
    outputTokens: 2,
    cacheReadInputTokens: 3,
    cacheCreationInputTokens: 4,
  },
  'fake-model-b': {
    inputTokens: 5,
    outputTokens: 6,
    cacheReadInputTokens: 7,
    cacheCreationInputTokens: 8,
  },
};
const success = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: JSON.stringify(structuredOutput),
  structured_output: structuredOutput,
  modelUsage,
  total_cost_usd: 0.0123,
  fake_echo: key,
};

switch (mode) {
  case 'success':
    print(success);
    break;
  case 'no-usage': {
    const rest = { ...success };
    delete rest.modelUsage;
    print(rest);
    break;
  }
  case 'exit1':
    print(`fake failure ${key}`);
    process.exitCode = 1;
    break;
  case 'hang':
    setInterval(() => {}, 1000);
    break;
  case 'grandchild': {
    // The grandchild ends by itself after 30 s, in case a test fails to kill it.
    const grandchild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
      detached: true,
      stdio: ['ignore', 'inherit', 'ignore'],
    });
    save({ stdin, grandchildPid: grandchild.pid });
    setInterval(() => {}, 1000);
    break;
  }
  case 'sigterm':
    process.kill(process.pid, 'SIGTERM');
    break;
  case 'not-json':
    print(`not json ${key}`);
    break;
  case 'array':
    print('[]');
    break;
  case 'null':
    print('null');
    break;
  case 'assistant':
    print({ ...success, type: 'assistant' });
    break;
  case 'is-error':
    print({ ...success, is_error: true });
    break;
  case 'max-turns':
    print({ ...success, subtype: 'error_max_turns' });
    break;
  case 'bad-subtype':
    print({ ...success, subtype: 'Error: <script>' });
    break;
  case 'no-structured': {
    const rest = { ...success };
    delete rest.structured_output;
    print(rest);
    break;
  }
  default:
    process.stderr.write(`fake claude: unknown mode ${mode}\n`);
    process.exitCode = 2;
}
