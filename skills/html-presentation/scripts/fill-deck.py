#!/usr/bin/env python3
"""Replace deck slides from a JSON list of title, body, notes, and optional structure."""

import argparse
import html
import json
import math
import pathlib
import re
import sys

MAIN_OPEN_RE = re.compile(
    r"<main\b(?=[^>]*\bclass=\"[^\"]*\bstage\b)[^>]*>",
)
# Decks built before the starter dropped its control bar still carry nav.hud after the slides.
NAV_RE = re.compile(
    r"<nav\b(?=[^>]*\bclass=\"[^\"]*\bhud\b)[^>]*>",
)
MAIN_CLOSE_RE = re.compile(r"</main\s*>")
SLIDE_RE = re.compile(
    r"<section\b(?=[^>]*\bclass=\"[^\"]*\bslide\b)[^>]*>.*?</section>",
    re.DOTALL,
)

INK = "var(--ink)"
MUTED = "var(--muted)"
ACCENT = "var(--accent)"
SURFACE = "var(--surface)"
CHART_KEYS = {"type", "unit", "points"}
POINT_KEYS = {"label", "value"}
CHART_TYPES = {"bar", "line", "meters", "donut"}
LAYOUT_TYPES = {"default", "cover", "section", "metrics", "quote", "comparison"}
STAT_KEYS = {"value", "label", "note"}
QUOTE_KEYS = {"text", "attribution"}
BULLET_KEYS = {"text", "emph"}
DATA_IMAGE_SRC = re.compile(
    r"^data:image/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+$"
)
STRUCTURE_STYLE_RE = re.compile(
    r"<style\b[^>]*\bid\s*=\s*(?:([\"'])deck-structure\1|deck-structure\b)[^>]*>.*?</style>",
    re.IGNORECASE | re.DOTALL,
)
STRUCTURE_CSS = """
  .kicker {
    color: var(--accent);
    text-transform: uppercase;
    letter-spacing: 0.16em;
  }

  .slide-dense {
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow: hidden;
  }

  .slide.slide-dense .kicker {
    font-size: 16px;
    line-height: 1.2;
  }

  .slide.slide-dense h1,
  .slide.slide-dense[data-slide] h1 {
    font-size: 36px;
    line-height: 1.1;
  }

  .slide.slide-dense p {
    font-size: 20px;
    line-height: 1.35;
  }

  .slide ul {
    margin: 0;
    padding: 0 0 0 1.2em;
    list-style: disc;
  }

  .slide li {
    margin: 0 0 14px;
    padding: 0;
    line-height: 1.35;
  }

  .slide-dense li {
    font-size: 20px;
    line-height: 1.35;
  }

  .slide li:last-child {
    margin-bottom: 0;
  }

  .slide li::marker {
    color: var(--accent);
  }

  .slide strong {
    color: var(--ink);
    font-weight: 800;
  }

  .slide-dense .slide-copy {
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    max-width: 100%;
    overflow: hidden;
  }

  .slide-dense .slide-copy > .slide-split,
  .slide-dense .slide-copy > .figure-panel {
    flex: 1 1 auto;
    min-height: 0;
  }

  .slide-split {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 28px;
    align-items: start;
    min-width: 0;
    min-height: 0;
  }

  .slide-split-main,
  .slide-split-side {
    min-width: 0;
    min-height: 0;
  }

  .slide-split-side {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .figure-panel {
    margin: 0;
    max-width: 100%;
    height: auto;
    overflow: hidden;
    background: var(--surface);
    border: 1px solid var(--muted);
    border-radius: var(--radius);
    padding: 12px;
  }

  .figure-panel img,
  .figure-panel svg {
    display: block;
    max-width: 100%;
    max-height: 280px;
    height: auto;
    object-fit: contain;
  }

  .figure-panel svg {
    width: 100%;
  }

  .slide table {
    width: 100%;
    border-collapse: collapse;
    background: var(--surface);
  }

  .slide th,
  .slide td {
    border: 1px solid var(--muted);
    padding: 8px 10px;
    text-align: left;
    vertical-align: top;
    line-height: 1.35;
  }

  .slide-dense th,
  .slide-dense td {
    font-size: 16px;
  }

  .slide.layout-cover .slide-copy,
  .slide.layout-section .slide-copy {
    justify-content: center;
    max-width: 960px;
  }

  .slide.layout-cover h1,
  .slide.layout-cover[data-slide] h1 {
    font-size: 60px;
    line-height: 1.04;
  }

  .slide.layout-section h1,
  .slide.layout-section[data-slide] h1 {
    font-size: 52px;
    line-height: 1.08;
    border-left: 6px solid var(--accent);
    padding-left: 24px;
  }

  .stat-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 18px;
    margin-top: 8px;
  }

  .stat-card {
    background: var(--surface);
    border: 1px solid var(--muted);
    border-radius: var(--radius);
    padding: 18px 20px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .stat-value {
    font-family: var(--font-display);
    font-size: 40px;
    font-weight: 700;
    line-height: 1.05;
    color: var(--accent);
    font-variant-numeric: tabular-nums;
  }

  .stat-label {
    font-size: 18px;
    font-weight: 600;
    color: var(--ink);
  }

  .stat-note {
    font-size: 14px;
    color: var(--muted);
  }

  .slide-quote {
    margin: 12px 0 0;
    padding: 20px 28px;
    background: var(--surface);
    border-left: 6px solid var(--accent);
    border-radius: var(--radius);
  }

  .slide-quote p {
    font-family: var(--font-display);
    font-size: 30px;
    line-height: 1.25;
    margin: 0;
  }

  .slide-quote footer {
    margin-top: 12px;
    font-family: var(--font-mono);
    font-size: 15px;
    color: var(--muted);
  }

  @media print {
    @page {
      size: 1280px 720px;
      margin: 0;
    }
    html, body {
      height: auto;
      overflow: visible;
      background: var(--bg);
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .viewport {
      display: block;
      width: auto;
      height: auto;
      overflow: visible;
    }
    .stage {
      width: 1280px;
      height: auto;
      transform: none !important;
      overflow: visible;
    }
    .slide {
      position: relative !important;
      width: 1280px;
      height: 720px;
      opacity: 1 !important;
      visibility: visible !important;
      pointer-events: auto !important;
      break-after: page;
      page-break-after: always;
    }
    .slide:last-of-type {
      break-after: auto;
      page-break-after: auto;
    }
    .hud, .notes-drawer, .sr-only {
      display: none !important;
    }
  }
"""


