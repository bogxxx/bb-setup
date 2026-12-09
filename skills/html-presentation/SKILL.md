---
name: html-presentation
description: "Build a presentation as a standalone single-file 16:9 HTML slide deck with speaker notes, or build a deliberate web interface screen. Use when the user asks for a presentation, slides, a talk deck, or a designed HTML screen. Leave a written slide-by-slide brief to slide-brief, a .pptx or .potx file to the Office skill, a chat chart to inline-vis, and a motion explainer to animation."
---

# HTML presentation

Build a standalone 16:9 HTML slide deck or a web interface screen. Think through the audience, the structure, and the emphasis. The scripts do the mechanical file work so the stage stays fixed and the source data does not have to be retyped by hand.

This is not a slide-brief, a pptx presentation, an inline-vis chat chart, an animation scene, a Canvas board, a BB Docs document, or a web-artifacts-builder app.

## How to work

Decide the mood, the hierarchy, and what each slide must communicate. Use the scripts for the file operations. After they write the file, read it and change emphasis, order, or wording where the result is unclear. Keep every fact, list, table, embedded image, and drawing from the source.

Replace `/PATH/TO/THIS/SKILL` with this skill's directory.

- `python3 /PATH/TO/THIS/SKILL/scripts/pick.py "<query>"` or `--mood <slug>` prints one mood.
- `python3 /PATH/TO/THIS/SKILL/scripts/build-decks.py --count N --dir <output-dir> "<query>"` copies the starter and sets the mood. Pass `--force` only to overwrite.
- `python3 /PATH/TO/THIS/SKILL/scripts/import-source.py <source.html> <slides.json>` reads an existing HTML deck into slides.json, including lists, emphasis, tables, embedded images, and inline drawings.
- `python3 /PATH/TO/THIS/SKILL/scripts/fill-deck.py <deck.html> <slides.json>` renders that record: bullets, emphasis, tables, figures, drawings, and a chart when you add one.

A chart object has `type` of `bar`, `line`, or `meters`, an optional `unit`, and `points` of `{label, value}`.

Open references/deck-contract.md when you change the stage, keyboard, or notes behavior. Open references/critique.md when you check the written file. Open references/interface-contract.md for an interface screen.

## Completion

The deck file is on disk and its slides still contain the source data. The reply names the paths and what you changed. Do not paste the deck HTML or the image data into the reply.

## Rules

- No network, CDN, font links, stock photos, or packages.
- No standalone token files unless asked.
- Do not write outside the requested directory.
- Do not edit assets/deck-starter.html. The scripts copy it.
