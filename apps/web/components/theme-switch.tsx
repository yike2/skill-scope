'use client';

import { useTheme } from 'next-themes';
import { useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { ToggleGroup, ToggleGroupItem } from './ui/toggle-group.tsx';

const CHOICES = [
  { value: 'system', text: 'System' },
  { value: 'light', text: 'Light' },
  { value: 'dark', text: 'Dark' },
];

function subscribe(): () => void {
  return () => {};
}

// The System / Light / Dark switch in the sidebar (web-design skill, rule 8). The saved choice is
// unknown on the server, so nothing is selected until the page has mounted.
export function ThemeSwitch(): ReactNode {
  const { theme, setTheme } = useTheme();
  const mounted = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      spacing={0}
      aria-label="Colour scheme"
      className="w-full"
      value={mounted ? (theme ?? 'system') : ''}
      onValueChange={(value) => {
        // Clicking the selected item answers '': keep the current choice.
        if (value !== '') setTheme(value);
      }}
    >
      {CHOICES.map(({ value, text }) => (
        <ToggleGroupItem
          key={value}
          value={value}
          className="flex-1 data-[state=on]:bg-sidebar-accent data-[state=on]:text-sidebar-accent-foreground"
        >
          {text}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