def figure_src_attribute(src):
    if not isinstance(src, str):
        return None
    text = src.strip()
    if not text:
        return None
    lowered = text.lower()
    if lowered.startswith(("http://", "https://", "//", "javascript:", "file:")):
        return None
    if DATA_IMAGE_SRC.fullmatch(text):
        return text
    if lowered.startswith("data:"):
        return None
    return html.escape(text, quote=True)


def slide_figures(slide):
    figures = slide.get("figures")
    if isinstance(figures, list) and figures:
        return figures
    figure = slide.get("figure")
    if isinstance(figure, str) and figure:
        return [figure]
    return []


def is_number(value):
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(value)
    )


def one_line(text):
    return text.replace("\r\n", " ").replace("\n", " ").replace("\r", " ")


def format_number(value):
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    if isinstance(value, float):
        return format(value, ".6g")
    return str(value)


def format_value(value, unit):
    number = format_number(value)
    if unit:
        return number + " " + unit
    return number


def num(value):
    text = f"{float(value):.4f}"
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    if text in ("", "-0"):
        return "0"
    return text


def share_of_peak(value, peak_value):
    if peak_value <= 0 or value <= 0:
        return 0.0
    if value >= peak_value:
        return 1.0
    return value / float(peak_value)


def load_slides(path):
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return None, "Slides JSON must be a non-empty list."
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        return None, "Slides JSON must be a non-empty list."
    if not isinstance(data, list) or len(data) == 0:
        return None, "Slides JSON must be a non-empty list."
    slides = []
    for index, item in enumerate(data, start=1):
        slide, error = parse_slide(item, index)
        if error:
            return None, error
        slides.append(slide)
    return slides, None


