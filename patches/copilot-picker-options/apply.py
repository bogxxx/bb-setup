#!/usr/bin/env python3
"""Patch a built bb app version so Copilot's Agent and Allow All options stay out of BB.

Usage: apply.py <app-versions/NAME directory>

Changes, all inside node_modules/bb-app of that directory:
- provider-acp host.js and server.js: isUserSelectableSessionOption also rejects the
  `_agent` and `permissions` categories and the `allow_all` id. That function decides
  both the model-list options shown in the picker and the saved selections sent to the
  provider, so the rows disappear and saved values are never sent.
- provider-acp host.meta.json: artifactDigest becomes the sha256 of the new host.js.
  The server refuses provider-acp when the digest does not match.
- ModelReasoningMenu chunk: on mobile (max-width 767px) the model list gets a min-h-32
  floor. Desktop keeps the classes it had.
- Cache bust: every *-pickerfix1.js chunk is copied to *-pickerfix2.js, the references
  in the copies and index.html are renamed, and package.json gets the pickerfix2 version.
  The pickerfix1 files stay in place for tabs still open on the old build.

Every match count is checked before anything is written. A directory already at
pickerfix2 is verified against every condition above and left unchanged; any missing
condition is an error. Exit status 1 means a mismatch, and nothing was written.
"""

import glob
import hashlib
import os
import re
import shutil
import subprocess
import sys
import time

OLD_VERSION = "0.51.0+d410f427.pickerfix1"
NEW_VERSION = "0.51.0+d410f427.pickerfix2"
CHUNK_OLD = "-pickerfix1.js"
CHUNK_NEW = "-pickerfix2.js"
CHUNK_COUNT = 154

SET_OLD = 'new Set(["model","thought_level"])'
SET_NEW = 'new Set(["model","thought_level","_agent","permissions"])'
GUARD = '&&e.id!=="allow_all"'
# Captures the return expression of isUserSelectableSessionOption up to its closing brace.
SELECTABLE_RE = re.compile(
    r'(function (\w+)\(e\)\{return [^}]*?)\}(s\(\2,"isUserSelectableSessionOption"\))'
)

MENU_BASE_OLD = "`min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 pb-1 pt-0`"
MENU_BASE_NEW = "`flex-1 overflow-y-auto overscroll-contain px-1 pb-1 pt-0`"
MENU_HEIGHT_OLD = "ce=!K&&`max-h-64`"
MENU_HEIGHT_NEW = "ce=K?`min-h-32`:`min-h-0 max-h-64`"


def die(message):
    print(f"apply.py: {message}", file=sys.stderr)
    sys.exit(1)


def read(path):
    # newline="" keeps the bytes exactly as they are on disk.
    with open(path, encoding="utf-8", newline="") as handle:
        return handle.read()


def write(path, text):
    with open(path, "w", encoding="utf-8", newline="") as handle:
        handle.write(text)


