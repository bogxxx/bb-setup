# Deck contract

Build one standalone HTML file per requested deck, or N separate one-mood HTML files written one at a time when the user asks for N versions. Put the style and script in each file. Do not add a build step or a generator. Do not add a package, a font link, a remote image, or any external URL. Do not reference an external image or sprite.

The file comes from `scripts/build-decks.py`, which copies the starter and sets that file's mood CSS variables. `import-source.py` keeps the source record, including lists, emphasis, tables, embedded images, and inline drawings. You may adjust that record for emphasis and charts. `fill-deck.py` renders it. You may edit the written file afterward. Leave `assets/deck-starter.html` unchanged. Keep the behavior below.

## Stage

The viewport is 100vw by 100dvh and overflow hidden. Inside it, the logical canvas is 1280px by 720px. On load and on resize, scale that canvas with Math.min(window.innerWidth / 1280, window.innerHeight / 720). Set transform-origin to center center. Slides do not reflow and do not scroll. No inner scrollbar on the canvas.

Safe margins are 64px horizontal and 56px vertical. Slide content stays inside that rectangle.

## Slides

Each slide is a `section.slide` with `data-slide`, `aria-roledescription="slide"`, and `aria-label="Slide N of M"`. N and M are 1-indexed and M is the real total. The active slide has `aria-hidden="false"`. Every other slide has `aria-hidden="true"` and is not focusable.

A polite `aria-live` region announces the active slide when it changes.

## Keyboard

Handle keys on the window. Ignore them when the event target is a text field, and ignore them when Ctrl, Meta, or Alt is held.

- Next: ArrowRight, ArrowDown, PageDown, and Space. Call preventDefault.
- Previous: ArrowLeft, ArrowUp, PageUp, and Shift+Space. Call preventDefault.
- Home: first slide.
- End: last slide.
- KeyN: toggle speaker notes.

Do not move past either end.

## Hash

The hash is `#slide-N` with N 1-indexed. Read it on load and show that slide when N is in range. When the slide changes, update the hash with history.replaceState. Do not push a new history entry per slide.

## HUD

A minimal keyboard-focusable HUD shows previous, next, N / M, and Notes. Place it in the bottom margin band so it does not cover the safe content rectangle. Give each control a visible focus style. Previous is inert on the first slide and next is inert on the last slide.

## Speaker notes

Each slide contains `aside.slide-notes` with the `hidden` attribute. Those notes are not visible on the slide. Render the active slide's notes in a docked drawer with `role="region"` and `aria-label="Speaker notes"`. Opening the drawer must not change the canvas size and must not change the scale math. The 1280 by 720 stage stays 1280 by 720.

## Density

Speaking density: one idea on the slide. Headings at least 40px. Body at least 24px. Put spoken detail in the notes, not on the slide.

Reading density: the slide is self-contained prose, callouts, or a compact table. Headings at least 32px. Body at least 18px. Everything still sits inside the frame with no scrollbar.

## Motion

Use the duration, easing, and allowed transitions from the mood in `assets/moods.json` for the slug printed with that file. Motion must not block keyboard or pointer input. Under `prefers-reduced-motion: reduce`, disable slide transitions and entrance animations and show each slide in its final state.

## Print / PDF export

`fill-deck.py` injects `@media print` rules inside `<style id="deck-structure">` (`@page { size: 1280px 720px; margin: 0; }`, HUD and notes hidden, all slides visible, `print-color-adjust: exact`). Users export to PDF via browser Print → Save as PDF with no external tools.