def parse_slide(item, index):
    if not isinstance(item, dict):
        return None, "Slides JSON must be a non-empty list."
    title = item.get("title")
    body = item.get("body")
    notes = item.get("notes")
    if (
        not isinstance(title, str)
        or not isinstance(body, str)
        or not isinstance(notes, str)
    ):
        return None, "Slides JSON must be a non-empty list."
    slide = {"title": title, "body": body, "notes": notes}
    if "kicker" in item:
        kicker = item["kicker"]
        if not isinstance(kicker, str):
            return None, "Slides JSON must be a non-empty list."
        slide["kicker"] = kicker
    if "bullets" in item:
        bullets, error = parse_bullets(item["bullets"])
        if error:
            return None, f"Slide {index} bullets are invalid: {error}"
        slide["bullets"] = bullets
    if "figure" in item:
        figure = item["figure"]
        if not isinstance(figure, str):
            return None, f"Slide {index} figure is invalid: figure must be a string."
        slide["figure"] = figure
    if "figures" in item:
        figures, error = parse_string_list(item["figures"], "figures")
        if error:
            return None, f"Slide {index} figures is invalid: {error}"
        slide["figures"] = figures
    if "drawings" in item:
        drawings, error = parse_string_list(item["drawings"], "drawings")
        if error:
            return None, f"Slide {index} drawings is invalid: {error}"
        slide["drawings"] = drawings
    if "table" in item:
        table, error = parse_table_rows(item["table"])
        if error:
            return None, f"Slide {index} table is invalid: {error}"
        slide["table"] = table
    if "chart" in item:
        chart, error = parse_chart(item["chart"])
        if error:
            return None, f"Slide {index} chart is invalid: {error}"
        slide["chart"] = chart
    if "layout" in item:
        layout = item["layout"]
        if not isinstance(layout, str) or layout not in LAYOUT_TYPES:
            return None, f"Slide {index} layout is invalid: must be one of {', '.join(sorted(LAYOUT_TYPES))}."
        slide["layout"] = layout
    if "stats" in item:
        stats, error = parse_stats(item["stats"])
        if error:
            return None, f"Slide {index} stats are invalid: {error}"
        slide["stats"] = stats
    if "quote" in item:
        quote, error = parse_quote(item["quote"])
        if error:
            return None, f"Slide {index} quote is invalid: {error}"
        slide["quote"] = quote
    return slide, None


def parse_stats(value):
    if not isinstance(value, list) or len(value) == 0:
        return None, "stats must be a non-empty list."
    items = []
    for item in value:
        if not isinstance(item, dict) or set(item) - STAT_KEYS:
            return None, "each stat must be an object with value and label."
        val = item.get("value")
        lbl = item.get("label")
        if not isinstance(val, str) or not isinstance(lbl, str):
            return None, "stat value and label must be strings."
        parsed = {"value": val, "label": lbl}
        if "note" in item:
            note = item["note"]
            if not isinstance(note, str):
                return None, "stat note must be a string."
            parsed["note"] = note
        items.append(parsed)
    return items, None


def parse_quote(value):
    if not isinstance(value, dict) or set(value) - QUOTE_KEYS:
        return None, "quote must be an object with text and optional attribution."
    text = value.get("text")
    if not isinstance(text, str) or not text.strip():
        return None, "quote text must be a non-empty string."
    parsed = {"text": text}
    if "attribution" in value:
        attr = value["attribution"]
        if not isinstance(attr, str):
            return None, "quote attribution must be a string."
        parsed["attribution"] = attr
    return parsed, None


def parse_string_list(value, label):
    if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
        return None, f"{label} must be a list of strings."
    return list(value), None


def parse_bullets(value):
    if not isinstance(value, list):
        return None, "bullets must be a list."
    items = []
    for item in value:
        if not isinstance(item, dict) or set(item) - BULLET_KEYS:
            return None, "each bullet must be an object with text."
        text = item.get("text")
        if not isinstance(text, str):
            return None, "bullet text must be a string."
        parsed = {"text": text}
        if "emph" in item:
            emph = item["emph"]
            if not isinstance(emph, str):
                return None, "bullet emph must be a string."
            parsed["emph"] = emph
        items.append(parsed)
    return items, None


