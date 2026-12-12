import type { Occurrence, Problem } from '@skill-scope/report';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { countsText } from '../src/report-view.ts';
import type { ObjectKind, Summary } from '../src/report-view.ts';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card.tsx';

const KIND_TITLES: Record<ObjectKind, string> = {
  skill: 'Skill',
  subagent: 'Subagent',
  rule_file: 'Rule File',
};

function OccurrenceItem({ occurrence }: { occurrence: Occurrence }) {
  const { sessionId, labels, reason, cause, suggestion } = occurrence;
  return (
    <li className="flex flex-col gap-1">
      <p className="font-medium break-all">Session {sessionId}</p>
      <p>{labels.join(', ')}</p>
      <p className="break-words">{reason}</p>
      {cause !== undefined && <p className="break-words">Likely cause: {cause}</p>}
      {suggestion !== undefined && (
        <p className="break-words">
          Suggested change: {suggestion.change} Why: {suggestion.reason}
        </p>
      )}
    </li>
  );
}

function ProblemSection({ problem, number }: { problem: Problem; number: number }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="font-medium">Problem {number}</h2>
      {problem.quote === undefined ? (
        <p>Quote: none.</p>
      ) : (
        <pre className="rounded-md bg-muted p-2 whitespace-pre-wrap break-words">
          {problem.quote}
        </pre>
      )}
      <ul className="flex flex-col gap-3">
        {problem.occurrences.map((o, i) => (
          <OccurrenceItem key={i} occurrence={o} />
        ))}
      </ul>
    </section>
  );
}

// A detail page (docs/tech/web.md 1.7). Every value is rendered as React text, never as HTML;
// Grader failures and cannot_judge counts are not shown.
export function ObjectDetail(props: {
  kind: ObjectKind;
  name: string;
  summary: Summary | undefined;
}): ReactNode {
  const { kind, name, summary } = props;
  const kindTitle = KIND_TITLES[kind];
  return (
    <div className="flex flex-col gap-4">
      <Link href="/" className="text-sm underline-offset-4 hover:underline">
        All Evaluation Results
      </Link>
      {summary === undefined ? (
        <p>
          No Evaluation Result for this {kindTitle}. <span className="break-all">{name}</span>
        </p>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>
              <h1 className="break-all">
                {kindTitle} {name}
              </h1>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <p>{countsText(summary)}</p>
            {summary.problems.length === 0 ? (
              <p>No problems.</p>
            ) : (
              summary.problems.map((p, i) => <ProblemSection key={i} problem={p} number={i + 1} />)
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
