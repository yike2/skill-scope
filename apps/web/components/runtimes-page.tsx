'use client';

import { formatUsd } from '@skill-scope/report';
import { InboxIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import type { GradingRequest, Runtime } from '../src/api.ts';
import { LATEST_RELEASE_URL } from '../src/install-command.ts';
import { CopyBlock } from './copy-block.tsx';
import { CreateRuntimeDialog } from './create-runtime-dialog.tsx';
import { EmptyState } from './empty-state.tsx';
import { GradingDialog } from './grading-dialog.tsx';
import { LocalTime } from './local-time.tsx';
import { PageSkeleton } from './page-skeleton.tsx';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from './ui/alert-dialog.tsx';
import { Badge } from './ui/badge.tsx';
import { Button } from './ui/button.tsx';
import { Progress } from './ui/progress.tsx';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from './ui/dialog.tsx';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table.tsx';

export const POLL_MS = 3000;

const LOGIN_URL = '/login?next=%2Fruntimes';
const HEAD = 'h-9 px-4 text-xs tracking-[0.08em] text-muted-foreground uppercase';
const SECTION_HEAD = 'text-xs tracking-[0.08em] text-muted-foreground uppercase';
const CELL = 'min-w-0 p-0 whitespace-normal md:px-4 md:py-2.5';
const ROW =
  'grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 border-row-border px-4 py-2.5 hover:bg-transparent md:table-row md:p-0';
const STATUS_TONE = {
  waiting: 'neutral',
  running: 'neutral',
  done: 'good',
  failed: 'bad',
} as const;

interface Lists {
  runtimes: Runtime[];
  requests: GradingRequest[];
}

// Both lists, 'login' for a 401 on either, or 'failed'.
async function fetchLists(): Promise<Lists | 'login' | 'failed'> {
  try {
    const [runtimes, requests] = await Promise.all([
      fetch('/api/runtimes'),
      fetch('/api/grading-requests'),
    ]);
    if (runtimes.status === 401 || requests.status === 401) return 'login';
    if (!runtimes.ok || !requests.ok) return 'failed';
    const [r, g] = (await Promise.all([runtimes.json(), requests.json()])) as [
      { runtimes: Runtime[] },
      { requests: GradingRequest[] },
    ];
    return { runtimes: r.runtimes, requests: g.requests };
  } catch {
    return 'failed';
  }
}

// Revoke after a confirmation; the dialog stays open on an error.
function RevokeButton({ runtime, onRevoked }: { runtime: Runtime; onRevoked: () => void }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  function change(next: boolean) {
    setOpen(next);
    setFailed(false);
  }

  async function revoke() {
    setBusy(true);
    setFailed(false);
    let status: number | null;
    try {
      const response = await fetch(`/api/runtimes/${encodeURIComponent(runtime.id)}`, {
        method: 'DELETE',
      });
      status = response.status;
    } catch {
      status = null;
    }
    setBusy(false);
    if (status === 401) router.replace(LOGIN_URL);
    else if (status === 204 || status === 404) {
      setOpen(false);
      onRevoked();
    } else setFailed(true);
  }

  // The trigger inside the dialog, so focus goes back to it when the dialog closes.
  return (
    <AlertDialog open={open} onOpenChange={change}>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" size="sm">
          Revoke
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="break-all">Revoke {runtime.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            Its token stops working, and a grading run waiting or running on it fails. Evaluation
            Results it uploaded are kept.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {failed && (
          <p role="alert" className="text-sm text-destructive">
            Could not revoke the Runtime. Try again.
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button variant="destructive" disabled={busy} onClick={() => void revoke()}>
            Revoke
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// How to bring an offline Runtime back. Always mounted, so a poll that turns the Runtime online
// cannot close the dialog; only the trigger follows the polls. Sends nothing. When the trigger is
// gone on close (the Runtime came online), focus goes to the row's Start grading button.
function ReconnectDialog({
  runtime,
  actions,
}: {
  runtime: Runtime;
  actions: RefObject<HTMLDivElement | null>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {!runtime.online && (
        <DialogTrigger asChild>
          <Button variant="outline" size="sm">
            Reconnect
          </Button>
        </DialogTrigger>
      )}
      <DialogContent
        onCloseAutoFocus={(event) => {
          if (!runtime.online) return;
          event.preventDefault();
          actions.current?.querySelector('button')?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle className="break-all">Reconnect {runtime.name}</DialogTitle>
          <DialogDescription>
            Run this on that machine. The daemon connects with the token saved when the machine was
            connected.
          </DialogDescription>
        </DialogHeader>
        <CopyBlock
          caption="Start the daemon"
          text="skill-scope daemon"
          copyLabel="Copy daemon command"
        />
        <p className="text-muted-foreground">
          If that machine was connected as another Runtime since, or no longer has this
          Runtime&apos;s token in ~/.skill-scope/config.json, create a new Runtime and revoke this
          one: its token cannot be shown again.
        </p>
        <p aria-live="polite">{runtime.online ? `${runtime.name} is online.` : ''}</p>
        <DialogFooter>
          <DialogClose asChild>
            <Button>Done</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// A Runtime row's buttons; the wrapper is where Reconnect sends focus when it closes without its
// trigger.
function RuntimeActions({ runtime, onChange }: { runtime: Runtime; onChange: () => void }) {
  const actions = useRef<HTMLDivElement>(null);
  return (
    <div ref={actions} className="flex flex-wrap gap-2 md:justify-end">
      <ReconnectDialog runtime={runtime} actions={actions} />
      <GradingDialog runtime={runtime} onStarted={onChange} />
      <RevokeButton runtime={runtime} onRevoked={onChange} />
    </div>
  );
}

function RuntimesTable({ runtimes, onChange }: { runtimes: Runtime[]; onChange: () => void }) {
  if (runtimes.length === 0) {
    return (
      <EmptyState icon={<InboxIcon aria-hidden />}>
        No Runtimes yet. Create one to connect a machine.
      </EmptyState>
    );
  }
  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <Table className="block md:table">
        <TableHeader className="max-md:sr-only">
          <TableRow className="hover:bg-transparent">
            <TableHead className={HEAD}>Name</TableHead>
            <TableHead className={HEAD}>Status</TableHead>
            <TableHead className={HEAD}>Created</TableHead>
            <TableHead className={HEAD}>Last upload</TableHead>
            <TableHead className={HEAD}>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody className="block md:table-row-group">
          {runtimes.map((runtime) => (
            <TableRow key={runtime.id} className={ROW}>
              <TableCell className={`${CELL} font-mono font-medium break-all`}>
                {runtime.name}
              </TableCell>
              <TableCell className={`${CELL} col-start-2 row-start-1`}>
                <Badge variant={runtime.online ? 'good' : 'neutral'}>
                  {runtime.online ? 'online' : 'offline'}
                </Badge>
              </TableCell>
              <TableCell className={`${CELL} col-span-2`}>
                <span className="text-muted-foreground md:hidden">Created </span>
                <LocalTime iso={runtime.createdAt} />
              </TableCell>
              <TableCell className={`${CELL} col-span-2`}>
                <span className="text-muted-foreground md:hidden">Last upload </span>
                {runtime.lastUploadAt === null ? (
                  <span className="text-muted-foreground">Never</span>
                ) : (
                  <LocalTime iso={runtime.lastUploadAt} />
                )}
              </TableCell>
              <TableCell className={`${CELL} col-span-2 md:text-right`}>
                <RuntimeActions runtime={runtime} onChange={onChange} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function Result({ request }: { request: GradingRequest }) {
  if (request.status === 'done' && request.counts !== undefined) {
    const { graded, skipped, failed, uploaded } = request.counts;
    return (
      <span className="tabular-nums">
        {`${graded} graded, ${skipped} skipped, ${failed} failed, ${uploaded} uploaded`}
      </span>
    );
  }
  if (request.status === 'failed' && request.error !== undefined) {
    return (
      <>
        <span className="break-words">{request.error}</span>
        <p className="mt-1 text-xs text-muted-foreground">
          If this keeps failing, update the CLI on that machine to{' '}
          <a href={LATEST_RELEASE_URL} rel="noreferrer" className="underline underline-offset-4">
            the latest release
          </a>
          .
        </p>
      </>
    );
  }
  if (request.status === 'running' && request.progress !== undefined) {
    const { done, total } = request.progress;
    return (
      <div className="flex flex-wrap items-center gap-3">
        <Progress
          value={done}
          max={total}
          aria-label="Grading progress"
          className="w-24 shrink-0"
        />
        <span className="min-w-0 break-words tabular-nums">
          {`${done} of ${total} ${total === 1 ? 'Session' : 'Sessions'}`}
        </span>
      </div>
    );
  }
  return (
    <>
      <span aria-hidden className="text-faint">
        —
      </span>
      <span className="sr-only">None yet</span>
    </>
  );
}

function Cost({ request }: { request: GradingRequest }) {
  // Older daemons (CLI v0.1.0) send done without the cost (docs/tech/web.md 1.4).
  const cost = request.status === 'done' ? request.counts?.estimatedCostUsd : undefined;
  return (
    <>
      <span className="text-muted-foreground md:hidden">Cost </span>
      {cost === undefined ? (
        <>
          <span aria-hidden className="text-faint">
            —
          </span>
          <span className="sr-only">No cost</span>
        </>
      ) : (
        <span className="tabular-nums">{formatUsd(cost)}</span>
      )}
    </>
  );
}

function RequestsTable({ lists }: { lists: Lists }) {
  if (lists.requests.length === 0)
    return <EmptyState icon={<InboxIcon aria-hidden />}>No grading requests yet.</EmptyState>;
  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <Table className="block md:table">
        <TableHeader className="max-md:sr-only">
          <TableRow className="hover:bg-transparent">
            <TableHead className={HEAD}>Started</TableHead>
            <TableHead className={HEAD}>Runtime</TableHead>
            <TableHead className={HEAD}>Status</TableHead>
            <TableHead className={HEAD}>Result</TableHead>
            <TableHead className={`${HEAD} md:text-right`}>Cost</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody className="block md:table-row-group">
          {lists.requests.map((request) => {
            const name = lists.runtimes.find((r) => r.id === request.runtimeId)?.name;
            return (
              <TableRow key={request.id} className={ROW}>
                <TableCell className={`${CELL} col-start-2 row-start-1 md:whitespace-nowrap`}>
                  <LocalTime iso={request.createdAt} />
                </TableCell>
                <TableCell className={`${CELL} col-span-2 font-mono break-all md:min-w-36`}>
                  {name ?? <span className="font-sans text-muted-foreground">Revoked Runtime</span>}
                </TableCell>
                <TableCell className={`${CELL} col-start-1 row-start-1`}>
                  <Badge variant={STATUS_TONE[request.status]}>{request.status}</Badge>
                </TableCell>
                <TableCell className={`${CELL} col-span-2`}>
                  <Result request={request} />
                </TableCell>
                <TableCell className={`${CELL} col-span-2 md:text-right md:whitespace-nowrap`}>
                  <Cost request={request} />
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

// The /runtimes page (docs/tech/web.md 1.7): the Runtimes and the latest grading requests, polled
// every 3 seconds while the page is open. Every value is React text.
export function RuntimesPage(): ReactNode {
  const router = useRouter();
  const [lists, setLists] = useState<Lists | null>(null);
  const [failed, setFailed] = useState(false);
  const latest = useRef(0);

  // Only the latest load's answer applies; an older one that arrives late is dropped.
  const load = useCallback(async () => {
    const n = ++latest.current;
    const outcome = await fetchLists();
    if (n !== latest.current) return;
    if (outcome === 'login') router.replace(LOGIN_URL);
    else if (outcome === 'failed') setFailed(true);
    else {
      setLists(outcome);
      setFailed(false);
    }
  }, [router]);

  // A tick while the last poll is still in flight is skipped. The flag is local to the effect, so
  // Strict Mode's second mount starts with its own.
  useEffect(() => {
    const counter = latest;
    let busy = false;
    const poll = async () => {
      if (busy) return;
      busy = true;
      try {
        await load();
      } finally {
        busy = false;
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), POLL_MS);
    // On leaving the page, drop any answer still in flight, so a late 401 cannot redirect.
    return () => {
      clearInterval(timer);
      counter.current++;
    };
  }, [load]);

  if (lists === null && !failed) return <PageSkeleton />;
  const reload = () => void load();
  return (
    <div className="mx-auto flex w-full max-w-5xl animate-fade-in flex-col gap-4.5 p-4 md:px-8 md:py-6">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-lg font-semibold">Runtimes</h1>
        <CreateRuntimeDialog onCreated={reload} />
      </div>
      {failed && (
        <p role="alert" className="text-destructive">
          Could not load the Runtimes. Try again.
        </p>
      )}
      {lists !== null && (
        <>
          <section className="flex flex-col gap-2">
            <h2 className={SECTION_HEAD}>Runtimes</h2>
            <RuntimesTable runtimes={lists.runtimes} onChange={reload} />
          </section>
          <section className="flex flex-col gap-2">
            <h2 className={SECTION_HEAD}>Grading requests</h2>
            <RequestsTable lists={lists} />
          </section>
        </>
      )}
    </div>
  );
}