def parse_table_rows(value):
    if not isinstance(value, list):
        return None, "table must be a list of rows."
    rows = []
    for row in value:
        if not isinstance(row, list) or any(not isinstance(cell, str) for cell in row):
            return None, "table rows must be lists of strings."
        rows.append(list(row))
    return rows, None


def parse_chart(chart):
    if not isinstance(chart, dict):
        return None, "chart must be an object."
    if set(chart) - CHART_KEYS:
        return None, "chart has an unknown field."
    kind = chart.get("type")
    if kind not in CHART_TYPES:
        return None, "type must be bar, line, meters, or donut."
    unit = ""
    if "unit" in chart:
        unit = chart["unit"]
        if not isinstance(unit, str):
            return None, "unit must be a string."
    points = chart.get("points")
    if not isinstance(points, list):
        return None, "points must be a list."
    parsed = []
    for point in points:
        parsed_point, error = parse_point(point)
        if error:
            return None, error
        parsed.append(parsed_point)
    minimum = 1 if kind == "meters" else 2
    if len(parsed) < minimum:
        noun = "point" if minimum == 1 else "points"
        return None, f"{kind} needs at least {minimum} {noun}."
    return {"type": kind, "unit": unit, "points": parsed}, None


def parse_point(point):
    if not isinstance(point, dict) or set(point) != POINT_KEYS:
        return None, "each point must be an object with label and value."
    label = point["label"]
    value = point["value"]
    if not isinstance(label, str):
        return None, "point label must be a string."
    if not is_number(value):
        return None, "point value must be a number."
    return {"label": label, "value": value}, None


def svg_text(x, y, content, fill, size, anchor=None, weight=None):
    attrs = [
        f'x="{num(x)}"',
        f'y="{num(y)}"',
        f'fill="{fill}"',
        f'font-size="{size}"',
    ]
    if anchor:
        attrs.append(f'text-anchor="{anchor}"')
    if weight:
        attrs.append(f'font-weight="{weight}"')
    escaped = html.escape(one_line(content))
    return f'        <text {" ".join(attrs)}>{escaped}</text>'


def svg_rect(x, y, width, height, fill, stroke=None):
    stroke_attr = ""
    if stroke:
        stroke_attr = f' stroke="{stroke}" stroke-width="1"'
    return (
        f'        <rect x="{num(x)}" y="{num(y)}" width="{num(width)}" '
        f'height="{num(height)}" fill="{fill}"{stroke_attr}/>'
    )


def chart_summary(chart):
    parts = []
    for point in chart["points"]:
        label = one_line(point["label"])
        parts.append(label + " " + format_value(point["value"], chart["unit"]))
    return chart["type"] + " chart: " + ", ".join(parts)


def svg_wrap(height, summary, inner):
    label = html.escape(one_line(summary), quote=True)
    body = "\n".join(inner)
    return (
        f'      <svg class="chart" viewBox="0 0 1000 {height}" width="100%" '
        f'role="img" aria-label="{label}" font-family="inherit" overflow="visible" '
        f'style="display:block;width:100%;height:auto;margin-top:20px">\n'
        f"{body}\n"
        f"      </svg>"
    )


def render_bar(chart):
    points = chart["points"]
    row_h = 64
    height = row_h * len(points)
    peak_value = max(point["value"] for point in points)
    lines = []
    for index, point in enumerate(points):
        top = index * row_h
        lines.append(svg_text(0, top + 22, point["label"], INK, 22))
        lines.append(
            svg_text(
                1000,
                top + 22,
                format_value(point["value"], chart["unit"]),
                MUTED,
                20,
                anchor="end",
            )
        )
        bar_y = top + 34
        lines.append(svg_rect(0, bar_y, 1000, 18, SURFACE, MUTED))
        width = 1000 * share_of_peak(point["value"], peak_value)
        if width > 0:
            lines.append(svg_rect(0, bar_y, width, 18, ACCENT))
    return svg_wrap(height, chart_summary(chart), lines)


def point_anchor(count, index):
    if index == 0:
        return "start"
    if index == count - 1:
        return "end"
    return "middle"


