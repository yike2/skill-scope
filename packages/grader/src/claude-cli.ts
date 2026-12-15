import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ModelRequest, ModelResponse, ModelUsage } from './result.ts';

// Every rejection is a fixed message with at most an exit code, a signal name or the CLI subtype
// (docs/tech/grader.md 1.6). Raw stdout and stderr are never kept, logged or put into an error:
// they can echo prompt text, environment values or credential fields.

type Obj = Record<string, unknown>;

/** The rejection of a call whose model the CLI refused as not available (docs/tech/grader.md 1.6). */
export const MODEL_NOT_AVAILABLE = 'claude: model not available';

/** True when stdout is a result object with `is_error: true` and `api_error_status: 404`. */
export function isModelNotAvailable(stdout: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return false;
  }
  return (
    isObj(parsed) &&
    parsed.type === 'result' &&
    parsed.is_error === true &&
    parsed.api_error_status === 404
  );
}

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function claudeArgs(request: ModelRequest): string[] {
  return [
    '-p',
    '--model',
    request.model,
    '--no-session-persistence',
    '--tools',
    '',
    '--safe-mode',
    '--setting-sources',
    'user',
    '--system-prompt',
    request.system,
    '--output-format',
    'json',
    '--json-schema',
    JSON.stringify(request.schema),
  ];
}

/** Runs the command without a shell, the prompt on stdin, and resolves to its exit code and stdout. */
function run(
  command: string,
  args: string[],
  input: string,
  cwd: string,
  timeoutMs: number,
): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ['pipe', 'pipe', 'ignore'] });
    let stdout = '';
    let timedOut = false;
    // On timeout, reject on 'exit', which comes once the killed child is gone; 'close' may never
    // come, because a grandchild can keep stdout open. Later settles of the promise are no-ops.
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
      child.stdout.destroy();
    }, timeoutMs);
    child.on('exit', () => {
      if (timedOut) reject(new Error('claude timed out'));
    });

    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(
        new Error(error.code === 'ENOENT' ? 'claude CLI not found' : 'claude could not start'),
      );
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (signal !== null) reject(new Error(`claude killed by ${signal}`));
      else resolve({ code, stdout });
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    // EPIPE when the CLI exits without reading stdin: the exit code decides the outcome.
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** The structured output, per-model usage and cost of the CLI's JSON; nothing else is kept. */
function parseClaudeOutput(stdout: string): ModelResponse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error('claude output is not a JSON object');
  }
  if (!isObj(parsed)) throw new Error('claude output is not a JSON object');
  if (parsed.type !== 'result') throw new Error('claude returned no structured output');
  if (parsed.is_error !== false || parsed.subtype !== 'success') {
    const { subtype } = parsed;
    const named =
      typeof subtype === 'string' && /^[a-z_]{1,40}$/.test(subtype) ? subtype : 'unknown';
    throw new Error(`claude reported an error: ${named}`);
  }
  if (parsed.structured_output === undefined) {
    throw new Error('claude returned no structured output');
  }
  const modelUsage = isObj(parsed.modelUsage) ? parsed.modelUsage : {};
  const usage: ModelUsage[] = Object.entries(modelUsage).map(([model, entry]) => {
    const u = isObj(entry) ? entry : {};
    return {
      model,
      input: count(u.inputTokens),
      output: count(u.outputTokens),
      cacheRead: count(u.cacheReadInputTokens),
      cacheWrite: count(u.cacheCreationInputTokens),
    };
  });
  const cost = parsed.total_cost_usd;
  // An unusable cost is left out, so the Grader counts it as 0 and reports it.
  if (typeof cost === 'number' && Number.isFinite(cost) && cost >= 0) {
    return { output: parsed.structured_output, usage, costUsd: cost };
  }
  return { output: parsed.structured_output, usage };
}

/** Runs `claude -p` (docs/tech/grader.md 2.2). Rejects with a fixed message when the call fails. */
export async function callClaudeCli(
  request: ModelRequest,
  options: { command?: string; timeoutMs?: number } = {},
): Promise<ModelResponse> {
  const { command = 'claude', timeoutMs = 600_000 } = options;
  // A fresh 0700 directory, so the CLI picks up no project files and leaves nothing behind.
  // Its error names the path, so it is replaced with a fixed message.
  const dir = await mkdtemp(join(tmpdir(), 'skill-scope-grader-')).catch(() => {
    throw new Error('claude could not start');
  });
  try {
    const { code, stdout } = await run(
      command,
      claudeArgs(request),
      request.prompt,
      dir,
      timeoutMs,
    );
    if (code === 0) return parseClaudeOutput(stdout);
    // On a failed exit stdout is read only for the refusal signal; nothing of it is kept.
    if (isModelNotAvailable(stdout)) throw new Error(MODEL_NOT_AVAILABLE);
    throw new Error(`claude exited with code ${String(code)}`);
  } finally {
    // A cleanup error names the path and must not replace the call's outcome.
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
