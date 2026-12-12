import type { ObjectSummary, Report, RuleFileSummary } from '@skill-scope/report';

export type ObjectKind = 'skill' | 'subagent' | 'rule_file';
export type Summary = ObjectSummary | RuleFileSummary;

/** The Skill or Subagent with this name, or the Rule File with this path. */
export function findObject(report: Report, kind: ObjectKind, key: string): Summary | undefined {
  if (kind === 'skill') return report.skills.find((s) => s.name === key);
  if (kind === 'subagent') return report.subagents.find((s) => s.name === key);
  return report.ruleFiles.find((r) => r.path === key);
}

/** "2 Sessions. invocation: unwarranted 1, missed 1. execution: followed 1." without cannot_judge. */
export function countsText(summary: Summary): string {
  const fields: [string, Partial<Record<string, number>>][] =
    'path' in summary
      ? [['adherence', summary.adherence]]
      : [
          ['invocation', summary.invocation],
          ['execution', summary.execution],
        ];
  const parts = [`${summary.sessions} ${summary.sessions === 1 ? 'Session' : 'Sessions'}.`];
  for (const [field, counts] of fields) {
    const entries = Object.entries(counts)
      .filter(([label]) => label !== 'cannot_judge')
      .map(([label, n]) => `${label} ${n ?? 0}`);
    if (entries.length > 0) parts.push(`${field}: ${entries.join(', ')}.`);
  }
  return parts.join(' ');
}
