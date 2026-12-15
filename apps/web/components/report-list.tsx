import type { Report } from '@skill-scope/report';
import { ChevronRightIcon, InboxIcon } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { labelCounts } from '../src/report-view.ts';
import type { ObjectKind, Summary } from '../src/report-view.ts';
import { EmptyState } from './empty-state.tsx';
import { LabelBadge } from './label-badge.tsx';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table.tsx';

interface Row {
  kind: ObjectKind;
  key: string;
  href: string;
  summary: Summary;
}

type RowAction = (row: { kind: ObjectKind; name: string }) => ReactNode;
type RowOpen = (row: { kind: ObjectKind; name: string }, link: HTMLAnchorElement) => void;

interface RowExtras {
  rowAction: RowAction | undefined;
  rowPrompt: RowAction | undefined;
  onRowOpen: RowOpen | undefined;
}

const HEAD = 'h-9 px-4 text-xs tracking-[0.08em] text-muted-foreground uppercase';

/** "1 problem" or "N problems"; a faint dash with a screen-reader note for none. */
export function ProblemCount({ n }: { n: number }): ReactNode {
  if (n === 0) {
    return (
      <>
        <span aria-hidden className="text-faint">
          —
        </span>
        <span className="sr-only">No problems</span>
      </>
    );
  }
  return (
    <span className="font-semibold text-destructive tabular-nums">
      {n === 1 ? '1 problem' : `${n} problems`}
    </span>
  );
}

function ObjectRow({ row, extras }: { row: Row; extras: RowExtras }) {
  const { kind, key, href, summary } = row;
  const { rowAction, rowPrompt, onRowOpen } = extras;
  const fields = labelCounts(summary);
  return (
    <TableRow className="group relative grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 border-row-border px-4 py-2.5 hover:bg-accent md:table-row md:p-0">
      <TableCell className="min-w-0 p-0 whitespace-normal md:px-4 md:py-2.5">
        <Link
          href={href}
          onClick={
            onRowOpen === undefined
              ? undefined
              : (event) => {
                  // Ctrl/Cmd-, Shift-, Alt- and middle clicks keep the link (a new tab or window).
                  if (
                    event.button !== 0 ||
                    event.metaKey ||
                    event.ctrlKey ||
                    event.shiftKey ||
                    event.altKey
                  ) {
                    return;
                  }
                  event.preventDefault();
                  onRowOpen({ kind, name: key }, event.currentTarget);
                }
          }
          className="font-mono text-sm font-medium break-all underline-offset-4 group-hover:underline after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
        >
          {key}
        </Link>
      </TableCell>
      <TableCell className="hidden text-muted-foreground tabular-nums md:table-cell md:px-4">
        {summary.sessions}
      </TableCell>
      <TableCell className="col-span-2 row-start-2 min-w-0 p-0 whitespace-normal md:px-4 md:py-2.5">
        {fields.length === 0 ? (
          <span className="text-faint">—</span>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {fields.flatMap(({ field, counts }) =>
              counts.map(({ label, n }) => (
                // Above the stretched row link, so hover, focus and a tap reach the tooltip.
                <LabelBadge
                  key={`${field}-${label}`}
                  field={field}
                  label={label}
                  n={n}
                  className="relative z-10"
                />
              )),
            )}
          </div>
        )}
      </TableCell>
      {rowPrompt !== undefined && (
        // Above the stretched row link; empty (and hidden below md) for a row without problems.
        <TableCell className="relative z-10 col-span-2 row-start-3 justify-self-end p-0 max-md:empty:hidden md:px-4 md:py-2.5">
          {rowPrompt({ kind, name: key })}
        </TableCell>
      )}
      <TableCell className="col-start-2 row-start-1 p-0 text-right md:px-4">
        <span className="inline-flex items-center gap-2">
          <ProblemCount n={summary.problems.length} />
          {rowAction !== undefined && (
            // Above the stretched row link, so a click reaches the action.
            <span className="relative z-10">{rowAction({ kind, name: key })}</span>
          )}
          <ChevronRightIcon
            aria-hidden
            className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-focus-within:translate-x-0.5"
          />
        </span>
      </TableCell>
    </TableRow>
  );
}

