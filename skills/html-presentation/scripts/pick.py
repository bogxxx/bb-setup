#!/usr/bin/env python3
"""Print one html-presentation mood from assets/moods.json."""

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


def load_moods():
    with DATA.open(encoding="utf-8") as handle:
        moods = json.load(handle)
    return {mood["slug"]: mood for mood in moods}


def term_in(text, term):
    return re.search(r"\b" + re.escape(term) + r"\b", text) is not None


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


def main(argv=None):
    parser = argparse.ArgumentParser(description="Print one html-presentation mood.")
    parser.add_argument("--mood", help="Mood slug")
    parser.add_argument("query", nargs="?", help="Words that select one mood")
    args = parser.parse_args(argv)

    if args.mood is not None and args.query is not None:
        parser.error("pass either --mood or a query, not both")
    if args.mood is None and args.query is None:
        parser.error("pass --mood <slug> or a query")

    moods = load_moods()
    if args.mood is not None:
        mood = moods.get(args.mood)
        if mood is None:
            print(f"Unknown mood: {args.mood}", file=sys.stderr)
            print("Valid slugs:", file=sys.stderr)
            for slug in moods:
                print(slug, file=sys.stderr)
            return 1
    else:
        mood = moods[match_query(args.query)]

    emit(mood)
    return 0


if __name__ == "__main__":
    sys.exit(main())
