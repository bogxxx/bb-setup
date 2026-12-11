# Critique

Inspect the written file on disk and fix failures against the picked mood and the contract, in the order accessibility, hierarchy, contrast, density, motion. Do not critique markup that has not been written to a file. Fix every clear failure in the file and re-check the affected item before showing the result. A failure is a miss against the picked mood, the deck contract, or the interface contract, not a matter of taste.

## 1. Accessibility

Landmarks match the regions on the screen. The heading sequence is coherent on what is actually exposed. A deck exposes the active slide's heading; inactive slides are `aria-hidden`.

The deliverable works from the keyboard alone. On a deck, the full key map in the deck contract works and the N key opens and closes the notes drawer. On an interface, every control can be reached and used without a pointer.

A deck also works from the pointer alone: a click or tap on the right half of the stage shows the next slide, and one on the left half shows the previous slide. The slide carries no previous or next button, no slide counter, and no Notes button.

`:focus-visible` is visible on every interactive element. The polite live region announces a deck slide change. Controls and the notes region have accessible names.

`prefers-reduced-motion: reduce` removes slide transitions and entrance animations. Status is not conveyed by color alone.

## 2. Hierarchy

Each slide or each primary region has one focal point. Type has distinct display, heading, body, and meta levels that match the picked mood's scale. Alignment is consistent: one column edge, or a grid the mood already asked for. Do not center one block and left-align the next without a reason in the picked mood.

## 3. Contrast

Body text is at least 4.5:1 against the background it actually sits on. Large text and UI boundaries, including cards, badges, focus rings, and muted text, are at least 3:1 against their own background. Check ink on the ground, on surfaces, and on the accent field. Do not judge contrast against the page ground when the letters sit on a different fill.

## 4. Density

The spacing matches the agreed mode: speaking or reading on a deck, compact or spacious on an interface.

On a deck, nothing overflows, clips, or grows an inner scrollbar on the 1280 by 720 stage. Headings and body meet the floor for that density. Nothing but slide content is drawn on the stage.

On an interface, gaps follow the 4px and 8px steps or the 8px and 16px steps from the picked mood, groups are even, and the screen does not feel padded with the other density's rhythm.

## 5. Motion

Duration, easing, and the kinds of transitions match the chosen mood. Motion stays restrained even in bold-poster: a short sequence, then still. Animation does not block keyboard or pointer input. Under reduced motion, the same actions happen with elements in their final state.

## 6. Print & data legibility (decks)

Verify that filled decks keep `@media print` in `<style id="deck-structure">` so browser Print → Save as PDF outputs one 1280×720 landscape page per slide without the speaker notes. Check that `stats` cards, `table` cells, and `chart` labels do not clip or collide.
