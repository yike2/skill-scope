---
name: web-design
description: UI design rules for Skill Scope's web app (apps/web): light and dark theme tokens, label colours, fonts and type scale, spacing, the sidebar shell and theme switch, the landing page and the docs pages, grouped tables, the results tree, its delete dialogs, copy prompt buttons and floating controls, breadcrumb and properties panel, the details drawer, badges, mobile layout, the note for text not uploaded, motion, loading skeletons, empty states, which shadcn components to use, and the self-check before a UI change is done. Use when building, restyling or reviewing any page or component in apps/web.
---

# Web design

## 1. Scope and precedence

Applies to `apps/web/app/**` and `apps/web/components/**`. Where this skill differs from `CLAUDE.md`, `docs/dev/security.md` or `docs/tech/web.md`, those win. Sources and licenses are in [LICENSES.md](LICENSES.md).

Lucian UX/UI (`.claude/skills/lucian-uxui/`, a copy of the upstream skill from commit `36f9a57`) is a source of ideas only. Search it for an element whose look or motion fits, then build that idea with the components in `components/ui/`, Tailwind and the tokens of section 3. Nothing of an element is copied: not its CSS, `.uNNN` selectors, `--ux-*` tokens, palette, Pretendard font, markup or script, so no Lucian license comment is added. Name the element ids that inspired a change in the PR summary.

## 2. Look

A console style: one design in a light and a dark colour scheme. Thin 1 px borders, small type, dense 44 px rows, a green accent, coloured dots and tinted badges, a left sidebar, grouped tables, a breadcrumb plus a properties panel. Radius 8 px, no shadows (only tooltips have a soft one, section 14), no gradients, no illustrations.

## 3. Theme tokens

- The values below live in `app/globals.css`: light in `:root`, dark in `.dark`. The existing `@custom-variant dark (&:is(.dark *))` stays.
- Components use only semantic classes (`bg-background`, `text-muted-foreground`, `border-border`, `bg-bad-bg`, …). Never raw colours (`bg-red-500`, or a hex value in a class) and never `dark:` overrides: the tokens switch, so the classes do not.
- A new colour is added as a variable in both `:root` and `.dark`, and exposed in `@theme inline` as `--color-<name>`.

shadcn variables:

| Variable                                               | Light (`:root`) | Dark (`.dark`) |
| ------------------------------------------------------ | --------------- | -------------- |
| `--background`                                         | `#fafafa`       | `#0b0d10`      |
| `--foreground`                                         | `#111418`       | `#e6e8eb`      |
| `--card`, `--popover`                                  | `#ffffff`       | `#12151a`      |
| `--card-foreground`, `--popover-foreground`            | `#111418`       | `#e6e8eb`      |
| `--primary`, `--ring`                                  | `#0f9f6e`       | `#3ddc97`      |
| `--primary-foreground`                                 | `#ffffff`       | `#06281a`      |
| `--secondary`, `--muted`                               | `#f5f6f7`       | `#161a20`      |
| `--secondary-foreground`                               | `#111418`       | `#e6e8eb`      |
| `--muted-foreground`                                   | `#6b7280`       | `#8b919a`      |
| `--accent` (hover background)                          | `#f6f8f7`       | `#171b21`      |
| `--accent-foreground`                                  | `#111418`       | `#e6e8eb`      |
| `--destructive`                                        | `#dc2626`       | `#f87171`      |
| `--border`, `--input`                                  | `#e4e6ea`       | `#23272e`      |
| `--radius`                                             | `0.5rem`        | (same)         |
| `--sidebar`                                            | `#f4f5f6`       | `#0e1014`      |
| `--sidebar-foreground`                                 | `#111418`       | `#e6e8eb`      |
| `--sidebar-primary`, `--sidebar-ring`                  | `#0f9f6e`       | `#3ddc97`      |
| `--sidebar-primary-foreground`                         | `#ffffff`       | `#06281a`      |
| `--sidebar-accent` (active entry, selected theme item) | `#ffffff`       | `#1a1e25`      |
| `--sidebar-accent-foreground`                          | `#111418`       | `#e6e8eb`      |
| `--sidebar-border`                                     | `#e4e6ea`       | `#1f232a`      |

Inactive sidebar entries use `text-muted-foreground`. The chart variables stay as shadcn ships them.

Our own variables, each exposed as `--color-<name>`:

| Variable               | Light                  | Dark                    |
| ---------------------- | ---------------------- | ----------------------- |
| `--bad` (dot)          | `#dc2626`              | `#f87171`               |
| `--bad-bg`             | `rgba(220,38,38,.06)`  | `rgba(248,113,113,.08)` |
| `--bad-border`         | `rgba(220,38,38,.25)`  | `rgba(248,113,113,.25)` |
| `--bad-foreground`     | `#b91c1c`              | `#fca5a5`               |
| `--good` (dot)         | `#0f9f6e`              | `#3ddc97`               |
| `--good-bg`            | `rgba(15,159,110,.07)` | `rgba(61,220,151,.08)`  |
| `--good-border`        | `rgba(15,159,110,.28)` | `rgba(61,220,151,.25)`  |
| `--good-foreground`    | `#047857`              | `#86efac`               |
| `--neutral` (dot)      | `#9ca3af`              | `#6b7280`               |
| `--neutral-border`     | `#e4e6ea`              | `#2a2f37`               |
| `--row-border`         | `#eef0f2`              | `#1b1f25`               |
| `--faint` (dashes)     | `#c9cdd3`              | `#3a3f47`               |
| `--quote-bg`           | `#f6f8f7`              | `#0f1216`               |
| `--tooltip`            | `#f3f4f6`              | `#3a404a`               |
| `--tooltip-foreground` | `#111827`              | `#f3f4f6`               |
| `--tooltip-border`     | `#d1d5db`              | `#4b525d`               |

The theme also sets `--font-sans: 'Inter Variable', ui-sans-serif, system-ui, sans-serif` and `--font-mono: 'JetBrains Mono Variable', ui-monospace, monospace`.

## 4. Label colours