def render_line(chart):
    points = chart["points"]
    count = len(points)
    top_pad = 36
    plot_h = 150
    height = top_pad + plot_h + 40
    pad_x = 12
    span_x = 1000 - (pad_x * 2)
    values = [point["value"] for point in points]
    low = min(values)
    high = max(values)
    span = high - low
    coords = []
    for index, point in enumerate(points):
        x = pad_x + span_x * index / (count - 1)
        if span == 0:
            y = top_pad + plot_h / 2.0
        else:
            y = top_pad + (high - point["value"]) / span * plot_h
        coords.append((x, y))
    series = " ".join(f"{num(x)},{num(y)}" for x, y in coords)
    lines = [
        (
            f'        <polyline fill="none" stroke="{ACCENT}" stroke-width="3" '
            f'stroke-linejoin="round" stroke-linecap="round" points="{series}"/>'
        )
    ]
    for index, point in enumerate(points):
        x, y = coords[index]
        anchor = point_anchor(count, index)
        lines.append(
            f'        <circle cx="{num(x)}" cy="{num(y)}" r="5" fill="{ACCENT}"/>'
        )
        lines.append(
            svg_text(
                x,
                y - 16,
                format_value(point["value"], chart["unit"]),
                INK,
                16,
                anchor=anchor,
            )
        )
        lines.append(
            svg_text(x, y + 24, point["label"], MUTED, 18, anchor=anchor)
        )
    return svg_wrap(height, chart_summary(chart), lines)


def render_meters(chart):
    points = chart["points"]
    count = len(points)
    height = 156
    peak_value = max(point["value"] for point in points)
    if count <= 2:
        value_size = 56
    elif count <= 4:
        value_size = 44
    else:
        value_size = 32
    lines = []
    column = 1000.0 / count
    for index, point in enumerate(points):
        center = column * index + column / 2.0
        track = min(180.0, max(12.0, column - 32.0))
        track_x = center - track / 2.0
        lines.append(
            svg_text(
                center,
                62,
                format_value(point["value"], chart["unit"]),
                INK,
                value_size,
                anchor="middle",
                weight="700",
            )
        )
        lines.append(
            svg_text(center, 96, point["label"], MUTED, 18, anchor="middle")
        )
        lines.append(svg_rect(track_x, 116, track, 8, SURFACE, MUTED))
        filled = track * share_of_peak(point["value"], peak_value)
        if filled > 0:
            lines.append(svg_rect(track_x, 116, filled, 8, ACCENT))
    return svg_wrap(height, chart_summary(chart), lines)


def render_donut(chart):
    points = chart["points"]
    unit = chart["unit"]
    total = sum(max(0.0, float(p["value"])) for p in points)
    if total <= 0:
        total = 1.0
    cx, cy, r = 170.0, 120.0, 84.0
    circ = 2.0 * math.pi * r
    palette = [ACCENT, INK, MUTED, SURFACE]
    lines = [
        f'        <circle cx="{num(cx)}" cy="{num(cy)}" r="{num(r)}" '
        f'fill="none" stroke="{SURFACE}" stroke-width="32"/>'
    ]
    offset = 0.0
    for idx, point in enumerate(points):
        val = max(0.0, float(point["value"]))
        share = val / total
        seg = share * circ
        color = palette[idx % len(palette)]
        opacity = "1" if idx < 3 else "0.65"
        lines.append(
            f'        <circle cx="{num(cx)}" cy="{num(cy)}" r="{num(r)}" '
            f'fill="none" stroke="{color}" stroke-opacity="{opacity}" stroke-width="32" '
            f'stroke-dasharray="{num(seg)} {num(circ)}" '
            f'stroke-dashoffset="{num(-offset)}" '
            f'transform="rotate(-90 {num(cx)} {num(cy)})"/>'
        )
        offset += seg
    lines.append(
        svg_text(cx, cy + 8, format_value(total, unit), INK, 26, anchor="middle", weight="700")
    )
    row_y = 44.0
    for idx, point in enumerate(points):
        val = max(0.0, float(point["value"]))
        pct = round(100.0 * val / total)
        color = palette[idx % len(palette)]
        lines.append(svg_rect(340, row_y - 14, 18, 18, color, MUTED))
        lines.append(svg_text(372, row_y + 1, point["label"], INK, 20))
        lines.append(
            svg_text(
                970,
                row_y + 1,
                f"{format_value(point['value'], unit)} ({pct}%)",
                MUTED,
                20,
                anchor="end",
                weight="600",
            )
        )
        row_y += 38.0
    height = max(240, int(row_y + 16))
    return svg_wrap(height, chart_summary(chart), lines)


