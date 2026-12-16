import type { LabelField, Occurrence, Problem } from '@skill-scope/report';
import { SearchXIcon } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useMemo } from 'react';
import type { ReactNode } from 'react';
import { improvePrompt } from '../src/improve-prompt.ts';
import { labelCounts } from '../src/report-view.ts';
import type { DayNode, MachineNode } from '../src/report-tree.ts';
import type { FieldCounts, ObjectKind, Summary } from '../src/report-view.ts';
import { EmptyState } from './empty-state.tsx';
import { LabelBadge } from './label-badge.tsx';
import { CopyPromptButton } from './copy-prompt-button.tsx';
import { MachineName, machineText } from './machine-name.tsx';
import { NotUploadedNote } from './not-uploaded-note.tsx';
import { ProblemCount } from './report-list.tsx';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from './ui/breadcrumb.tsx';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card.tsx';

export const KIND_TITLES: Record<ObjectKind, string> = {
  skill: 'Skill',
  subagent: 'Subagent',
  rule_file: 'Rule File',
};

const FIELD_TITLES: Record<FieldCounts['field'], string> = {
  invocation: 'Invocation',
  execution: 'Execution',
  adherence: 'Adherence',
};

const TERM = 'text-xs text-muted-foreground';

// The stacked occurrence headings: larger and stronger than the panel's terms (web-design 5).
const HEADING = 'text-sm font-semibold';
const TEXT = 'leading-relaxed break-words';

// The field of each occurrence label: [invocation, execution?] or [adherence].
const OBJECT_FIELDS: LabelField[] = ['invocation', 'execution'];
const RULE_FILE_FIELDS: LabelField[] = ['adherence'];

function OccurrenceItem({ occurrence, ruleFile }: { occurrence: Occurrence; ruleFile: boolean }) {
  const { sessionId, labels, reason, cause, suggestion } = occurrence;
  const fields = ruleFile ? RULE_FILE_FIELDS : OBJECT_FIELDS;
  return (
    <div className="flex flex-col gap-3 border-t border-row-border pt-4">
      <div className="flex flex-col gap-1.5">
        <h3 className={HEADING}>
          Session <span className="font-mono break-all">{sessionId}</span>
        </h3>
        <div className="flex flex-wrap gap-1.5">
          {labels.map((label, i) => (
            <LabelBadge key={label} field={fields[i]} label={label} />
          ))}
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <h4 className={HEADING}>Reason</h4>
        <p className={TEXT}>{reason}</p>
      </div>
      {cause !== undefined && (
        <div className="flex flex-col gap-1">
          <h4 className={HEADING}>Likely cause</h4>
          <p className={TEXT}>{cause}</p>
        </div>
      )}
      {suggestion !== undefined && (
        <div className="flex flex-col gap-1">
          <h4 className={HEADING}>Suggested change</h4>
          <p className={TEXT}>{suggestion.change}</p>
          <p className={`${TEXT} text-muted-foreground`}>Why: {suggestion.reason}</p>
        </div>
      )}
    </div>
  );
}

function ProblemCard({
  problem,
  number,
  ruleFile,
}: {
  problem: Problem;
  number: number;
  ruleFile: boolean;
}) {
  return (
    <Card className="[--card-spacing:--spacing(4.5)]">
      <CardHeader>
        <CardTitle>
          <h2 className="text-sm font-semibold">Problem {number}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {problem.quote === undefined || problem.quote === '' ? (
          <p className="text-muted-foreground">Quote: none.</p>
        ) : (
          <pre className="rounded-r-md border-l-3 border-primary bg-quote-bg px-3.5 py-2.5 font-mono text-sm break-words whitespace-pre-wrap">
            {problem.quote}
          </pre>
        )}
        {problem.occurrences.map((o, i) => (
          <OccurrenceItem key={i} occurrence={o} ruleFile={ruleFile} />
        ))}
      </CardContent>
    </Card>
  );
}

/** The problems with only the occurrences that have uploaded text (reason not ''); problems left
 *  with none are dropped. leftOut is true when any occurrence was dropped (scope 4). */
function withText(problems: Problem[]): { shown: Problem[]; leftOut: boolean } {
  let leftOut = false;
  const shown: Problem[] = [];
  for (const problem of problems) {
    const occurrences = problem.occurrences.filter((o) => o.reason !== '');
    if (occurrences.length < problem.occurrences.length) leftOut = true;
    if (occurrences.length > 0) shown.push({ ...problem, occurrences });
  }
  return { shown, leftOut };
}

function Problems({ problems, ruleFile }: { problems: Problem[]; ruleFile: boolean }) {
  const { shown, leftOut } = withText(problems);
  if (shown.length === 0 && !leftOut) return <p className="text-muted-foreground">No problems.</p>;
  return (
    <>
      {leftOut && <NotUploadedNote />}
      {shown.map((p, i) => (
        <ProblemCard key={i} problem={p} number={i + 1} ruleFile={ruleFile} />
      ))}
    </>
  );
}

type Place = { machine: MachineNode; day: DayNode; clash: boolean } | 'all';