| Tone    | Labels                                                             | Badge                                                                                                  |
| ------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| bad     | `missed`, `unwarranted`, `not_followed`, `done_poorly`, `violated` | `Badge variant="bad"`: dot `bg-bad`, background `bad-bg`, border `bad-border`, text `bad-foreground`   |
| good    | `used_as_needed`, `followed`, `done_well`                          | `variant="good"`, the same with `good-*`                                                               |
| neutral | `not_relevant`, `not_applicable` (`cannot_judge` is not shown)     | `variant="neutral"`: dot `bg-neutral`, no background, border `neutral-border`, text `muted-foreground` |

The text is `labelText` (underscores become spaces, lower case: "not applicable") and the tone is `labelTone`, both from `src/report-view.ts`; a raw value never reaches the page. A count follows the text after a space, in `font-semibold` ("missed 1").

On `/results`, the detail pages and the drawer, `LabelBadge` gets the label's field and explains the label: the badge is a `button type="button"` (`Badge asChild` around the `TooltipTrigger`, inside its own `TooltipProvider`) whose `Tooltip` (`side="top"`) shows the field's description from `LABEL_DESCRIPTIONS` of `@skill-scope/report`, never a copy of that text in the app. It opens on hover and keyboard focus, and on a tap (a tap elsewhere closes it); while closed, an `aria-describedby` to a `hidden` copy describes the button, so a screen reader reads the description once. The landing page's framed `ReportList` shows the same described badges, inert like the rest of the frame. The landing page's kind cards and example, and the Labels docs page (whose meaning sits in the next cell), keep the plain badge (no field).

## 5. Fonts and type

Inter Variable for text (`font-sans`); JetBrains Mono Variable (`font-mono`) for object names, quotes, Session ids and the product name. Both come from the `@fontsource-variable` packages, imported in `app/layout.tsx`. Sizes are Tailwind's own, so they match the shadcn components:

