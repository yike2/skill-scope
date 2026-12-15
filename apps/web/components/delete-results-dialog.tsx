'use client';

import { Trash2Icon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { ReactNode } from 'react';
import type { DeleteOutputs } from '../src/api.ts';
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
import { Button } from './ui/button.tsx';

const GONE = 'These results are already gone. Reload the page.';
const FAILED = 'Something went wrong. Try again.';

// Deletes results from the server after a confirmation (docs/tech/web.md 1.6, 1.7). The dialog
// cannot close while the request runs, and stays open on an error.
export function DeleteResultsDialog({
  label,
  iconOnly = false,
  title,
  sessionIds,
  target,
  onDeleted,
}: {
  label: string; // the trigger's accessible name
  iconOnly?: boolean; // an icon button named by label, for table rows
  title: string;
  sessionIds: string[];
  target?: DeleteOutputs['target'];
  onDeleted: () => void;
}): ReactNode {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  function change(next: boolean) {
    if (busy) return;
    setOpen(next);
    setMessage(null);
  }

  async function remove() {
    setBusy(true);
    setMessage(null);
    const body: DeleteOutputs = target === undefined ? { sessionIds } : { sessionIds, target };
    let status: number | null;
    try {
      const response = await fetch('/api/outputs', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      status = response.status;
    } catch {
      status = null;
    }
    setBusy(false);
    if (status === 401) router.replace('/login?next=/results');
    else if (status === 204) {
      setOpen(false);
      onDeleted();
    } else setMessage(status === 404 ? GONE : FAILED);
  }

  // The trigger inside the dialog, so focus goes back to it when the dialog closes.
  return (
    <AlertDialog open={open} onOpenChange={change}>
      <AlertDialogTrigger asChild>
        {iconOnly ? (
          <Button variant="ghost" size="icon-sm" aria-label={label}>
            <Trash2Icon aria-hidden />
          </Button>
        ) : (
          <Button variant="ghost" size="sm">
            <Trash2Icon data-icon="inline-start" aria-hidden />
            {label}
          </Button>
        )}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">{title}</AlertDialogTitle>
          <AlertDialogDescription>
            This deletes them from the Skill Scope server only. The machine&apos;s local store keeps
            them, and this machine does not upload them again, unless it never received the
            server&apos;s answer to that upload; then it is sent again once. This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {message !== null && (
          <p role="alert" className="text-sm text-destructive">
            {message}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button variant="destructive" disabled={busy} onClick={() => void remove()}>
            Delete
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