def render_chart(chart):
    kind = chart["type"]
    if kind == "bar":
        return render_bar(chart)
    if kind == "line":
        return render_line(chart)
    if kind == "donut":
        return render_donut(chart)
    return render_meters(chart)


def render_stats(stats, indent):
    if not stats:
        return []
    pad = " " * indent
    lines = [f'{pad}<div class="stat-grid">']
    for item in stats:
        lines.append(f'{pad}  <div class="stat-card">')
        lines.append(f'{pad}    <div class="stat-value">{html.escape(item["value"])}</div>')
        lines.append(f'{pad}    <div class="stat-label">{html.escape(item["label"])}</div>')
        if item.get("note"):
            lines.append(f'{pad}    <div class="stat-note">{html.escape(item["note"])}</div>')
        lines.append(f'{pad}  </div>')
    lines.append(f'{pad}</div>')
    return lines


def render_quote(quote, indent):
    if not quote:
        return []
    pad = " " * indent
    lines = [f'{pad}<blockquote class="slide-quote">']
    lines.append(f'{pad}  <p>{html.escape(quote["text"])}</p>')
    if quote.get("attribution"):
        lines.append(f'{pad}  <footer>— {html.escape(quote["attribution"])}</footer>')
    lines.append(f'{pad}</blockquote>')
    return lines


def render_bullets(bullets, indent):
    if not bullets:
        return []
    pad = " " * indent
    lines = [f"{pad}<ul>"]
    for item in bullets:
        emph = item.get("emph") or ""
        text = item.get("text") or ""
        if emph:
            content = f"<strong>{html.escape(emph)}</strong>"
            if text:
                content += " " + html.escape(text)
        else:
            content = html.escape(text)
        lines.append(f"{pad}  <li>{content}</li>")
    lines.append(f"{pad}</ul>")
    return lines


def render_panel(figures, drawings, indent):
    pad = " " * indent
    inner = " " * (indent + 2)
    images = []
    for src in figures:
        attr = figure_src_attribute(src)
        if attr is None:
            continue
        images.append(
            f'{inner}<img src="{attr}" alt="" style="object-fit:contain">'
        )
    kept_drawings = []
    for drawing in drawings:
        if isinstance(drawing, str) and drawing:
            kept_drawings.append(drawing)
    if not images and not kept_drawings:
        return []
    lines = [f'{pad}<figure class="figure-panel">']
    lines.extend(images)
    lines.extend(kept_drawings)
    lines.append(f"{pad}</figure>")
    return lines


def render_table(rows, indent):
    if not rows:
        return []
    pad = " " * indent
    lines = [f"{pad}<table>"]
    for row in rows:
        cells = "".join(f"<td>{html.escape(cell)}</td>" for cell in row)
        lines.append(f"{pad}  <tr>{cells}</tr>")
    lines.append(f"{pad}</table>")
    return lines


