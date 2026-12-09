# Design patterns (decks and interfaces)

Open this file when shaping slide structure, choosing visuals, or designing a web interface screen.

## Slide narrative & layout patterns

Structure a presentation as a sequence of decisions, not a dump of prose:

1. **Cover (`layout: "cover"`):** Title, one-line framing subtitle, presenter/date kicker. No walls of text.
2. **Section break (`layout: "section"`):** Resets attention between acts (e.g., Problem → Method → Results → Decision).
3. **Key metrics (`layout: "metrics"` + `stats`):** 2–4 KPI cards (`{value, label, note}`) with tabular numerals. Keep one takeaway in the headline.
4. **Evidence / split (`bullets` + `figure` / `table` / `drawings`):** Short bold-lead bullets on the left (`{emph, text}`), visual or table on the right.
5. **Quote (`layout: "quote"` + `quote`):** One customer, stakeholder, or principle quote with attribution.
6. **Comparison / trade-off (`table` or `chart`):** Side-by-side matrix or bar chart; highlight the winner with the mood's single accent.

Copy discipline:
- One idea per slide; headline states the conclusion, not a generic label ("Recall hits 91.5% on TSN spans" instead of "Results").
- Speaking density: ≤ 3–4 bullets, ≤ 12 words each; move detail into `notes`.
- Reading density: self-contained short paragraphs, scannable tables, or callout cards that still fit 1280×720 without scrolling.

## Visual & chart selection

| Data shape | Use |
|---|---|
| Ranked categories or model comparison | `chart: {type: "bar", unit, points}` |
| Trend over time, thresholds, or coverage curves | `chart: {type: "line", unit, points}` |
| Progress toward target or share of maximum | `chart: {type: "meters", unit, points}` |
| Part-to-whole composition (2–5 slices) | `chart: {type: "donut", unit, points}` |
| 2–4 headline KPIs with short context | `stats: [{value, label, note}]` |
| Multi-attribute comparison or exact lookup | `table: [[header...], [row...]]` |
| Architecture, screenshots, or existing diagrams | `figures` / `drawings` (preserved via `import-source.py`) |

## UI/UX 10-point priority checklist (for web interface screens)

Apply in priority order when building or reviewing an interface screen:

1. **Accessibility:** Semantic landmarks, single `<h1>`, keyboard reachability, `:focus-visible`, ARIA labels, never color-only status.
2. **Contrast:** ≥ 4.5:1 body text, ≥ 3:1 large text, borders, badges, and focus rings against their actual surface.
3. **Visual hierarchy:** One clear focal point per viewport; distinct display, heading, body, and mono/meta scales.
4. **Layout & responsiveness:** Fluid grid/flex that adapts down to mobile; no fixed 1280×720 deck stage on an interface screen.
5. **Density & rhythm:** Compact (4px/8px steps, tabular numerals) or spacious (8px/16px steps) — never mix both on one screen.
6. **Color restraint:** Ground, surface, primary ink, muted ink, border, and **one** accent from the chosen mood. Semantic hues only on real states.
7. **Interactive states:** Style hover, focus-visible, active, and disabled on real controls; include empty/loading/error states only when the screen actually has them.
8. **Typography:** System font stacks from the mood; line lengths ≤ 80 chars; tabular numerals on figures.
9. **Motion:** Use the mood's duration/easing; honor `prefers-reduced-motion: reduce`; no continuous pulse or decorative bounce.
10. **Copy clarity:** Active-voice labels ("Save changes", not "Submit"), plain user vocabulary, specific actionable error text.

## Anti-patterns to avoid

- Identical rounded cards wrapping every piece of text (SaaS card soup).
- ALL-CAPS eyebrow labels above every heading or decorative gradients behind body copy.
- Dropping source numbers, tables, screenshots, or inline SVGs when redesigning an existing deck.
- Packing > 6 data points into a donut chart or > 8 rows into a single slide table.
