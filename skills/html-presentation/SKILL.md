---
name: html-presentation
description: "Build a presentation as a standalone single-file 16:9 HTML slide deck with speaker notes, visual mood previews, charts, and print-to-PDF support, or build a deliberate web interface screen. Use when the user asks for a presentation, slides, a talk deck, or a designed HTML screen. Leave a written slide-by-slide brief to slide-brief, a .pptx or .potx file to the Office skill, a chat chart to inline-vis, and a motion explainer to animation."
---

# HTML presentation

Build a standalone 16:9 HTML slide deck or a deliberate web interface screen. Think through the audience, narrative arc, hierarchy, and emphasis. The bundled stdlib Python scripts handle mood lookup, visual previews, stage copying, source import, and slide rendering so the stage stays fixed and source data is never retyped by hand.

This is not a slide-brief, a pptx presentation, an inline-vis chat chart, an animation scene, a Canvas board, a BB Docs document, or a web-artifacts-builder app.

## How to work

Decide the mood, the hierarchy, and what each slide or screen must communicate. Use the scripts for file operations. After they write the file, inspect it and refine emphasis, layout, order, or wording where unclear. Keep every fact, list, table, embedded image, and drawing from any source deck.

Replace `/PATH/TO/THIS/SKILL` with this skill's directory.

- **Browse or pick moods (12 curated themes):**
  - `python3 /PATH/TO/THIS/SKILL/scripts/pick.py --list` prints the compact 12-mood index.
  - `python3 /PATH/TO/THIS/SKILL/scripts/pick.py "<query>" [--top N]` or `--mood <slug>` prints full tokens for one or more moods.
- **Visual direction preview (optional, before building a full deck):**
  - `python3 /PATH/TO/THIS/SKILL/scripts/preview-moods.py --dir <output-dir> [--count 3] [--moods a,b,c] [--title "..."] "<query>"` writes a standalone `mood-previews.html` comparing candidate moods side-by-side.
- **Create deck file(s):**
  - `python3 /PATH/TO/THIS/SKILL/scripts/build-decks.py --count N --dir <output-dir> "<query>"` (or `--mood <slug>`) copies the starter and sets each deck's mood CSS variables. Pass `--force` only to overwrite.
- **Import an existing HTML deck (preserves data):**
  - `python3 /PATH/TO/THIS/SKILL/scripts/import-source.py <source.html> <slides.json>` reads an existing HTML deck into `slides.json`, keeping lists, emphasis, tables, embedded images, and inline SVG drawings.
- **Render slides & print-to-PDF styles:**
  - `python3 /PATH/TO/THIS/SKILL/scripts/fill-deck.py <deck.html> <slides.json>` renders each slide and injects `@media print` rules for browser Print → Save as PDF.

### Slide JSON fields

Required: `title`, `body`, `notes`. Optional:
- `kicker`: short uppercase eyebrow label.
- `layout`: `default`, `cover`, `section`, `metrics`, `quote`, or `comparison`.
- `bullets`: `[{text, emph?}]` (paired with `figures`/`drawings`/`table`, renders two-column split).
- `stats`: `[{value, label, note?}]` (KPI metric cards with tabular numerals).
- `quote`: `{text, attribution?}` (pull-quote block).
- `table`: `[[cell, ...], ...]`, `figures`: `[src, ...]`, `drawings`: `["<svg ...>"]`.
- `chart`: `{type: "bar" | "line" | "meters" | "donut", unit?, points: [{label, value}]}`.

### References (open only when needed)

- `references/design-patterns.md` — slide storytelling, layout & chart selection matrix, 10-point UI/UX checklist, and anti-patterns.
- `references/deck-contract.md` — 1280×720 stage, keyboard map, click navigation, hash, speaker notes, density, and print/PDF invariants.
- `references/interface-contract.md` — responsive layout, compact/spacious density, states, and token rules for a web interface screen.
- `references/critique.md` — ordered post-build check (accessibility, hierarchy, contrast, density, motion, print/data legibility).

## Completion

The deck (or screen / preview) file is on disk and preserves all source data. The reply names the file paths, the chosen mood(s), and what changed. Do not paste full deck HTML or base64 image data into the reply.

## Rules

- No network, CDN, font links, stock photos, or package installs.
- No standalone token files (`MASTER.md`, `tokens.json`, `theme.css`) unless asked.
- Do not write outside the requested directory.
- Do not edit `assets/deck-starter.html`. The scripts copy it.
- No on-slide controls: no Prev or Next button, slide counter, or Notes button. A click on the right half of a slide moves forward and one on the left half moves back; the N key toggles speaker notes.
