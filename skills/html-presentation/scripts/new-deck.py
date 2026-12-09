#!/usr/bin/env python3
"""Copy assets/deck-starter.html to an output path."""

import argparse
import pathlib
import shutil
import sys

STARTER = pathlib.Path(__file__).resolve().parent.parent / "assets" / "deck-starter.html"


def copy_starter(output_path, force=False):
    dest = pathlib.Path(output_path)
    if dest.exists() and dest.is_dir():
        return None, f"Output path is a directory: {dest}"
    if dest.exists() and not force:
        return None, f"File exists: {dest}\nPass --force to overwrite."
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(STARTER, dest)
    return dest.resolve(), None


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Copy the deck starter to an output path."
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Overwrite an existing file",
    )
    parser.add_argument("output_path", help="Destination file path")
    args = parser.parse_args(argv)

    copied, err = copy_starter(args.output_path, args.force)
    if err:
        print(err, file=sys.stderr)
        return 1
    print(copied)
    return 0


if __name__ == "__main__":
    sys.exit(main())
