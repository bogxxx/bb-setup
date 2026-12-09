# Interface contract

Build a screen that can be used, not a picture of one. Use the mood output from `scripts/pick.py` for type, color, spacing, and motion.

## Files

Deliver the standalone HTML screen or the exact project files the user asked for. Keep custom properties inside the requested page or the project's existing styles.

Do not create design.md, tokens.json, theme.css, or any other standalone design-system file unless the user explicitly asks.

## Density

Compact density uses 4px and 8px steps, tabular numerals, high information density, and restrained chrome.

Spacious density uses 8px and 16px steps, clear grouping, strong display-to-body contrast, and fewer elements per viewport.

Match the density you were asked for. Do not mix the two step systems in one screen.

## Layout and behavior

The screen responds to viewport width. It is not a fixed 1280 by 720 stage and it does not use the deck scale transform.

Use semantic landmarks that match the screen: a heading hierarchy, and header, nav, main, and footer when those regions exist.

Style the states the screen actually has. Real controls need hover, focus-visible, active, and disabled. If the screen can be empty, loading, or in error, build those states and give each a text explanation. Do not invent a loading or error state for a static screen that has no request.

Status is never color alone. Pair a status hue with a label or a second signal.

## Type and assets

Use system font stacks, unless the project already bundles fonts. Never add a font link, a font file, a new package, or an install step. Do not fetch remote images, stock photos, or icon kits. Draw a simple mark with inline SVG when a diagram is needed.

## Custom properties

When the page needs tokens, declare them on the page that uses them, using the mood output's ground, surface, ink, muted ink, border, accent, and type stacks. Semantic colors appear only when the mood output includes them, and only on state.
