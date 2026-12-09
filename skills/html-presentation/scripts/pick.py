#!/usr/bin/env python3
"""Pick or search html-presentation moods from assets/moods.json."""

import argparse
import json
import pathlib
import re
import sys

DATA = pathlib.Path(__file__).resolve().parent.parent / "assets" / "moods.json"

PRECEDENCE = (
    (
        "signal-console",
        ("metrics", "data", "ops", "telemetry", "compact", "console", "dashboard"),
    ),
    (
        "bold-poster",
        ("bright", "high-impact", "launch", "poster", "hero"),
    ),
    (
        "midnight-executive",
        ("executive", "boardroom", "investor", "finance", "leadership", "navy", "gold"),
    ),
    (
        "blueprint-tech",
        ("blueprint", "architecture", "infrastructure", "diagram", "cad", "topology"),
    ),
    (
        "terminal-mono",
        ("terminal", "cli", "devtools", "developer", "code", "linux", "hacker"),
    ),
    (
        "electric-demo",
        ("ai", "ml", "demo", "showcase", "startup", "violet"),
    ),
    (
        "botanical-calm",
        ("sustainability", "climate", "healthcare", "wellness", "nature", "esg", "botanical"),
    ),
    (
        "nordic-minimal",
        ("nordic", "scandinavian", "minimal", "research", "consulting", "academic"),
    ),
    (
        "studio-dark",
        ("dark", "keynote", "technical", "stage"),
    ),
    (
        "swiss-grid",
        ("product", "engineering", "saas", "grid", "structured"),
    ),
    (
        "editorial-paper",
        ("reading", "narrative", "editorial", "paper", "prose"),
    ),
    (
        "warm-craft",
        ("human", "pitch", "onboarding", "consumer", "warm", "craft"),
    ),
)

SECTIONS = ("type", "color", "spacing", "motion")
WORD_RE = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)?")


def load_moods_list():
    with DATA.open(encoding="utf-8") as handle:
        return json.load(handle)


def load_moods():
    return {mood["slug"]: mood for mood in load_moods_list()}


def term_in(text, term):
    return re.search(r"\b" + re.escape(term) + r"\b", text) is not None


def score_moods(query, moods_list):
    text = query.casefold()
    tokens = set(WORD_RE.findall(text))
    prec_map = {slug: (len(PRECEDENCE) - i, terms) for i, (slug, terms) in enumerate(PRECEDENCE)}
    scored = []
    for index, mood in enumerate(moods_list):
        slug = mood["slug"]
        score = 0
        if slug in text:
            score += 100
        _, prec_terms = prec_map.get(slug, (0, ()))
        for term in prec_terms:
            if term_in(text, term):
                score += 10
        for kw in mood.get("keywords", []):
            kw_low = kw.casefold()
            if term_in(text, kw_low):
                score += 6
            elif kw_low in tokens:
                score += 4
        if re.search(r"\breading\s+deck\b", text) and slug == "editorial-paper":
            score += 8
        if re.search(r"\bspeaking\s+deck\b", text) and slug == "studio-dark":
            score += 8
        if (term_in(text, "interface") or term_in(text, "screen")) and slug == "swiss-grid":
            score += 2
        prec_rank = prec_map.get(slug, (0, ()))[0]
        scored.append((score, prec_rank, -index, slug))
    scored.sort(reverse=True)
    return scored


def rank_query(query, count=3):
    moods_list = load_moods_list()
    scored = score_moods(query, moods_list)
    if scored and scored[0][0] > 0:
        return [slug for _, _, _, slug in scored[:count]]
    fallback = ["swiss-grid", "editorial-paper", "studio-dark"]
    for mood in moods_list:
        if mood["slug"] not in fallback:
            fallback.append(mood["slug"])
    return fallback[:count]


def match_query(query):
    text = query.casefold()
    for slug, terms in PRECEDENCE:
        if any(term_in(text, term) for term in terms):
            return slug
    if term_in(text, "interface") or term_in(text, "screen"):
        return "swiss-grid"
    if re.search(r"\breading\s+deck\b", text):
        return "editorial-paper"
    if re.search(r"\bspeaking\s+deck\b", text):
        return "studio-dark"
    return "swiss-grid"


def emit_value(value, indent):
    pad = " " * indent
    if isinstance(value, dict):
        for key, item in value.items():
            if isinstance(item, (dict, list)):
                print(f"{pad}{key}:")
                emit_value(item, indent + 2)
            elif item is None:
                print(f"{pad}{key}: null")
            else:
                print(f"{pad}{key}: {item}")
    elif isinstance(value, list):
        for item in value:
            if isinstance(item, (dict, list)):
                print(f"{pad}-")
                emit_value(item, indent + 2)
            else:
                print(f"{pad}- {item}")
    else:
        print(f"{pad}{value}")


def emit(mood):
    print(f"mood: {mood['slug']}")
    for name in SECTIONS:
        print(f"{name}:")
        emit_value(mood[name], 2)
    print(f"avoid_when: {mood['avoid_when']}")


def emit_list(moods_list):
    for mood in moods_list:
        color = mood["color"]
        if isinstance(color.get("light"), dict):
            scheme = f"light {color['light']['ground']} / dark {color['dark']['ground']}"
        else:
            scheme = f"{color['ground']} accent {color.get('accent', 'none')}"
        kws = ", ".join(mood.get("keywords", [])[:5])
        print(f"{mood['slug']:20s} | {scheme:32s} | {kws}")


def main(argv=None):
    parser = argparse.ArgumentParser(description="Pick or list html-presentation moods.")
    parser.add_argument("--mood", help="Mood slug")
    parser.add_argument("--list", action="store_true", help="List all moods in a compact index")
    parser.add_argument("--top", type=int, default=1, help="Number of top matching moods to print")
    parser.add_argument("query", nargs="?", help="Words that select one or more moods")
    args = parser.parse_args(argv)

    moods_list = load_moods_list()
    moods = {m["slug"]: m for m in moods_list}

    if args.list:
        emit_list(moods_list)
        return 0

    if args.mood is not None and args.query is not None:
        parser.error("pass either --mood or a query, not both")
    if args.mood is None and args.query is None:
        parser.error("pass --list, --mood <slug>, or a query")

    if args.mood is not None:
        mood = moods.get(args.mood)
        if mood is None:
            print(f"Unknown mood: {args.mood}", file=sys.stderr)
            print("Valid slugs:", file=sys.stderr)
            for slug in moods:
                print(slug, file=sys.stderr)
            return 1
        emit(mood)
        return 0

    top = max(1, min(args.top, len(moods_list)))
    if top == 1:
        emit(moods[match_query(args.query)])
        return 0

    for i, slug in enumerate(rank_query(args.query, top)):
        if i > 0:
            print("---")
        emit(moods[slug])
    return 0


if __name__ == "__main__":
    sys.exit(main())
