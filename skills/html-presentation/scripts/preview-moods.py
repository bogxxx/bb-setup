#!/usr/bin/env python3
"""Generate a self-contained HTML preview sheet comparing candidate moods."""

import argparse
import html
import importlib.util
import pathlib
import sys

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent


def load_script(module_name, filename):
    path = SCRIPT_DIR / filename
    spec = importlib.util.spec_from_file_location(module_name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module


def card_html(slug, mood, values, title, subtitle):
    bg = values["--bg"]
    surface = values["--surface"]
    ink = values["--ink"]
    muted = values["--muted"]
    accent = values.get("--accent", ink)
    font_display = values["--font-display"]
    font_body = values["--font-body"]
    font_mono = values["--font-mono"]
    radius = values.get("--radius", "6px")
    avoid = html.escape(mood.get("avoid_when", ""))
    kws = html.escape(", ".join(mood.get("keywords", [])[:6]))
    esc_slug = html.escape(slug)
    esc_title = html.escape(title)
    esc_subtitle = html.escape(subtitle)

    swatches = "".join(
        f'<span class="swatch" title="{label}: {val}" style="background:{val}"></span>'
        for label, val in (
            ("bg", bg),
            ("surface", surface),
            ("ink", ink),
            ("muted", muted),
            ("accent", accent),
        )
    )

    return f"""    <article class="preview-card">
      <div class="mini-stage" style="background:{bg};color:{ink};font-family:{font_body};border-radius:{radius}">
        <div class="mini-kicker" style="color:{accent};font-family:{font_mono}">01 / VISUAL DIRECTION</div>
        <h2 class="mini-title" style="font-family:{font_display}">{esc_title}</h2>
        <p class="mini-sub" style="color:{muted}">{esc_subtitle}</p>
        <div class="mini-row">
          <div class="mini-kpi" style="background:{surface};border:1px solid {muted};border-radius:{radius}">
            <div class="mini-kpi-val" style="color:{accent};font-family:{font_display}">94.2%</div>
            <div class="mini-kpi-lbl" style="color:{muted};font-family:{font_mono}">PRIMARY METRIC</div>
          </div>
          <div class="mini-bars" style="background:{surface};border:1px solid {muted};border-radius:{radius}">
            <div class="mini-bar-row"><span>A</span><span class="mini-track"><span style="width:92%;background:{accent}"></span></span></div>
            <div class="mini-bar-row"><span>B</span><span class="mini-track"><span style="width:68%;background:{ink}"></span></span></div>
            <div class="mini-bar-row"><span>C</span><span class="mini-track"><span style="width:45%;background:{muted}"></span></span></div>
          </div>
        </div>
      </div>
      <div class="meta">
        <div class="meta-head">
          <strong>{esc_slug}</strong>
          <span class="swatches">{swatches}</span>
        </div>
        <div class="meta-kws">Best for: {kws}</div>
        <div class="meta-avoid">{avoid}</div>
      </div>
    </article>"""


def build_page(cards, heading):
    esc_heading = html.escape(heading)
    joined = "\n".join(cards)
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{esc_heading} — Mood previews</title>
<style>
  * {{ box-sizing: border-box; }}
  body {{
    margin: 0;
    padding: 32px;
    background: #eef1f5;
    color: #161b22;
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  }}
  header {{ max-width: 1320px; margin: 0 auto 24px; }}
  header h1 {{ margin: 0 0 6px; font-size: 24px; }}
  header p {{ margin: 0; color: #526071; font-size: 14px; }}
  .grid {{
    max-width: 1320px;
    margin: 0 auto;
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(360px, 1fr));
    gap: 24px;
  }}
  .preview-card {{
    background: #ffffff;
    border: 1px solid #d0d7de;
    border-radius: 10px;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }}
  .mini-stage {{
    aspect-ratio: 16 / 9;
    padding: 24px 28px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }}
  .mini-kicker {{ font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase; }}
  .mini-title {{ margin: 6px 0 4px; font-size: 26px; line-height: 1.08; }}
  .mini-sub {{ margin: 0 0 12px; font-size: 13px; line-height: 1.35; }}
  .mini-row {{ display: grid; grid-template-columns: 1fr 1.3fr; gap: 12px; }}
  .mini-kpi, .mini-bars {{ padding: 10px 12px; }}
  .mini-kpi-val {{ font-size: 24px; font-weight: 700; line-height: 1.1; }}
  .mini-kpi-lbl {{ font-size: 10px; letter-spacing: 0.08em; margin-top: 4px; }}
  .mini-bars {{ display: flex; flex-direction: column; justify-content: center; gap: 6px; font-size: 11px; }}
  .mini-bar-row {{ display: grid; grid-template-columns: 14px 1fr; align-items: center; gap: 6px; }}
  .mini-track {{ display: block; height: 8px; background: rgba(128,128,128,0.2); border-radius: 2px; overflow: hidden; }}
  .mini-track > span {{ display: block; height: 100%; }}
  .meta {{ padding: 14px 18px 16px; display: flex; flex-direction: column; gap: 6px; font-size: 13px; }}
  .meta-head {{ display: flex; justify-content: space-between; align-items: center; gap: 8px; }}
  .swatches {{ display: inline-flex; gap: 4px; }}
  .swatch {{ width: 16px; height: 16px; border-radius: 3px; border: 1px solid rgba(0,0,0,0.2); display: inline-block; }}
  .meta-kws {{ color: #334155; }}
  .meta-avoid {{ color: #64748b; font-size: 12px; line-height: 1.35; }}
</style>
</head>
<body>
  <header>
    <h1>{esc_heading}</h1>
    <p>Compare visual directions below, then run build-decks.py with --mood &lt;slug&gt; for your chosen style.</p>
  </header>
  <main class="grid">
{joined}
  </main>
</body>
</html>
"""


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Write a self-contained HTML preview sheet comparing candidate moods."
    )
    parser.add_argument("--dir", required=True, dest="output_dir", help="Output directory")
    parser.add_argument("--count", type=int, default=3, help="Number of moods to preview (default 3)")
    parser.add_argument("--moods", help="Comma-separated mood slugs to preview")
    parser.add_argument("--title", default="Presentation Direction", help="Sample slide title")
    parser.add_argument(
        "--subtitle",
        default="One clear headline, supporting data, and disciplined contrast.",
        help="Sample slide subtitle",
    )
    parser.add_argument("query", nargs="?", help="Words describing the topic or audience")
    args = parser.parse_args(argv)

    pick = load_script("deck_pick", "pick.py")
    build = load_script("deck_build", "build-decks.py")
    moods = pick.load_moods()

    if args.moods:
        slugs = [s.strip() for s in args.moods.split(",") if s.strip()]
        unknown = [s for s in slugs if s not in moods]
        if unknown:
            print(f"Unknown mood(s): {', '.join(unknown)}", file=sys.stderr)
            return 1
        query = None
    else:
        query = args.query or "presentation"
        slugs = pick.rank_query(query, max(1, min(args.count, len(moods))))

    cards = []
    for slug in slugs:
        values = build.root_values(moods[slug], query)
        if values is None:
            print(f"Could not compute tokens for {slug}.", file=sys.stderr)
            return 1
        cards.append(card_html(slug, moods[slug], values, args.title, args.subtitle))

    out_dir = pathlib.Path(args.output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    dest = out_dir / "mood-previews.html"
    dest.write_text(build_page(cards, args.title), encoding="utf-8")
    print(f"moods: {','.join(slugs)} path: {dest.resolve()}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
