import type { ReactNode } from 'react';

/** A time in local time, inside <time dateTime={iso}> (web-design skill section 19). */
export function LocalTime({ iso }: { iso: string }): ReactNode {
  return (
    <time dateTime={iso} className="text-muted-foreground tabular-nums">
      {new Date(iso).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' })}
    </time>
  );
}