def render_slide(slide, number, total):
    active = number == 1
    layout = slide.get("layout", "default")
    classes = ["slide", "slide-dense"]
    if layout != "default":
        classes.append(f"layout-{layout}")
    if active:
        classes.append("is-active")
    class_name = " ".join(classes)
    hidden = "false" if active else "true"
    inert = "" if active else " inert"
    lines = [
        (
            f'    <section class="{class_name}" data-slide="{number}" '
            f'aria-roledescription="slide" aria-label="Slide {number} of {total}" '
            f'aria-hidden="{hidden}"{inert}>'
        ),
        '      <div class="slide-copy">',
    ]
    if "kicker" in slide:
        lines.append(f'        <p class="kicker">{html.escape(slide["kicker"])}</p>')
    lines.append(f'        <h1 class="entrance">{html.escape(slide["title"])}</h1>')
    for line in slide["body"].splitlines():
        if line.strip():
            lines.append(f'        <p class="entrance">{html.escape(line)}</p>')
    lines.extend(render_stats(slide.get("stats") or [], 8))
    lines.extend(render_quote(slide.get("quote"), 8))
    bullets = slide.get("bullets") or []
    figures = slide_figures(slide)
    drawings = slide.get("drawings") or []
    figure_lines = render_panel(figures, drawings, 8)
    table_lines = render_table(slide.get("table") or [], 8)
    if bullets and (figure_lines or table_lines):
        lines.append('        <div class="slide-split">')
        lines.append('          <div class="slide-split-main">')
        lines.extend(render_bullets(bullets, 12))
        lines.append("          </div>")
        lines.append('          <div class="slide-split-side">')
        lines.extend(render_panel(figures, drawings, 12))
        lines.extend(render_table(slide.get("table") or [], 12))
        lines.append("          </div>")
        lines.append("        </div>")
    else:
        lines.extend(render_bullets(bullets, 8))
        lines.extend(figure_lines)
        lines.extend(table_lines)
    lines.append("      </div>")
    if "chart" in slide:
        lines.append(render_chart(slide["chart"]))
    lines.append(
        f'      <aside class="slide-notes" hidden>{html.escape(slide["notes"])}</aside>'
    )
    lines.append("    </section>")
    return "\n".join(lines)


def ensure_structure_style(document):
    block = '<style id="deck-structure">' + STRUCTURE_CSS + "</style>"
    if STRUCTURE_STYLE_RE.search(document):
        return STRUCTURE_STYLE_RE.sub(lambda _m: block, document, count=1)
    match = re.search(r"</head\s*>", document, re.IGNORECASE)
    if match:
        return document[: match.start()] + block + "\n" + document[match.start() :]
    match = re.search(r"<body\b", document, re.IGNORECASE)
    if match:
        return document[: match.start()] + block + "\n" + document[match.start() :]
    return block + "\n" + document


def render_slides(slides):
    total = len(slides)
    return "\n".join(
        render_slide(slide, number, total)
        for number, slide in enumerate(slides, start=1)
    )


def replace_slides(document, slides_html):
    main = MAIN_OPEN_RE.search(document)
    if main is None:
        return None
    # The slides end at the old control bar when the deck has one, else at </main>.
    tail = NAV_RE.search(document, main.end()) or MAIN_CLOSE_RE.search(document, main.end())
    if tail is None:
        return None
    end = tail.start()
    region = document[main.end() : end]
    cleaned = SLIDE_RE.sub("", region)
    if SLIDE_RE.search(cleaned):
        return None
    if cleaned.strip() == "":
        line_start = document.rfind("\n", 0, end) + 1
        indent = document[line_start:end]
        if indent.strip() != "":
            indent = "    "
        new_region = "\n" + slides_html + "\n" + indent
    else:
        new_region = "\n" + slides_html + "\n" + cleaned.lstrip("\n")
    return document[: main.end()] + new_region + document[end:]


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Replace deck slides from a JSON list."
    )
    parser.add_argument("deck", help="Path to the deck HTML file")
    parser.add_argument("slides_json", help="Path to a JSON list of slides")
    args = parser.parse_args(argv)

    deck = pathlib.Path(args.deck)
    slides_path = pathlib.Path(args.slides_json)
    if not deck.is_file():
        print(f"Deck not found: {deck}", file=sys.stderr)
        return 1
    if not slides_path.is_file():
        print(f"Slides not found: {slides_path}", file=sys.stderr)
        return 1

    slides, error = load_slides(slides_path)
    if slides is None:
        print(error, file=sys.stderr)
        return 1

    document = deck.read_text(encoding="utf-8")
    updated = replace_slides(ensure_structure_style(document), render_slides(slides))
    if updated is None:
        print("Deck is missing main.stage.", file=sys.stderr)
        return 1
    deck.write_text(updated, encoding="utf-8")
    print(f"slides: {len(slides)} path: {deck.resolve()}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