function KindGroup({ title, rows, extras }: { title: string; rows: Row[]; extras: RowExtras }) {
  const span = extras.rowPrompt === undefined ? 4 : 5;
  return (
    <TableBody className="block md:table-row-group">
      <TableRow className="block border-b bg-muted hover:bg-muted md:table-row">
        <th
          scope="rowgroup"
          colSpan={span}
          className="block px-4 py-2 text-left text-xs font-normal md:table-cell"
        >
          <span className="font-semibold">{title}</span>{' '}
          <span className="text-muted-foreground tabular-nums">{rows.length}</span>
        </th>
      </TableRow>
      {rows.length === 0 ? (
        <TableRow className="block border-row-border hover:bg-transparent md:table-row">
          <TableCell
            colSpan={span}
            className="block px-4 py-2.5 whitespace-normal text-muted-foreground md:table-cell"
          >
            None graded.
          </TableCell>
        </TableRow>
      ) : (
        rows.map((row) => <ObjectRow key={row.key} row={row} extras={extras} />)
      )}
    </TableBody>
  );
}

// The list page (docs/tech/web.md 1.7, web-design skill rule 9). Every value is rendered as React
// text, never as HTML.
export function ReportList({
  report,
  linkParam,
  rowAction,
  rowPrompt,
  onRowOpen,
}: {
  report: Report;
  /** Appended to every row link, e.g. "runtime=<id>&day=<day>". */
  linkParam?: string;
  /** Rendered in each row's Problems cell before the chevron. */
  rowAction?: RowAction;
  /** Rendered in its own Prompt column before Problems. */
  rowPrompt?: RowAction;
  /** Called on a plain left click on a row's name instead of following its link; Ctrl/Cmd-,
   *  Shift-, Alt- and middle clicks keep the link. */
  onRowOpen?: RowOpen;
}): ReactNode {
  const { skills, subagents, ruleFiles } = report;
  const extras: RowExtras = { rowAction, rowPrompt, onRowOpen };
  const query = linkParam === undefined ? '' : `?${linkParam}`;
  const more = linkParam === undefined ? '' : `&${linkParam}`;
  if (skills.length === 0 && subagents.length === 0 && ruleFiles.length === 0) {
    return (
      <EmptyState icon={<InboxIcon aria-hidden />}>
        No Evaluation Results yet. They appear after the first grading run.
      </EmptyState>
    );
  }
  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <Table className="block md:table">
        <TableHeader className="max-md:sr-only">
          <TableRow className="hover:bg-transparent">
            <TableHead className={HEAD}>Name</TableHead>
            <TableHead className={HEAD}>Sessions</TableHead>
            <TableHead className={HEAD}>Labels</TableHead>
            {rowPrompt !== undefined && <TableHead className={HEAD}>Prompt</TableHead>}
            <TableHead className={`${HEAD} text-right`}>Problems</TableHead>
          </TableRow>
        </TableHeader>
        <KindGroup
          title="Skills"
          extras={extras}
          rows={skills.map((s) => ({
            kind: 'skill',
            key: s.name,
            href: `/skills/${encodeURIComponent(s.name)}${query}`,
            summary: s,
          }))}
        />
        <KindGroup
          title="Subagents"
          extras={extras}
          rows={subagents.map((s) => ({
            kind: 'subagent',
            key: s.name,
            href: `/subagents/${encodeURIComponent(s.name)}${query}`,
            summary: s,
          }))}
        />
        <KindGroup
          title="Rule Files"
          extras={extras}
          rows={ruleFiles.map((r) => ({
            kind: 'rule_file',
            key: r.path,
            href: `/rule-files?path=${encodeURIComponent(r.path)}${more}`,
            summary: r,
          }))}
        />
      </Table>
    </div>
  );
}