function Properties({
  kindTitle,
  summary,
  place,
}: {
  kindTitle: string;
  summary: Summary;
  place: Place | undefined;
}) {
  return (
    <aside className="rounded-lg border bg-card p-4 @min-[46rem]:sticky @min-[46rem]:top-6 @min-[46rem]:order-last @min-[46rem]:w-70 @min-[46rem]:shrink-0">
      <h2 className="text-xs tracking-[0.08em] text-muted-foreground uppercase">Properties</h2>
      <dl className="mt-3 grid grid-cols-[90px_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2.5">
        {place === 'all' && (
          <>
            <dt className={TERM}>Runtime</dt>
            <dd>All Runtimes</dd>
          </>
        )}
        {place !== undefined && place !== 'all' && (
          <>
            <dt className={TERM}>Runtime</dt>
            <dd className="min-w-0">
              <MachineName runtime={place.machine.runtime} clash={place.clash} />
            </dd>
            <dt className={TERM}>Day</dt>
            <dd className="font-mono">{place.day.day}</dd>
          </>
        )}
        <dt className={TERM}>Kind</dt>
        <dd>{kindTitle}</dd>
        <dt className={TERM}>Sessions</dt>
        <dd className="tabular-nums">{summary.sessions}</dd>
        {labelCounts(summary).map(({ field, counts }) => (
          <Fragment key={field}>
            <dt className={TERM}>{FIELD_TITLES[field]}</dt>
            <dd className="flex flex-wrap gap-1.5">
              {counts.map(({ label, n }) => (
                <LabelBadge key={label} field={field} label={label} n={n} />
              ))}
            </dd>
          </Fragment>
        ))}
        <dt className={TERM}>Problems</dt>
        <dd>
          <ProblemCount n={summary.problems.length} />
        </dd>
      </dl>
    </aside>
  );
}

/** The Copy prompt card, the properties panel and the problems of one object: shared by the
 *  detail pages and the details drawer. */
export function ObjectDetailBody({
  kind,
  name,
  summary,
  place,
}: {
  kind: ObjectKind;
  name: string;
  summary: Summary;
  place?: Place | undefined;
}): ReactNode {
  const kindTitle = KIND_TITLES[kind];
  // One machine's day only: "All Runtimes" has no one machine to name.
  const day = place === undefined || place === 'all' ? undefined : place;
  const runtime = day?.machine.runtime;
  const report = day?.day.report;
  // Built once per machine, day and object, not on every render ('' without problems).
  const prompt = useMemo(
    () =>
      runtime === undefined || report === undefined
        ? ''
        : improvePrompt(runtime, [report], { kind, key: name }),
    [runtime, report, kind, name],
  );
  return (
    // Two columns by its own width, not the viewport's: 46rem (736 px) of content is today's lg
    // switch on a page beside the sidebar, and the drawer is narrower, so it always stacks.
    <div className="@container flex flex-col gap-4.5">
      {day !== undefined && prompt !== '' && (
        <CopyPromptButton
          variant="card"
          label={`Copy prompt to fix this ${kindTitle} ${name} from ${machineText(day.machine.runtime, day.clash)} on ${day.day.day}`}
          explanation={`Paste this prompt into the coding agent on ${machineText(day.machine.runtime, day.clash)} and it will update this ${kindTitle} for you.`}
          text={`Copy prompt to fix this ${kindTitle}`}
          prompt={prompt}
        />
      )}
      <div className="flex flex-col gap-4.5 @min-[46rem]:flex-row @min-[46rem]:items-start">
        <Properties kindTitle={kindTitle} summary={summary} place={place} />
        <div className="flex min-w-0 flex-1 flex-col gap-4.5">
          <Problems problems={summary.problems} ruleFile={'path' in summary} />
        </div>
      </div>
    </div>
  );
}

// A detail page (docs/tech/web.md 1.7, web-design skill rules 10 and 11). Every value is rendered
// as React text, never as HTML; Grader failures and cannot_judge counts are not shown.
export function ObjectDetail(props: {
  kind: ObjectKind;
  name: string;
  summary: Summary | undefined;
  /** The machine and day shown, or all Runtimes; without it, no Runtime or Day row. */
  place?: Place;
}): ReactNode {
  const { kind, name, summary, place } = props;
  const kindTitle = KIND_TITLES[kind];
  return (
    <div className="flex flex-col gap-4.5">
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink asChild>
              <Link href="/results">Evaluation Results</Link>
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>{kindTitle}</BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem className="min-w-0">
            <BreadcrumbPage className="font-mono break-all">{name}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      {summary === undefined ? (
        <EmptyState icon={<SearchXIcon aria-hidden />}>
          No Evaluation Result for this {kindTitle}.{' '}
          <span className="font-mono break-all">{name}</span>
        </EmptyState>
      ) : (
        <>
          <h1 className="text-lg font-semibold break-all">{name}</h1>
          <ObjectDetailBody kind={kind} name={name} summary={summary} place={place} />
        </>
      )}
    </div>
  );
}
