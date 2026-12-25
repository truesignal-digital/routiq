# ROUTIQ design system

The visual rules every screen follows. Where a rule has a guard, its id is in brackets and `pnpm lint` fails on a new violation (`tools/guards/rules.ts`, ratchet in `tools/guards/baselines.json`). Everything else is reviewed by eye.

The direction behind these rules, with mockups, is in [`docs/design/consistency/README.md`](../../docs/design/consistency/README.md). The owners chose the neutral theme on 2026-10-04 (decision 1 in `choices.html`), so the brand pass's navy tokens are not used. Since 2026-12-25 that neutral look is the ROUTIQ theme, one of four a company picks from.

## Colour

Every colour is a token in `src/styles.css`, defined under `:root` and again under `.dark`, then once more per theme (see Themes). Components use the token classes (`bg-primary`, `text-muted-foreground`, `fill-chart-1`) or `var(--token)`, never a hex value, `rgb()`, `hsl()` or `oklch()` [DS-2], and never a raw Tailwind palette shade such as `bg-red-500` (`src/palette.test.ts`).

| Token | Use |
|---|---|
| `--background` / `--foreground` | The page: pure white and near-black in light, inverted in dark |
| `--primary` | Primary buttons and strong text |
| `--selected` | What is chosen or can be followed: the open tab's line, the phone bar's current place, links. Near-black in ROUTIQ, the theme's colour in the others |
| `--muted` / `--muted-foreground` | Quiet surfaces and secondary text |
| `--border` / `--input` / `--ring` | Lines, field outlines, the focus ring |
| `--success` `--warning` `--info` `--destructive` `--signal` | Status only, never decoration |
| `--chart-1` … `--chart-5` | Chart series, in order |
| `--series-1` / `--series-2` | The two chart hues (the theme's colour, blue in ROUTIQ, then orange) for series that must be told apart: revenue and expenses, a profit bridge's rises and falls. Red, amber and green stay for status |
| `--sidebar-*` | The navigation rail |

In the ROUTIQ theme neutrals are pure greys (chroma 0); the other themes tint them with their own hue. Cream or warm off-white backgrounds are out.

The only other file that holds colour values is `src/lib/theme.ts`: it mirrors each theme's `--background` for `<meta name="theme-color">`, which cannot read a CSS variable.

### Themes

A company picks one of four ready-made looks: ROUTIQ (this document's neutral one), Océan (deep blue), Forêt (deep green) and Prune (violet). The Dashboard proposes them once; afterwards the choice is under Company settings → Company → Theme. Light or dark stays each person's own setting.

- `data-theme` on `<html>` names the theme; ROUTIQ sets none. The same attribute on any element draws what is inside it in that theme, which is how the picker shows the app in small.
- A theme sets every token except the status colours, the brand mark and the radius, in light and in dark. A new token goes in all eight blocks; `src/themes.test.ts` fails when one is missing.
- `src/themes.test.ts` also measures every text pair at 4.5:1, the focus ring at 3:1, chart colours apart for usual and colour-blind sight, and the theme's colour apart from the statuses.
- No theme is red, orange or amber: those say something is wrong or waiting.

## Type

- Faces come from the system, so nothing downloads: `--font-sans` for text, `--font-heading` for titles.
- Figures (money, counts, record numbers such as `DLA-2026-00008`, codes) use `tabular-nums` in the sans face. Never `font-mono`. [DS-1]
- Labels, eyebrows and badges are sentence case, rendered as the catalog writes them. No `uppercase` class or `text-transform`. A code the user types in capitals is capitalised in the value, not by CSS. [DS-4]
- Page title: through `PageHeader`.

## Layout

- **Pages:** `PageHeader` owns the title, an optional one-sentence description and the actions. `PageContainer` is the page frame and owns the gutters and width: one width for every page (lists, dashboards and full pages), at most 1 200 px of content, centred, in 24 px gutters (16 on a phone). Screens set no `max-w-*` of their own (guard DS-5, #658).
- **Tables:** `DataTable` only (see `apps/web/AGENTS.md`).
- **Touch:** 44 px targets on phones [H13].

## Deliberately not used

Pill-shaped buttons, numbered "01 / 02" section labels, monospace labels, italic accent words in headings, decorative gradients on content surfaces, cream backgrounds.
