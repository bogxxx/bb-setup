#!/usr/bin/env python3
"""Copy deck starters and set one mood's CSS variables on each file."""

import argparse
import importlib.util
import pathlib
import re
import sys

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent

SLUG_ORDER = (
    "editorial-paper",
    "swiss-grid",
    "studio-dark",
    "warm-craft",
    "signal-console",
    "bold-poster",
)

TIME_RE = re.compile(r"\d+(?:\.\d+)?ms|\d+(?:\.\d+)?s")
HEX_COLOR_RE = re.compile(r"#[0-9A-Fa-f]{3,8}")
ROOT_RE = re.compile(r":root\s*\{.*?\}", re.S)


def load_script(module_name, filename):
    path = SCRIPT_DIR / filename
    spec = importlib.util.spec_from_file_location(module_name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module


def use_dark_palette(query):
    return bool(query) and "dark" in query.casefold()


def palette(mood, query):
    color = mood["color"]
    light = color.get("light")
    dark = color.get("dark")
    if isinstance(light, dict) and isinstance(dark, dict):
        if use_dark_palette(query):
            return dark
        return light
    return color


def find_stack(node, require_mono):
    if not isinstance(node, dict):
        return None
    stack = node.get("stack")
    if isinstance(stack, str) and (not require_mono or "mono" in stack.casefold()):
        return stack
    for value in node.values():
        if isinstance(value, dict):
            found = find_stack(value, require_mono)
            if found:
                return found
    return None


def mono_stack(node):
    found = find_stack(node, require_mono=True)
    if found:
        return found
    return find_stack(node, require_mono=False)


def css_radius(value):
    if value is None:
        return None
    text = str(value).strip()
    if re.fullmatch(r"0|0px|\d+(?:\.\d+)?px", text):
        return text
    match = re.search(r"\d+(?:\.\d+)?px", text)
    if match:
        return match.group(0)
    return None


def css_time(value):
    text = str(value).strip()
    match = TIME_RE.search(text)
    if match:
        return match.group(0)
    return text


def css_color(value):
    if not isinstance(value, str):
        return None
    text = value.strip()
    if HEX_COLOR_RE.fullmatch(text):
        return text
    return None


def accent_color(color):
    accent = color.get("accent")
    if not (isinstance(accent, str) and accent.strip().casefold() == "none"):
        chosen = css_color(accent)
        if chosen:
            return chosen
    for key in ("border", "primary_ink"):
        chosen = css_color(color.get(key))
        if chosen:
            return chosen
    return None


def root_values(mood, query):
    color = palette(mood, query)
    fonts = mood["type"]
    display = fonts["display"].get("stack")
    body = fonts["body"].get("stack")
    mono = mono_stack(fonts["mono_meta"])
    if not display or not body or not mono:
        return None
    values = {
        "--bg": color["ground"],
        "--surface": color["surface"],
        "--ink": color["primary_ink"],
        "--muted": color["muted_ink"],
        "--font-display": display,
        "--font-body": body,
        "--font-mono": mono,
        "--duration": css_time(mood["motion"]["duration"]),
    }
    accent = accent_color(color)
    if accent is not None:
        values["--accent"] = accent
    radius = css_radius(mood["spacing"].get("radius"))
    if radius is not None:
        values["--radius"] = radius
    return values


def apply_root(html, values):
    match = ROOT_RE.search(html)
    if match is None:
        return None
    block = match.group(0)
    for name, value in values.items():
        if "\n" in value or ";" in value:
            return None
        pattern = re.compile(rf"({re.escape(name)}\s*:\s*)([^;]*)(;)")
        block, count = pattern.subn(
            lambda found, token=value: f"{found.group(1)}{token}{found.group(3)}",
            block,
            count=1,
        )
        if count != 1:
            return None
    return html[: match.start()] + block + html[match.end() :]


def choose_slugs(first, count, available_slugs):
    slugs = [first]
    for slug in available_slugs:
        if len(slugs) == count:
            break
        if slug not in slugs:
            slugs.append(slug)
    if len(slugs) != count:
        return None
    return slugs


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Copy deck starters and set a distinct mood on each file."
    )
    parser.add_argument("--count", type=int, required=True, help="Number of decks")
    parser.add_argument("--dir", required=True, dest="output_dir", help="Output directory")
    parser.add_argument("--mood", help="Mood slug for the first deck")
    parser.add_argument("--force", action="store_true", help="Overwrite existing decks")
    parser.add_argument("query", nargs="?", help="Words that select the first mood")
    args = parser.parse_args(argv)

    if args.mood is not None and args.query is not None:
        parser.error("pass either --mood or a query, not both")
    if args.mood is None and args.query is None:
        parser.error("pass --mood <slug> or a query")
    if args.count < 1:
        print("Count must be at least 1.", file=sys.stderr)
        return 1

    pick = load_script("deck_pick", "pick.py")
    new_deck = load_script("deck_new", "new-deck.py")
    moods = pick.load_moods()

    if args.mood is not None:
        if args.mood not in moods:
            print(f"Unknown mood: {args.mood}", file=sys.stderr)
            print("Valid slugs:", file=sys.stderr)
            for slug in moods:
                print(slug, file=sys.stderr)
            return 1
        first = args.mood
        query = None
    else:
        first = pick.match_query(args.query)
        query = args.query

    slugs = choose_slugs(first, args.count, list(moods.keys()))
    if slugs is None or any(slug not in moods for slug in slugs):
        print(f"Cannot choose {args.count} distinct moods.", file=sys.stderr)
        return 1

    starter_html = new_deck.STARTER.read_text(encoding="utf-8")
    prepared = []
    for slug in slugs:
        values = root_values(moods[slug], query)
        html = None if values is None else apply_root(starter_html, values)
        if html is None:
            print(f"Could not set CSS variables for {slug}.", file=sys.stderr)
            return 1
        prepared.append((slug, html))

    out_dir = pathlib.Path(args.output_dir)
    if out_dir.exists() and not out_dir.is_dir():
        print(f"Output path is not a directory: {out_dir}", file=sys.stderr)
        return 1

    targets = [out_dir / f"deck-{index}.html" for index in range(1, args.count + 1)]
    if not args.force:
        existing = [path for path in targets if path.exists()]
        if existing:
            for path in existing:
                print(f"File exists: {path}", file=sys.stderr)
            print("Pass --force to overwrite.", file=sys.stderr)
            return 1

    for (slug, html), dest in zip(prepared, targets):
        copied, err = new_deck.copy_starter(dest, args.force)
        if err:
            print(err, file=sys.stderr)
            return 1
        copied.write_text(html, encoding="utf-8")
        print(f"mood: {slug} path: {copied}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
