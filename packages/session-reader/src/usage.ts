import type { Session, TokenUsage } from './session.js';

/** Summed usage of every response in the Session and its Subagent Sessions, at any depth. */
export function sessionTokenUsage(session: Session): TokenUsage {
  const total: TokenUsage = { input: 0, output: 0 };
  addSession(total, session);
  return total;
}

function addSession(total: TokenUsage, session: Session): void {
  for (const event of session.events) {
    if (event.type === 'assistant' && event.usage !== undefined) {
      const usage = event.usage;
      total.input += usage.input;
      total.output += usage.output;
      if (usage.cacheRead !== undefined) {
        total.cacheRead = (total.cacheRead ?? 0) + usage.cacheRead;
      }
      if (usage.cacheWrite !== undefined) {
        total.cacheWrite = (total.cacheWrite ?? 0) + usage.cacheWrite;
      }
    } else if (event.type === 'tool_call' && event.subagent !== undefined) {
      addSession(total, event.subagent.session);
    }
  }
  for (const subagent of session.unlinkedSubagents) addSession(total, subagent.session);
}
