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

const LABELS: Record<Label, { text: string; tone: Tone }> = {
  used_as_needed: { text: 'used as needed', tone: 'good' },
  unwarranted: { text: 'unwarranted', tone: 'bad' },
  missed: { text: 'missed', tone: 'bad' },
  not_relevant: { text: 'not relevant', tone: 'neutral' },
  followed: { text: 'followed', tone: 'good' },
  not_followed: { text: 'not followed', tone: 'bad' },
  done_well: { text: 'done well', tone: 'good' },
  done_poorly: { text: 'done poorly', tone: 'bad' },
  violated: { text: 'violated', tone: 'bad' },
  not_applicable: { text: 'not applicable', tone: 'neutral' },
  cannot_judge: { text: 'cannot judge', tone: 'neutral' },
};

/** The fields with counts, as the default Markdown lists them: cannot_judge and empty fields left out. */
export function labelCounts(summary: Summary): FieldCounts[] {
  const fields: [FieldCounts['field'], Partial<Record<Label, number>>][] =
    'path' in summary
      ? [['adherence', summary.adherence]]
      : [
          ['invocation', summary.invocation],
          ['execution', summary.execution],
        ];
  return fields
    .map(([field, counts]) => ({
      field,
      counts: (Object.entries(counts) as [Label, number][])
        .filter(([label]) => label !== 'cannot_judge')
        .map(([label, n]) => ({ label, n })),
    }))
    .filter((f) => f.counts.length > 0);
}

/** "not applicable" for not_applicable. */
export function labelText(label: Label): string {
  return LABELS[label].text;
}

export function labelTone(label: Label): Tone {
  return LABELS[label].tone;
}
