import type { ObjectSummary, Occurrence, Report, RuleFileSummary } from '@skill-scope/report';

export type ObjectKind = 'skill' | 'subagent' | 'rule_file';
export type Summary = ObjectSummary | RuleFileSummary;
export type Label = Occurrence['labels'][number];
export type Tone = 'bad' | 'good' | 'neutral';

export interface FieldCounts {
  field: 'invocation' | 'execution' | 'adherence';
  /** Report order, without cannot_judge. */
  counts: { label: Label; n: number }[];
}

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

/** The fields with counts, as the default Markdown lists them: cannot_judge and empty fields left out. */
export function labelCounts(summary: Summary): FieldCounts[] {
  void summary;
  throw new Error('not implemented');
}

/** "not applicable" for not_applicable. */
export function labelText(label: Label): string {
  void label;
  throw new Error('not implemented');
}

export function labelTone(label: Label): Tone {
  void label;
  throw new Error('not implemented');
}
