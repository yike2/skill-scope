import type { ObjectSummary, Report, RuleFileSummary } from '@skill-scope/report';

export type ObjectKind = 'skill' | 'subagent' | 'rule_file';
export type Summary = ObjectSummary | RuleFileSummary;

/** The Skill or Subagent with this name, or the Rule File with this path. */
export function findObject(report: Report, kind: ObjectKind, key: string): Summary | undefined {
  void [report, kind, key];
  throw new Error('not implemented');
}

/** "2 Sessions. invocation: unwarranted 1, missed 1. execution: followed 1." without cannot_judge. */
export function countsText(summary: Summary): string {
  void summary;
  throw new Error('not implemented');
}
