#!/usr/bin/env node
// Stands in for the `claude` CLI in claude-cli.test.ts. Never calls a model or the network.
//
// FAKE_CLAUDE_MODE picks the behaviour (default 'success'). FAKE_CLAUDE_RECORD names a file that
// receives { pid, argv, cwd, cwdMode, apiKey } at start and the same plus { stdin } once stdin is
// read. The ANTHROPIC_API_KEY value is echoed to stderr in every mode, inside the stdout text in
// 'not-json' and 'exit1', and as an extra top-level field of the success JSON. A key without the
// test prefix (for example a real one) makes it exit 2 before it saves or echoes anything.
// The success JSON carries total_cost_usd 0.0123; the cost-* and no-cost modes replace or remove
// it, and 'cost-infinite' writes it as the raw text 1e400, which JSON.parse reads as Infinity.
// 'grandchild' starts a detached process that inherits stdout and records its pid as
// grandchildPid, then hangs, so stdout stays open after the fake itself is killed.
// 'model-not-found' exits 1 with the result object Claude Code 2.1.329 printed for an unknown
// model (docs/tech/grader.md 2.2): is_error true, api_error_status 404, its result text holding
// the key. 'rate-limited' is the same with status 429.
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

const notFound = {
  type: 'result',
  subtype: 'success',
  is_error: true,
  api_error_status: 404,
  api_error_type: 'not_found_error',
  terminal_reason: 'api_error',
  result: `There's an issue with the selected model (${key}). It may not exist or you may not have access to it. Run --model to pick a different model.`,
  total_cost_usd: 0,
  modelUsage: {},
};

switch (mode) {
  case 'model-not-found':
    print(notFound);
    process.exitCode = 1;
    break;
  case 'rate-limited':
    print({ ...notFound, api_error_status: 429, api_error_type: 'rate_limit_error' });
    process.exitCode = 1;
    break;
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
  case 'no-cost': {
    const rest = { ...success };
    delete rest.total_cost_usd;
    print(rest);
    break;
  }
  case 'cost-string':
    print({ ...success, total_cost_usd: '0.5' });
    break;
  case 'cost-negative':
    print({ ...success, total_cost_usd: -1 });
    break;
  case 'cost-null':
    print({ ...success, total_cost_usd: null });
    break;
  case 'cost-infinite': {
    // JSON.stringify cannot write a number that parses to Infinity, so the text is joined by hand.
    const rest = { ...success };
    delete rest.total_cost_usd;
    print(`${JSON.stringify(rest).slice(0, -1)},"total_cost_usd":1e400}`);
    break;
  }
  case 'cost-zero':
    print({ ...success, total_cost_usd: 0 });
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