| Use                                                                                           | Class                   | Size  |
| --------------------------------------------------------------------------------------------- | ----------------------- | ----- |
| Body, table cells, cards, sidebar entries (shadcn's default)                                  | `text-sm`               | 14 px |
| Page title `h1`                                                                               | `text-lg font-semibold` | 18 px |
| Object names, quotes                                                                          | `font-mono text-sm`     | 14 px |
| Group headers (semibold), `dt` terms, sidebar email                                           | `text-xs`               | 12 px |
| Table and panel headers: uppercase, `tracking-[0.08em]`, `text-muted-foreground`              | `text-xs`               | 12 px |
| Problem headings: Session, Reason, Likely cause, Suggested change (Session id in `font-mono`) | `text-sm font-semibold` | 14 px |
| Badges                                                                                        | `text-xs`               | 12 px |

Counts use `tabular-nums`. Nothing is larger than `text-lg`, except the landing page's `h1` and stats numbers (section 18) and the docs pages' `h1` (section 23); the landing page's section `h2`s are `text-xl`. The landing and docs prose keeps the browser's 16 px body size.

## 6. Spacing and density

- Tailwind's 4 px scale; `flex`/`grid` with `gap-*`, never `space-x-*`/`space-y-*`.
- Page padding `px-8 py-6` from `md`, `p-4` below; `gap-4.5` (18 px) between page sections.
- Table header row `h-9`; group rows `px-4 py-2`; object rows `min-h-11` (44 px) with `px-4`.
- Badges `gap-1.5`; cards `p-4.5`; properties panel `p-4`.
- Sidebar width 224 px, set with `style={{ '--sidebar-width': '14rem' }}` on `SidebarProvider`.
- Content width `max-w-5xl`.

## 7. App shell

Signed-in pages only (`app/(signed-in)/layout.tsx`); `/`, `/docs`, `/login`, `/register` and `/authorize` have no shell. Built with the shadcn `Sidebar` (`collapsible="offcanvas"`):

- Header: one `Link` to `/` (`HomeLink`, `aria-label="Skill Scope home"`, which holds the visible name) around a search icon in `text-primary` and "Skill Scope" in `font-mono font-semibold`, with `rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring`. It leads a logged-in user to the landing page, whose header leads back (section 18).
- Three menu entries, each a `SidebarMenuButton asChild isActive={…}` around a `Link`, with `aria-current="page"` when active: "Evaluation Results" (`/results`, active on `/results`, `/skills/*`, `/subagents/*` and `/rule-files`) and "Runtimes" (`/runtimes`, `ServerIcon`), then "Docs" (`/docs`, `BookOpenIcon`, a `SidebarMenuButton asChild` with no `isActive` and always `text-muted-foreground`: the docs sit outside the shell, so it is never active).
- Footer, top to bottom: the theme switch (section 8), then the user's email (`truncate`, `text-xs text-sidebar-foreground` for AA contrast) and a Log out icon button (`aria-label="Log out"`).
- From `md` up the sidebar is always open: `SidebarProvider` gets `open` (true) and an `onOpenChange` that ignores changes, so Ctrl/Cmd+B cannot collapse it and there is no trigger. The `sidebar_state` cookie it may write stays as shadcn ships it.
- Below `md` a top bar shows `SidebarTrigger` and the same home link, and the sidebar opens as a sheet, whose header holds the home link too.
- Content sits in `SidebarInset`.
- One edit to the generated `sidebar.tsx`: `SidebarMenuButton` and `SidebarMenuSubButton` set `data-active={isActive || undefined}`. Tailwind's `data-active:` matches the attribute whatever its value, so an inactive entry must not carry `data-active="false"`.

## 8. Theme switch

- `next-themes` with `attribute="class"`, `defaultTheme="system"`, `enableSystem` and `disableTransitionOnChange`, in `components/theme-provider.tsx`. It is used in the root layout, so the landing, login, register and authorization pages follow it too. `<html>` has `suppressHydrationWarning`, which `next-themes` requires.
- In the sidebar footer: a `ToggleGroup type="single" variant="outline"` with the items "System", "Light" and "Dark". The selected item uses `data-[state=on]:bg-sidebar-accent data-[state=on]:text-sidebar-accent-foreground`, because the default `data-[state=on]:bg-muted` cannot be seen on `--sidebar`.
- It renders its value only after mount (the saved choice is unknown on the server). Clicking the item that is already selected leaves it selected.
- `next-themes` keeps the choice in `localStorage` under `theme`.
- In development, React 19 may log a console warning about the script tag `next-themes` renders. It is expected and harmless.

## 9. Grouped table (list page)

One shadcn `Table` in a `rounded-lg border bg-card` frame. On `/results` there is one per upload day, inside the results tree (section 20).

- Header row: Name, Sessions, Labels, Problems, with Prompt before Problems when the page gives `rowPrompt` (`/results`). Uppercase small text (section 5), visible from `md`, `sr-only` below.
- One `tbody` per kind, in the order Skills, Subagents, Rule Files. Its first row is the group header: `<th scope="rowgroup" colSpan={4}>` (5 with the Prompt column) on `bg-muted`, holding the kind name in semibold and then its count in `text-muted-foreground`. A kind with no objects keeps its header and one row "None graded.".
- Object rows are separated by `border-row-border`, with hover `bg-accent`. The whole row is the link: the name cell holds the only `Link`, stretched over the row with `after:absolute after:inset-0` on a `relative group` row. Keyboard focus shows on the stretched area, not on the `<tr>` (a box shadow does not render on table rows): the `Link` gets `focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring`. On `/results` a plain left click on the link opens the details drawer (section 24); a Ctrl/Cmd-, Shift-, Alt- or middle-click keeps the link, and the `href` never changes.
- The link text is just the name (`font-mono text-sm font-medium break-all`, `group-hover:underline underline-offset-4`). A `ChevronRight` icon (`aria-hidden`, `text-muted-foreground`, with `transition-transform group-hover:translate-x-0.5 group-focus-within:translate-x-0.5`) sits at the row's end, inside the Problems cell after the count, so the chevron adds no column and the row reads as a link.
- Sessions cell: the number (`tabular-nums text-muted-foreground`).
- Labels cell: one badge per label count, or a `text-faint` "—" when no label count is left, e.g. an object with only `cannot_judge` or only a Grader failure. Each badge is `relative z-10`, above the stretched row link, so hover, focus and a tap reach its tooltip (section 4); a click on a badge does not open the row.
- Problems cell: above zero, "1 problem" or "N problems" in `text-destructive font-semibold`. At zero, a `text-faint` "—" with an `sr-only` "No problems". A row action (`rowAction`, the Delete icon button on `/results`) sits after the count and before the chevron, in a `relative z-10` wrapper, so it sits above the stretched row link.
- Prompt cell (only with `rowPrompt`): the icon-only Copy prompt button (section 20) in a `relative z-10` cell, so it sits above the stretched row link; empty for a row without problems.
- Below `md` the table, `tbody` and `tr` all become `block` (or a grid) together, never one without the others. Each row is a grid of two lines (three with a Prompt cell): the name and the problem count on the first line, the badges on the second, and the Prompt cell as a third line, end-aligned (`col-span-2 row-start-3 justify-self-end`, so the floating controls at the bottom left do not cover it) and hidden when empty (`max-md:empty:hidden`). Sessions is hidden there. Cells wrap (`whitespace-normal`, `min-w-0`), so neither the page nor the table container scrolls sideways at 390 px.

## 10. Detail page

- Order: the `Breadcrumb`, then the `h1`, then the body (`ObjectDetailBody` in `components/object-detail.tsx`), which the details drawer (section 24) shows too: the Copy prompt card, then the two-column grid.
- Copy prompt: only on one machine's day when the object has problems (not on "All Runtimes"), the card of section 20 with the explanation "Paste this prompt into the coding agent on <machine> and it will update this <kind> for you.", the button text "Copy prompt to fix this <kind>" and the accessible name "Copy prompt to fix this <kind> <name> from <machine> on <day>". On a page with the section 21 note it shows beside the note's own "Copy prompt", with a different visible text and accessible name.
- `Breadcrumb`: "Evaluation Results" (link to `/results`) › Kind › the name (`BreadcrumbPage`, `font-mono`).
- `h1`: the name, in Inter `text-lg font-semibold` with `break-all`.
- Grid by container width: the body is an `@container`, with two columns from `@min-[46rem]` (736 px of content, which is `lg` beside the sidebar), so it always stacks in the drawer: a main column and a properties panel `aside` of 280 px (`@min-[46rem]:w-70`, `@min-[46rem]:sticky @min-[46rem]:top-6`). The panel comes first in the DOM with `@min-[46rem]:order-last`, so when stacked it sits above the problems.
- Panel: `rounded-lg border bg-card p-4`; an `h2` "Properties" in the uppercase header style; then a `dl` with terms 90 px wide. Its rows are Runtime (the machine as in section 20: the name in `font-mono break-all`, "(created …)" on a name clash, the neutral "revoked" badge, "Revoked Runtime" in `text-muted-foreground`; "All Runtimes" when the page has no `runtime` and `day`) and Day (`font-mono`, only for one day), then Kind, Sessions (the bare number), one row per field that has counts (Invocation, Execution or Adherence) holding label badges, and Problems (as in the table).
- Main column: one card per problem. Occurrences without uploaded text (an empty reason) are not shown, and neither is a problem left with none; when any is left out, the section 21 note comes first, once. "No problems." in `text-muted-foreground` only when there are no problems and none was left out.

## 11. Problem card

A `Card` (`rounded-lg border`, no ring or shadow).

- `CardTitle` holds an `h2` "Problem N".
- The quoted text in a `pre`: `border-l-3 border-primary bg-quote-bg rounded-r-md px-3.5 py-2.5 font-mono text-sm whitespace-pre-wrap break-words`. A problem without a quote, or with an empty one, shows "Quote: none." in `text-muted-foreground`.
- Each Session follows, stacked and separated by `border-t border-row-border`: an `h3` "Session <full id>" (the id in `font-mono break-all`) with its label badges without counts on the next line; then an `h4` "Reason" over the reason; then an `h4` "Likely cause" over the cause, and an `h4` "Suggested change" over the change and a `text-muted-foreground` paragraph "Why: <reason>", each only when present. Headings in `text-sm font-semibold` (section 5), text in `leading-relaxed break-words`; no `dl`.
- The full Session id is shown, never shortened, because it is how a result is traced back to a Session.

## 12. Empty, loading and not found

- Empty states use `EmptyState` (`components/empty-state.tsx`): a shadcn `Empty` with `rounded-lg border`, an icon (`EmptyMedia variant="icon"`, the icon `aria-hidden`) and one line of text, in the content area. The empty list keeps its sentence. The not-found page keeps the breadcrumb, which is its link back.
- Until a signed-in data page's first load answers it shows `PageSkeleton` (`components/page-skeleton.tsx`): `aria-hidden`, no `role="status"`, in the page wrapper a title bar and a `rounded-lg border bg-card` frame of 4 row placeholders (shadcn `Skeleton`), with no table, heading, `code` or text. When the data arrives the page's root wrapper fades in (section 22). After a failed first load the error shows and the skeleton never comes back.

## 13. Forms and the authorization page

A centred `Card` `max-w-sm` with the product name above it (`font-mono`). `FieldGroup` + `Field` + `FieldLabel` + `Input`; the error message in a `role="alert"` paragraph in `text-destructive`; the email input has `spellCheck={false}` and `autoComplete`. The submit button is the default (green) `Button`, disabled while the request runs.

`/authorize` uses the same centred card. The Runtime name and the code sit in a `dl` (`dt` in `text-xs text-muted-foreground`); the name has `break-all`, so a 100-character name with no spaces fits 390 px, and the code is in `font-mono`. The warning is a `text-muted-foreground` paragraph. Authorize is the default `Button` and Deny `variant="outline"`, both disabled while a request runs. State messages are plain paragraphs; errors are in `role="alert"`. While the request loads, the card holds three `Skeleton` lines in an `aria-hidden` element (no `role="status"`), and the card's content fades in when it shows anything but the skeleton lines (section 22).

No theme switch on these pages, on the landing page (`/`) or on the docs pages.

## 14. Components

- Use what is in `components/ui/` first. Add a missing component only with the pinned command in the `components/ui/` row of `docs/tech/web.md` 4.1, run in `apps/web` (never `shadcn@latest`). Then read the files it wrote, pin any package it adds and run `pnpm format`.
- Component per need: navigation `Sidebar` and `Breadcrumb`; data `Table`, `Badge` and `Card`; the results tree native `details` and `summary`; options `ToggleGroup`; empty states `EmptyState` (over `Empty`); loading `PageSkeleton` (over `Skeleton`); forms `Field`, `Input` and `Button`; dialogs `Dialog`; a shell command or token to copy `CopyBlock`; side panels `Sheet`, and the details drawer `DetailsDrawer` over it; a prompt to copy for the coding agent `CopyPromptButton`; confirmations `AlertDialog` (revoke, deletes); a choice from a short fixed list `NativeSelect`; progress `Progress`; tooltips on icon-only buttons and label badges `Tooltip` (inside its own `TooltipProvider`).
- Four generated files are edited after the CLI to carry the design: `badge.tsx` gets the variants `bad`, `good` and `neutral`, plus a 22 px height and `rounded-sm` (about 5 px); `card.tsx` gets a `border` instead of the ring, and `rounded-lg`; `tooltip.tsx` gets `border border-tooltip-border bg-tooltip text-tooltip-foreground shadow-md` on its content and `border-r border-b border-tooltip-border bg-tooltip fill-tooltip` on its arrow (the border on its outer edges), instead of `bg-foreground text-background`: an off-white with near-black text and a light gray border in light, and in dark a gray clearly lighter than the page and the cards with a lighter border (text 16.1:1 in light, 9.5:1 in dark), the only shadow in the app; `progress.tsx` passes `value` and `max` to the Radix root and moves its indicator by `100 - (value / max) * 100` percent (`max` default 100), so `max` other than 100 fills correctly. If the CLI regenerates them, carry these edits over.
- On `components/ui/` components, `className` sets layout. Colour and type come from variants and the semantic classes this skill names per element; never override a component's built-in colours with raw values.
- Built-in variants come before custom classes.
- `size-*` when width equals height; `truncate`; `cn()` for conditional classes.
- Full `Card` composition (`CardHeader`, `CardTitle`, `CardContent`); items inside their group; `asChild` for custom triggers and links (the base is Radix).
- Links are `Link`, actions are `Button`.
- Icons come from `lucide-react`: `data-icon` inside buttons, no size classes on icons inside components, decorative icons `aria-hidden`, and an `aria-label` on icon-only buttons.

## 15. Plain text

`docs/dev/security.md` A05: Grader output fields, Rule File paths, names and the email are React text. No `dangerouslySetInnerHTML`, no Markdown or HTML rendering, and no `href` built from them except through `encodeURIComponent`.

## 16. Copy

Glossary terms (`GLOSSARY.md`) keep their capitals. Headings and buttons use sentence case ("Log in", "Log out"), which overrides the guidelines' Title Case. Label text is lower case. Counts are numerals. Our own copy uses `…` for an ellipsis. Grader text is shown as it is.

## 17. Done check

Before a UI change is done:

- Check the changed files against the Rules section of [web-interface-guidelines.md](web-interface-guidelines.md). Items skipped on purpose:
  - images and media (the app has none);
  - language detection (English only);
  - font preloading (`@fontsource` serves the fonts from the app);
  - the skip link (two sidebar entries before the content, so it saves no real navigation);
  - Title Case (section 16).
- Check every changed page at 390 px wide, in light and in dark: no horizontal scroll of the page, the table container or a quote. This includes the landing page logged out and logged in (the Quick start panel and its call to action included), every docs page, `/authorize` with a long Runtime name, `/runtimes` with a long Runtime name and each dialog open (Reconnect included), and `/results` showing the tree, each delete dialog open, the details drawer open and a Copy prompt note, with the floating controls not covering a Delete or Copy prompt button when scrolled to the end, and as `no-consent@example.com` a detail page with the section 21 note, after a Copy prompt click.
- With `prefers-reduced-motion: reduce` emulated in DevTools, nothing moves and every page ends in its final state; check the loading skeleton in dark too.
- When the list page's row link or mobile row layout changes, open it once in Safari (WebKit) by hand.
- Then run the Definition of Done in `CLAUDE.md`.

## 18. Landing page

The public page at `/` (`components/landing-page.tsx`), outside the app shell. No theme switch, no images or screenshots, no interactive demos; plain sections with `Card`, `LabelBadge` and lucide icons, no client state of its own.

- Header: `SiteHeader` (`components/site-header.tsx`), shared with the docs pages: `h-14 border-b`, its content `max-w-5xl mx-auto px-4 md:px-8`. The product name on the left as in the app shell, as one `Link` to `/` named "Skill Scope home" with the same focus ring; in the middle the landing page's `nav aria-label="Page"`, `hidden lg:flex` (at `md` it wraps beside Open Evaluation Results), with in-page links (`text-sm text-muted-foreground hover:text-foreground transition-colors`) to What gets evaluated, Quick start and the Q&A; the actions on the right as `Button size="sm"`: a ghost "Docs" (`hidden sm:inline-flex`: below `sm` the footer and the Quick start link to the docs), then logged out a ghost "Log in" and a default "Register", logged in one "Open Evaluation Results". At 390 px everything stays on one line, logged out and logged in.
- Hero: the `h1` in `text-4xl font-semibold tracking-tight md:text-5xl`, its last words ("perform in real Sessions.") in a `span.text-primary` (green passes AA only as large text, which this is); the lede `text-base text-muted-foreground max-w-2xl`; the actions in `flex flex-wrap gap-3` (logged out: Register default, Log in outline); `pt-12 pb-8 md:pt-20`.
- Product frame: a `figure` holding a `div inert` with `rounded-lg border bg-muted p-2 md:p-3` around the unchanged `ReportList`; the `figcaption` in `text-xs text-muted-foreground`. No shadow, no gradient, no drawn browser chrome. The page has this one `figure`.
- Stats, after the frame and outside it: a `ul` `grid grid-cols-2 gap-4 md:grid-cols-4`, each `li` `border-t pt-3` with its number in `font-mono text-2xl font-semibold tabular-nums` and a `text-muted-foreground` line; under it a `text-xs text-muted-foreground` note. The numbers come from `GRADING_DEFAULTS` and the CLI's default cost cap.
- Sections: `py-12 md:py-16`, separated by `border-t`; the section `h2` in `text-xl font-semibold`; `gap-4` inside a section. The first five show a `font-mono text-xs text-muted-foreground` number (`01`…`05`) in a `span` above the `h2`, outside it. In order: What gets evaluated (three `Card`s with an `h3`, a sentence and label badges without counts), What does a result show? (two `Card`s: the quote `pre` of section 11, then a badge, the reason and the 130 px `dl`; a `text-xs` caption naming the mock data), What runs where? (per run mode an `h3` and an `ol` of four `rounded-lg border bg-card p-3` boxes, `flex flex-col md:flex-row gap-2`, with an `aria-hidden` `ArrowRight` between boxes, `rotate-90 md:rotate-0`; command names are box titles in `font-mono`, not `code`), Quick start, Grading runs on your machine, the Q&A (`dl` `grid gap-x-8 gap-y-6 md:grid-cols-2`, `dt` `font-medium`, `dd` `text-muted-foreground`), and the final call to action (the hero's actions).
- Quick start (`section id="quick-start"`): the one section on a full-width `bg-muted` band (`border-t`, its content in the usual `max-w-5xl` frame), so it stands out from the plain sections around it. Under the `h2` one sentence, then `grid gap-4 lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-start` with two parts:
  - The terminal panel: a `div` with `class="dark"`, so the `.dark` tokens apply inside it in both colour schemes (the only element besides `<html>` that carries the class), as `rounded-lg border bg-background text-foreground`. A title row (`border-b px-4 py-2.5 font-mono text-xs text-muted-foreground`, `TerminalIcon` in `text-primary`, "Terminal"); then an `ol` of the three steps, each `li` a `grid-cols-[1.75rem_minmax(0,1fr)]` row: the number in a `size-7 rounded-full border border-primary font-mono text-xs text-primary` ring, an `aria-hidden` `w-px bg-primary/40` line from it down to the next number, and the content: an `h3` (`text-sm font-medium`), the command as a `CopyBlock` without a caption (section 19; "Copy install command", "Copy grade command", "Copy report command") and one `text-sm text-muted-foreground` note. Under a `border-t`, a `text-xs text-muted-foreground` caption and a `pre` (`font-mono text-xs whitespace-pre-wrap break-words`, so nothing scrolls sideways) with a `text-primary` "$", `skill-scope report`, the Markdown title and the first object's heading and counts as `renderMarkdown` writes them over the mock Report, cut with "…"; no sample for an empty Report.
  - The web call to action: a `Card` with an `h3` "Or grade from the web page", one sentence, and buttons in `flex flex-wrap gap-2`: the default `Button` "Register" (`/register`) logged out or "Open Runtimes" (`/runtimes`) logged in, then an outline "Read how to connect" (`/docs/connect`).
    Every `code` on the page is a `CopyBlock`; the sample is a `pre`, not `code`.
- Footer: `border-t py-6 text-sm text-muted-foreground`; on the right a `Link` "Docs" (`/docs`) and the GitHub link, in the footer only, a plain `a` (external, same tab), both `underline-offset-4 hover:underline`.
- Only semantic tokens, so light and dark follow.

## 19. Runtimes page

The signed-in page at `/runtimes` (`components/runtimes-page.tsx`). Table frame, header row, row borders and the mobile stacking rule are as in section 9, forms and `role="alert"` errors as in section 13, and every name and error is plain text (section 15). What is new:

- Layout: the `h1` row as `flex items-center justify-between gap-4`, with "Create Runtime" (`Button size="sm"`, `PlusIcon` as `data-icon`) on the right; then two `section`s, "Runtimes" and "Grading requests", each with an `h2` in the uppercase header style (section 5). Before the first load answers only the page skeleton (section 12) shows; when it fails, the `h1` row and the `role="alert"` message show, with no tables.
- Tables: as section 9, but rows are not links (no hover, no chevron). Below `md` a Runtime row shows the name and status, then the times, each after a `text-muted-foreground` label ("Created", "Last upload") hidden from `md` up, then the buttons; a request row shows the status and time, then the Runtime, then the result, then the cost after a `text-muted-foreground` label "Cost" hidden from `md` up. A request whose Runtime is gone shows "Revoked Runtime" in `text-muted-foreground`. From `md` up the request's Runtime cell has `min-w-36`, so a short name does not break inside a word, and its start time stays on one line (`whitespace-nowrap`).
- Status badges: online `good`, offline `neutral`; request `done` `good`, `failed` `bad`, `waiting` and `running` `neutral`; the text is the status in lower case.
- Times: `<time>` in `text-muted-foreground tabular-nums`; "Never" for no upload. A request with no result yet shows a `text-faint` "—" with an `sr-only` "None yet".
- Result: a `done` request reads "12 graded, 3 skipped, 1 failed, 15 uploaded" in `tabular-nums`, with or without an estimated cost. A `failed` request shows its error, then a `mt-1 text-xs text-muted-foreground` paragraph "If this keeps failing, update the CLI on that machine to the latest release.", where "the latest release" is a plain `a` (`underline underline-offset-4`, same tab, `rel="noreferrer"`) to `LATEST_RELEASE_URL`. A `running` request with progress shows a `Progress` (`value={done} max={total}`, `aria-label="Grading progress"`, `w-24 shrink-0`) and "1 of 2 Sessions" ("Session" for a total of 1) in `min-w-0 break-words tabular-nums`, in `flex flex-wrap items-center gap-3`; without progress it shows the "—".
- Cost: the last column, header "Cost", right-aligned from `md` (`md:text-right md:whitespace-nowrap`). A `done` request with an estimated cost shows it as "$1.84" in `tabular-nums`; every other request shows a `text-faint` "—" with an `sr-only` "No cost". The options are not shown.
- Buttons: in `flex flex-wrap gap-2 md:justify-end`, so three fit at 390 px: Reconnect `variant="outline" size="sm"`, only on an offline Runtime, then Start grading `variant="outline" size="sm"`, then Revoke `variant="ghost" size="sm"` inside `AlertDialogTrigger asChild`, so focus goes back to it on close; the confirm in the revoke `AlertDialog` is a `Button variant="destructive"`, and its error is a `role="alert"` paragraph inside the dialog.
- Dialogs: `Dialog` with `DialogHeader` (`DialogTitle`, `DialogDescription`) and `DialogFooter`; every dialog has a description (the create dialog: "Name the machine you want to connect.", then the shown-once note once the token is there); a name in a title or description has `break-all`; range hints in `FieldDescription`; the model is a `NativeSelect` with `className="w-full"`, starting on its first option "Default: haiku, then sonnet". The create dialog uses `showCloseButton={false}` and its own `DialogClose` icon button (named by an `sr-only` "Close"), so it can be disabled while the create runs.
- Token and commands: each a `CopyBlock` (`components/copy-block.tsx`): an optional `text-xs font-medium` caption ("Token", "Install the CLI", "Connect the machine", "Start the daemon"); the text in one `code` with `font-mono text-xs bg-quote-bg rounded-sm px-1.5 py-0.5 wrap-anywhere select-all` (it breaks at spaces first and inside a long word only to fit 390 px, and one click selects it all); a button `variant="outline" size="sm"` with `CopyIcon` as `data-icon`, whose label names what it copies ("Copy token", "Copy install command", "Copy connect command", "Copy daemon command"), so no two share a name; the block's own note `text-muted-foreground` with `aria-live="polite"`: "Copied." or a fail note that asks the user to select the text and copy it.
- Reconnect: a `Dialog` titled "Reconnect " and the name (`break-all`), the daemon command as a `CopyBlock`, a `text-muted-foreground` paragraph for a machine that lost the token, and an `aria-live="polite"` paragraph that reads "<name> is online." once a poll sees it online while the dialog is open; the footer's "Done" closes it. It sends nothing and shows no token.

## 20. Results tree

The signed-in page at `/results` (`components/results-page.tsx`): machine → upload day → the section 9 table. Badges as in section 4 and 19, times as in section 19 (`LocalTime`), the empty state as in section 12, and every name is plain text (section 15). What is new:

- Layout: the `h1` "Evaluation Results"; then, when there are results, one `section` per machine. The page shows no cost (costs are on `/runtimes`, section 19). When a load fails, also a reload after a delete, the error line shows under the `h1`, above the tree it last read. With no results, the section 9 empty sentence. Before the load answers only the page skeleton (section 12) shows.
- Levels are native `details open` with a `summary` (keyboard and screen reader support built in): every level starts open and the user can collapse any of them. The summary keeps its default marker, so the heading inside it is `inline`.
- Level 1, the machine: a `section` in a `relative rounded-lg border bg-card` frame around a `details`; its `summary` (`cursor-pointer py-3 pr-20 pl-4`) holds an `h2` (`text-sm font-semibold`) with the name (`MachineName`: `font-mono break-all`; "(created <local date and time>)" in `text-muted-foreground` after it when another Runtime has the same name; a neutral "revoked" badge for a revoked Runtime; "Revoked Runtime" in `text-muted-foreground` for the rows with no Runtime). Right after the `summary`, an `absolute top-2 right-4 flex items-center gap-1` wrapper holds the machine's Copy prompt button (only when it has problems) and then its Delete button, at the end of the heading row; `pr-20` keeps the name clear of them. Then the days container: `mr-4 ml-4 border-l pl-2 md:ml-5 md:pl-4`, a nested-list indent with a left guide line in `--border` (the base layer's `border-border`, so it follows the theme), which holds the day levels.
- Level 2, the day: one `details open` per day inside the days container (`relative border-t first:border-t-0`); its `summary` (`cursor-pointer py-3 pr-18`) holds an `h3` "2026-12-10" (`font-mono text-sm`); right after it, an `absolute top-2 right-0 flex items-center gap-1` wrapper holds the day's Copy prompt button (only when it has problems) and then its Delete button, at the end of the heading row; then the day's table in a `pb-4` wrapper, indented with the day.
- Interactive controls sit outside every `summary`, so a click on a button never toggles a level.
- Deletes (`components/delete-results-dialog.tsx`): every Delete trigger, machine, day (at the end of their heading row, above) and table row (section 9), is an icon-only `Button variant="ghost" size="icon-sm"` with an `aria-hidden` `Trash2Icon`, whose `aria-label` and `title` (the browser's tooltip) are the same text: "Delete all results of <name>", "Delete results of <name> on <day>" and "Delete results of <kind> <object> on <day>" ("Skill", "Subagent" or "Rule File"), the name as in the dialog titles below. Each opens an `AlertDialog` (its trigger inside `AlertDialogTrigger asChild`, so focus goes back to it on close) titled "Delete all results of <name>?", "Delete the results of <name> on <day>?" or "Delete the results of <kind> <object> from <name> on <day>?", the name followed by "(created <local date and time>)" when another Runtime has the same name (`wrap-anywhere`, so a long name breaks where it must and other words stay whole; "Revoked Runtime" for the rows with no Runtime), with the description "This deletes them from the Skill Scope server only. The machine's local store keeps them, and this machine does not upload them again, unless it never received the server's answer to that upload; then it is sent again once. This cannot be undone.", Cancel and a `Button variant="destructive"` "Delete". While the request runs, Delete and Cancel are disabled and Escape does nothing; an error is a `role="alert"` paragraph in `text-destructive` inside the dialog.
- Copy prompt (`components/copy-prompt-button.tsx`): on the machine and day heading rows before Delete (above) and in each row's Prompt cell (section 9), only when that scope has problems. Each is an icon-only `Button variant="ghost" size="icon-sm"` with an `aria-hidden` `CopyIcon`, named by its `aria-label`, with the same text in a `TooltipContent side="top"` (in its own `TooltipProvider`) shown on hover and keyboard focus, never a native `title`; a tap copies, so it opens no tooltip. The texts: "Copy prompt for <name>", "Copy prompt for <name> on <day>" and, in a row, "Copy a prompt to fix <kind> <object> with your agent (from <name> on <day>)", the name as in the delete dialog titles above. It copies the prompt of `docs/tech/web.md` 1.6, which the tree never shows. Its note is an `aria-live="polite"` bubble to the left of the button, inside the row so the table's scroll box never clips it (`absolute top-1/2 right-full z-20 mr-1 w-max max-w-60 -translate-y-1/2 rounded-md bg-foreground px-2 py-1 text-xs text-background empty:hidden`), "Copied." or "Could not copy. Run skill-scope report on that machine.", cleared 4 s after the last click. The card form (`variant="card"`), used only on the detail pages and in the drawer (section 10), is a `flex flex-col gap-2.5 rounded-lg border border-primary/40 bg-card p-3` box holding, in order: the explanation sentence (`text-sm`); a preview of the prompt's first 4 lines (split at `\n`, so the preview is the prompt's fixed opening sentences, not Grader text) as React text in a `pre` with `line-clamp-4 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-muted-foreground` inside a `rounded-r-md border-l-3 border-primary bg-quote-bg px-3.5 py-2.5` wrapper (the padding on the wrapper, so it never shows the clamped fifth line), never as HTML or Markdown; then a solid `Button` (default variant, `--primary`) with `CopyIcon` as `data-icon` and the visible text "Copy prompt to fix this <kind>", named by its `aria-label`, which starts with that text (Label in Name), followed by the same note in `text-sm text-muted-foreground`, which stays. The card takes the prompt itself (`prompt`), which `ObjectDetailBody` builds with `useMemo` on the machine's Runtime, the day's Report, the kind and the name, so a re-render does not build it again; the preview and the copy use that one string.
- Floating controls (`components/results-nav.tsx`): shown only when there are results, as the last child of the page wrapper, after the machines: a `div role="group" aria-label="Results controls"` with `sticky bottom-4 z-20 flex w-fit self-start gap-1 rounded-lg border bg-card p-1`. Sticky in the content column, it is never over the sidebar, its theme switch or its account row, sticks 16 px above the window bottom while scrolling, and keeps its own place after the tree, so the last rows and their Delete buttons scroll clear of it; `w-fit self-start` keeps it off the right-side Delete buttons, and `z-20` puts it above the rows' `z-10` Copy prompt and Delete cells. It holds four `Button variant="ghost" size="icon"` (`type="button"`), each with an `aria-label`, its icon `aria-hidden` and a `TooltipContent side="top"` with the same text: "Expand all" (`ChevronsUpDownIcon`), "Collapse all" (`ChevronsDownUpIcon`), "Scroll to top" (`ArrowUpToLineIcon`), "Scroll to bottom" (`ArrowDownToLineIcon`). Expand all and Collapse all set `open` on every `details` of the page wrapper; each level stays a native `details`, so opening and closing by hand still works afterwards.

## 21. Not-uploaded note

Shown in place of text that was not uploaded (`components/not-uploaded-note.tsx`), on the detail pages (section 10) and in the details drawer (section 24).

- Frame: `flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-4`, with no heading.
- The note: one paragraph saying the text was not uploaded and the detailed report is on the machine that graded the results, so the user gives the prompt to their coding agent there.
- The prompt preview and button on one row (`flex min-w-0 items-center gap-3`): the prompt in a `code` as in section 19 but with `min-w-0 flex-1 truncate` instead of `wrap-anywhere select-all`, so it stays on one cut line at any width, with its own button and note instead of a `CopyBlock`; then "Copy prompt" `variant="outline" size="sm"` (`shrink-0`) with `CopyIcon` as `data-icon`.
- The copied note under it in `text-muted-foreground` with `aria-live="polite"`.
- The prompt is fixed plain text with nothing from the upload in it (section 15).
- Its "Copy prompt" (accessible name exactly "Copy prompt") may share the page with the section 10 Copy prompt card of the object, whose button has a different visible text and accessible name.

## 22. Motion

- Motion only on interactive elements (buttons, links, row targets, sidebar entries) or to show that something is loading or has just arrived. Static cards and text do not move on hover.
- No endless loop except the `Skeleton` pulse while loading.
- Animate opacity, transform or colour only, and name the transition property (`transition-colors`, `transition-transform`); no `transition-all` in our own code (generated `components/ui/` files keep theirs).
- In use: the row chevron (section 9); `animate-fade-in` (`app/globals.css`, 200 ms opacity) on a page's content when its data arrives and on the `/authorize` card content when it shows anything but the skeleton lines; the `Skeleton` pulse; the `Progress` fill's `transition-all` as it ships, when a poll moves it; the smooth scroll of Scroll to top and Scroll to bottom (section 20).
- Dialogs and sheets do not animate in or out: their `animate-in` classes have no effect, since `tw-animate-css` is not installed. Only the sheet's and the sidebar's own transitions run.
- `app/globals.css` turns every animation and transition off under `prefers-reduced-motion: reduce`, so components add no `motion-reduce:` classes. That rule does not reach script scrolling (`window.scrollTo`), so a script that scrolls reads `prefers-reduced-motion` itself on each scroll and scrolls instantly when it matches.

## 23. Docs pages

The public pages under `/docs` (`app/docs/`, `components/docs/`), outside the app shell, in the style of a product docs site: a table of contents on the left and one page per topic. No theme switch, no search; plain text, tables and `CopyBlock`s, no client state beyond the current path.

- Layout (`app/docs/layout.tsx`): `SiteHeader` (section 18) without the Page nav; then, in the `max-w-5xl` frame, `grid gap-6 py-6 md:grid-cols-[12rem_minmax(0,1fr)] md:gap-10 md:py-10`: an `aside` with the table of contents and a `main` (`max-w-3xl min-w-0 flex flex-col gap-10`) holding the page and the pager.
- Table of contents (`DocsToc`): a `nav aria-label="Docs"` with one `Link` per page of `DOCS_PAGES`, `block rounded-md px-2 py-1.5 text-sm transition-colors` with the focus ring; the current page `bg-accent font-medium text-foreground` and `aria-current="page"`, the others `text-muted-foreground hover:text-foreground`. From `md` up it is `sticky top-6`; below `md` the same list sits in a native `details` (`rounded-lg border bg-card`, closed) whose `summary` reads "Docs pages: <current title>". Only one of the two navs is displayed.
- Pager (`DocsPager`): a `nav aria-label="Previous and next page"` after `border-t pt-6`, `flex flex-col gap-3 sm:flex-row`, with up to two `Link` boxes (`flex-1 rounded-lg border bg-card p-3 hover:bg-accent transition-colors`): a `text-xs text-muted-foreground` "Previous" or "Next" over the page title with a chevron; Next aligned right.
- Page (`DocsArticle`): an `article` with the `h1` in `text-2xl font-semibold tracking-tight`, a `text-base text-muted-foreground` lede, then `section`s (`DocsSection`, `flex flex-col gap-3 leading-relaxed`) each with an `h2` in `text-lg font-semibold`.
- Text: paragraphs, `ul` (`list-disc pl-5 marker:text-faint`) and `ol` (`list-decimal pl-5`); a command, option or path inside a sentence in `Code` (`rounded-sm bg-quote-bg px-1 py-0.5 font-mono text-xs wrap-anywhere`); links `underline underline-offset-4 hover:text-primary`, a `Link` inside the site and a plain `a` with `rel="noreferrer"` to GitHub.
- Commands: each runnable command is a `CopyBlock` without a caption, its button named for what it copies, unique on the page. A command synopsis with placeholders (the CLI reference) is a `pre` in the quote style of section 11 with `text-xs`, without a copy button.
- Tables (`TermTable`): the `rounded-lg border bg-card` frame with the uppercase header row of section 5 from `md` up (`sr-only` below); rows separated by `border-row-border`; below `md` table, `tbody`, `tr` and `td` are all `block`, so each row shows the term over its meaning and nothing scrolls sideways at 390 px. The Labels page puts a plain `LabelBadge` in the term cell and the label's description from `LABEL_DESCRIPTIONS` (section 4) in the meaning cell; the CLI reference an option in `font-mono text-xs`.
- Copy: plain English with the glossary terms, facts from the app's constants (`docs/tech/web.md` 1.7), never a second copy of the install command or a default.

## 24. Details drawer

On `/results` only (`components/details-drawer.tsx`): a `Sheet` with `side="right"`, modal, opened by a plain left click on a row's name (section 9).

- Width: `w-full` below `sm`, then `sm:max-w-2xl`, set with `data-[side=right]:` classes so they replace the shipped width; `gap-0`.
- Header `pr-12`, so the title clears the close button: `SheetTitle asChild` around an `h2` with the name (the page keeps its one `h1`; the body's Properties and Problem headings are `h2` too) (`text-lg font-semibold break-all`), then `SheetDescription` with the kind ("Skill", "Subagent" or "Rule File").
- Body: `ObjectDetailBody` (section 10) for that machine and day in `min-h-0 flex-1 overflow-y-auto px-4 pb-4`, so it scrolls under the fixed header and always stacks; the Copy prompt card (section 20) comes first when the object has problems. No breadcrumb.
- Opening: the drawer focuses its own content (`onOpenAutoFocus`), not its first button, which can be a label badge whose tooltip would open.
- Closing: Escape, the built-in Close button and a click on the overlay. There is no `SheetTrigger`: the clicked name is kept in a ref and focused in `onCloseAutoFocus`, because Safari does not focus a link on click.
- Opening or closing never navigates or remounts the tree, so its scroll position and open and collapsed levels stay as they were.