def sha256_text(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def meta_digest(meta_path):
    match = re.search(r'"artifactDigest": "([0-9a-f]{64})"', read(meta_path))
    if match is None:
        die(f"{meta_path}: no artifactDigest")
    return match.group(1)


def pickerfix2_path(path):
    """Map <name>-pickerfix1.js to <name>-pickerfix2.js. Only the file name changes."""
    directory, name = os.path.split(path)
    if not name.endswith(CHUNK_OLD):
        die(f"{name}: expected a {CHUNK_OLD} name")
    return os.path.join(directory, name[: -len(CHUNK_OLD)] + CHUNK_NEW)


def patch_provider_js(text, label):
    """Return the patched text, or None when the file already carries the patch."""
    if SET_NEW in text and GUARD in text:
        return None
    if text.count(SET_OLD) != 1:
        die(f"{label}: expected 1 match for the category set, found {text.count(SET_OLD)}")
    matches = list(SELECTABLE_RE.finditer(text))
    if len(matches) != 1:
        die(f"{label}: expected 1 isUserSelectableSessionOption function, found {len(matches)}")
    if GUARD in matches[0].group(1):
        die(f"{label}: allow_all guard present while the category set is unpatched")
    patched = text.replace(SET_OLD, SET_NEW, 1)
    return SELECTABLE_RE.sub(
        lambda m: f"{m.group(1)}{GUARD}}}{m.group(3)}", patched, count=1
    )


def patch_menu(text, label):
    """Return the patched ModelReasoningMenu chunk text."""
    for old, what in ((MENU_BASE_OLD, "list base classes"), (MENU_HEIGHT_OLD, "list height class")):
        if text.count(old) != 1:
            die(f"{label}: expected 1 match for {what}, found {text.count(old)}")
    return text.replace(MENU_BASE_OLD, MENU_BASE_NEW, 1).replace(MENU_HEIGHT_OLD, MENU_HEIGHT_NEW, 1)


def patched_problems(paths, chunks, menu_path):
    """Return every condition a pickerfix2 directory fails. An empty list means fully patched."""
    problems = []
    if NEW_VERSION not in read(paths["package"]):
        problems.append(f"package.json is not {NEW_VERSION}")
    host_text = read(paths["host"])
    if SET_NEW not in host_text or GUARD not in host_text:
        problems.append("host.js is not patched")
    server_text = read(paths["server"])
    if SET_NEW not in server_text or GUARD not in server_text:
        problems.append("server.js is not patched")
    if meta_digest(paths["host_meta"]) != sha256_text(host_text):
        problems.append("host.meta.json artifactDigest does not match host.js")
    index_text = read(paths["index"])
    if "pickerfix1" in index_text or CHUNK_NEW not in index_text:
        problems.append("index.html does not reference pickerfix2 only")
    menu_copy = pickerfix2_path(menu_path)
    if not os.path.isfile(menu_copy):
        problems.append(f"{os.path.basename(menu_copy)} is missing")
    else:
        menu_text = read(menu_copy)
        if MENU_HEIGHT_NEW not in menu_text or MENU_BASE_NEW not in menu_text or MENU_BASE_OLD in menu_text:
            problems.append("ModelReasoningMenu pickerfix2 copy is not patched")
    missing = [os.path.basename(pickerfix2_path(c)) for c in chunks if not os.path.isfile(pickerfix2_path(c))]
    if missing:
        problems.append(f"{len(missing)} pickerfix2 chunks missing, first {missing[0]}")
    stale = [os.path.basename(pickerfix2_path(c)) for c in chunks
             if os.path.isfile(pickerfix2_path(c)) and "pickerfix1" in read(pickerfix2_path(c))]
    if stale:
        problems.append(f"{len(stale)} pickerfix2 chunks still reference pickerfix1, first {stale[0]}")
    return problems


def main():
    if len(sys.argv) != 2:
        die("usage: apply.py <app-versions/NAME directory>")
    version_dir = os.path.abspath(sys.argv[1])
    pkg_dir = os.path.join(version_dir, "node_modules", "bb-app")
    provider_dir = os.path.join(pkg_dir, "server", "dist", "builtin-plugins", "provider-acp", "dist")
    assets_dir = os.path.join(pkg_dir, "app", "dist", "assets")
    paths = {
        "host": os.path.join(provider_dir, "host.js"),
        "server": os.path.join(provider_dir, "server.js"),
        "host_meta": os.path.join(provider_dir, "host.meta.json"),
        "index": os.path.join(pkg_dir, "app", "dist", "index.html"),
        "package": os.path.join(pkg_dir, "package.json"),
    }
    for label, path in paths.items():
        if not os.path.isfile(path):
            die(f"missing {label}: {path}")
    menu_files = glob.glob(os.path.join(assets_dir, f"ModelReasoningMenu-*{CHUNK_OLD}"))
    if len(menu_files) != 1:
        die(f"expected 1 ModelReasoningMenu-*{CHUNK_OLD}, found {len(menu_files)}")
    menu_path = menu_files[0]
    chunks = sorted(glob.glob(os.path.join(assets_dir, f"*{CHUNK_OLD}")))
    if len(chunks) != CHUNK_COUNT:
        die(f"expected {CHUNK_COUNT} *{CHUNK_OLD} chunks, found {len(chunks)}")

    package_text = read(paths["package"])

    # Already at pickerfix2: every condition must hold, or the directory is partly patched.
    if NEW_VERSION in package_text:
        problems = patched_problems(paths, chunks, menu_path)
        if problems:
            die(f"{version_dir} is partly patched, restore it from pickerfix1 and rerun: " + "; ".join(problems))
        print(f"already applied: {version_dir} ({NEW_VERSION}), all conditions hold")
        return

    if package_text.count(OLD_VERSION) != 1:
        die(f"package.json: expected exactly one {OLD_VERSION}")

    # Compute every new file in memory first.
    writes = {}
    new_host = patch_provider_js(read(paths["host"]), "host.js")
    new_server = patch_provider_js(read(paths["server"]), "server.js")
    if new_host is None or new_server is None:
        die("provider-acp is partly patched; restore the pickerfix1 copy and run again")
    writes[paths["host"]] = new_host
    writes[paths["server"]] = new_server

    old_digest = meta_digest(paths["host_meta"])
    new_digest = sha256_text(new_host)
    writes[paths["host_meta"]] = read(paths["host_meta"]).replace(
        f'"artifactDigest": "{old_digest}"', f'"artifactDigest": "{new_digest}"', 1
    )

    index_text = read(paths["index"])
    if index_text.count(CHUNK_OLD) == 0:
        die(f"index.html: no {CHUNK_OLD} references")
    index_new = index_text.replace(CHUNK_OLD, CHUNK_NEW)
    if "pickerfix1" in index_new:
        die("index.html: pickerfix1 remains after the rename")
    writes[paths["index"]] = index_new

    cache_copies = {}
    for chunk in chunks:
        text = patch_menu(read(chunk), os.path.basename(chunk)) if chunk == menu_path else read(chunk)
        text = text.replace(CHUNK_OLD, CHUNK_NEW)
        if "pickerfix1" in text:
            die(f"{os.path.basename(chunk)}: a pickerfix1 reference is not a {CHUNK_OLD} import")
        cache_copies[pickerfix2_path(chunk)] = text

    # package.json goes last: it is the version marker that a re-run checks first.
    writes[paths["package"]] = package_text.replace(OLD_VERSION, NEW_VERSION, 1)

    # Everything checked. Back up the meta file, then write.
    stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
    shutil.copy2(paths["host_meta"], f"{paths['host_meta']}.bak-{stamp}")
    for path, text in writes.items():
        if path != paths["package"]:
            write(path, text)
    for path, text in cache_copies.items():
        write(path, text)
    write(paths["package"], writes[paths["package"]])

    # Post-checks.
    if meta_digest(paths["host_meta"]) != sha256_text(read(paths["host"])):
        die("post-check: artifactDigest does not match host.js")
    node = shutil.which("node")
    if node:
        for path in (paths["host"], paths["server"], pickerfix2_path(menu_path)):
            done = subprocess.run([node, "--check", path], capture_output=True, text=True)
            if done.returncode != 0:
                die(f"node --check failed for {path}: {done.stderr.strip()}")

    print(f"patched {version_dir}")
    print(f"  host.js sha256 {new_digest}")
    print(f"  pickerfix2 chunks written: {len(cache_copies)}")


if __name__ == "__main__":
    main()
