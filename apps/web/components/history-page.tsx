'use client';

import { estimatedCostUsd, formatUsd } from '@skill-scope/report';
import { ChevronRightIcon, InboxIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { Upload } from '../src/api.ts';
import { LocalTime } from './local-time.tsx';
import { UploadDetails } from './upload-details.tsx';
import { Badge } from './ui/badge.tsx';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia } from './ui/empty.tsx';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from './ui/sheet.tsx';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table.tsx';

const LOGIN_URL = '/login?next=%2Fhistory';
const HEAD = 'h-9 px-4 text-xs tracking-[0.08em] text-muted-foreground uppercase';
const CELL = 'min-w-0 p-0 whitespace-normal md:px-4 md:py-2.5';
const ROW_LABEL = 'text-muted-foreground md:hidden';

function UploadRow({ upload }: { upload: Upload }) {
  const { sessionId, runtimeName, uploadedAt, output } = upload;
  return (
    <TableRow className="group relative grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 border-row-border px-4 py-2.5 hover:bg-accent md:table-row md:p-0">
      <TableCell className={CELL}>
        <Sheet>
          <SheetTrigger asChild>
            <button
              type="button"
              className="text-left font-mono text-xs break-all underline-offset-4 group-hover:underline after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
            >
              {sessionId}
            </button>
          </SheetTrigger>
          <SheetContent
            side="right"
            className="overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
          >
            <SheetHeader className="pr-12">
              <SheetTitle>
                Session <span className="font-mono break-all">{sessionId}</span>
              </SheetTitle>
              <SheetDescription>
                {runtimeName === null ? (
                  'Uploaded from a revoked Runtime on '
                ) : (
                  <>
                    Uploaded from <span className="break-all">{runtimeName}</span> on{' '}
                  </>
                )}
                <LocalTime iso={uploadedAt} />.
              </SheetDescription>
            </SheetHeader>
            <div className="flex flex-col gap-4.5 px-4 pb-4">
              <UploadDetails output={output} />
            </div>
          </SheetContent>
        </Sheet>
      </TableCell>
      <TableCell className={`${CELL} col-start-2 row-start-1`}>
        <Badge variant={output.status === 'graded' ? 'good' : 'neutral'}>{output.status}</Badge>
      </TableCell>
      <TableCell className={`${CELL} col-span-2`}>
        <span className={ROW_LABEL}>Runtime</span>{' '}
        {runtimeName === null ? (
          <span className="text-muted-foreground">Revoked Runtime</span>
        ) : (
          <span className="font-mono break-all">{runtimeName}</span>
        )}
      </TableCell>
      <TableCell className={`${CELL} col-span-2`}>
        <span className={ROW_LABEL}>Uploaded</span> <LocalTime iso={uploadedAt} />
      </TableCell>
      <TableCell className={`${CELL} col-span-2 text-right`}>
        <div className="flex items-center justify-between gap-3 md:justify-end">
          <span>
            <span className={ROW_LABEL}>Estimated cost</span>{' '}
            <span className="tabular-nums">{formatUsd(estimatedCostUsd(output))}</span>
          </span>
          <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </div>
      </TableCell>
    </TableRow>
  );
}

// The /history page (docs/tech/web.md 1.7): the Upload history and a details panel per row.
// Every Session id, Runtime name and Grader output field is React text.
export function HistoryPage(): ReactNode {
  const router = useRouter();
  const [uploads, setUploads] = useState<Upload[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch('/api/uploads');
        if (response.status === 401) {
          router.replace(LOGIN_URL);
          return;
        }
        if (!response.ok) {
          setFailed(true);
          return;
        }
        const body = (await response.json()) as { uploads: Upload[] };
        setUploads(body.uploads);
      } catch {
        setFailed(true);
      }
    })();
  }, [router]);

  if (uploads === null && !failed) return null;
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4.5 p-4 md:px-8 md:py-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-lg font-semibold">Upload history</h1>
        <p className="text-muted-foreground">
          Each row holds everything uploaded for one Session: its Grader output, shown in full when
          you open it. Raw Sessions and code are never uploaded.
        </p>
        {uploads !== null && uploads.length > 0 && (
          <p className="text-muted-foreground">
            Estimated cost of these Sessions:{' '}
            <span className="tabular-nums">
              {formatUsd(uploads.reduce((sum, u) => sum + estimatedCostUsd(u.output), 0))}
            </span>
            . It is the API price of the tokens; with a Claude subscription it is not money charged.
          </p>
        )}
      </div>
      {failed && (
        <p role="alert" className="text-destructive">
          Could not load the Upload history. Try again.
        </p>
      )}
      {uploads !== null && uploads.length === 0 && (
        <Empty className="rounded-lg border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <InboxIcon aria-hidden />
            </EmptyMedia>
            <EmptyDescription>
              No uploads yet. Uploads appear after the first grading run started from the web page.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {uploads !== null && uploads.length > 0 && (
        <div className="overflow-hidden rounded-lg border bg-card">
          <Table className="block md:table">
            <TableHeader className="max-md:sr-only">
              <TableRow className="hover:bg-transparent">
                <TableHead className={HEAD}>Session</TableHead>
                <TableHead className={HEAD}>Status</TableHead>
                <TableHead className={HEAD}>Runtime</TableHead>
                <TableHead className={HEAD}>Uploaded</TableHead>
                <TableHead className={`${HEAD} text-right`}>Estimated cost</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className="block md:table-row-group">
              {uploads.map((upload) => (
                <UploadRow key={upload.sessionId} upload={upload} />
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
