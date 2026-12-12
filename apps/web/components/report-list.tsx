import type { Report } from '@skill-scope/report';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { countsText } from '../src/report-view.ts';
import type { Summary } from '../src/report-view.ts';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card.tsx';

interface Row {
  key: string;
  href: string;
  summary: Summary;
}

function problemsText(n: number): string {
  if (n === 0) return 'No problems';
  return n === 1 ? '1 problem' : `${n} problems`;
}

function KindCard({ title, rows }: { title: string; rows: Row[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{title}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-muted-foreground">None graded.</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {rows.map(({ key, href, summary }) => (
              <li key={key} className="flex flex-col gap-1">
                <Link
                  href={href}
                  className="font-medium break-all underline-offset-4 hover:underline"
                >
                  {key}
                </Link>
                <span className="text-muted-foreground">{countsText(summary)}</span>
                <span>{problemsText(summary.problems.length)}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

// The list page (docs/tech/web.md 1.7). Every value is rendered as React text, never as HTML.
export function ReportList({ report }: { report: Report }): ReactNode {
  const { skills, subagents, ruleFiles } = report;
  if (skills.length === 0 && subagents.length === 0 && ruleFiles.length === 0) {
    return <p>No Evaluation Results yet. They appear after the first grading run.</p>;
  }
  return (
    <div className="flex flex-col gap-4">
      <KindCard
        title="Skills"
        rows={skills.map((s) => ({
          key: s.name,
          href: `/skills/${encodeURIComponent(s.name)}`,
          summary: s,
        }))}
      />
      <KindCard
        title="Subagents"
        rows={subagents.map((s) => ({
          key: s.name,
          href: `/subagents/${encodeURIComponent(s.name)}`,
          summary: s,
        }))}
      />
      <KindCard
        title="Rule Files"
        rows={ruleFiles.map((r) => ({
          key: r.path,
          href: `/rule-files?path=${encodeURIComponent(r.path)}`,
          summary: r,
        }))}
      />
    </div>
  );
}
