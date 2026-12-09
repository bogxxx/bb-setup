#!/usr/bin/env python3
"""Label every reported Grok Build context window in the bb model picker.

Grok Build (bb provider acp-grok, Cursor's unified build) reports each model's context
windows in its ACP catalog (_meta.contextWindows, or totalContextTokens when that list
is empty). bb shows the standard window with no size. Grok Build accepts a window in
the model id as <model>[context=<size>] and confirms it with context_window_selection.
This script asks the local `grok agent stdio` for its catalog (no prompt, nothing billed)
and writes one bb customModels entry per reported window. The bare model id is the
standard window, for example "Grok 4.7 (256K)" -> grok-4.7 and "Claude Opus 5.5 (300K)"
-> claude-opus-5-5. Each other window is its own id, for example
grok-4.7[context=500k] -> "Grok 4.7 (500K)" and claude-opus-5-5[context=1m] ->
"Claude Opus 5.5 (1M)". A model with only totalContextTokens gets the one bare row.
On write, earlier acp-grok entries whose model contains [context= are replaced, and so
are earlier acp-grok entries for the ids this run writes. Every other customModels
entry is kept. A timestamped backup is written, and `bb-app config refresh` reloads
the config without a restart.

Run it on the machine that runs the bb server, after Grok Build is signed in, and again
when Cursor adds models:
    python3 -I scripts/grok-context-models.py            # write and refresh
    python3 -I scripts/grok-context-models.py --dry-run  # print the entries only
"""
from __future__ import annotations
import argparse
import glob
import json
import os
import select
import shutil
import subprocess
import sys
import tempfile
import time

PROVIDER = "acp-grok"


def probe_catalog(grok: str, timeout: float = 90) -> list:
    workdir = tempfile.mkdtemp(prefix="grok-ctx-")
    proc = subprocess.Popen(
        [grok, "agent", "stdio"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL, text=True, bufsize=1, cwd=workdir,
    )
    try:
        def call(req_id, method, params):
            proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": req_id, "method": method, "params": params}) + "\n")
            proc.stdin.flush()
            end = time.time() + timeout
            while time.time() < end:
                ready, _, _ = select.select([proc.stdout], [], [], 1)
                if not ready:
                    continue
                line = proc.stdout.readline()
                if not line:
                    break
                try:
                    msg = json.loads(line)
                except ValueError:
                    continue
                if msg.get("id") == req_id:
                    if "error" in msg:
                        raise RuntimeError(f"{method}: {msg['error']}")
                    return msg["result"]
            raise RuntimeError(f"{method}: no answer from grok within {timeout:.0f}s")

        call(1, "initialize", {"protocolVersion": 1, "clientCapabilities": {}})
        result = call(2, "session/new", {"cwd": workdir, "mcpServers": []})
        return (result.get("models") or {}).get("availableModels") or []
    finally:
        proc.kill()
        shutil.rmtree(workdir, ignore_errors=True)


def size_label(tokens: int) -> str:
    if tokens % 1_000_000 == 0:
        return f"{tokens // 1_000_000}m"
    return f"{round(tokens / 1000)}k"


def positive_int(value) -> int | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if isinstance(value, float) and not value.is_integer():
        return None
    number = int(value)
    return number if number > 0 else None


def reported_windows(meta: dict) -> list[int]:
    raw = meta.get("contextWindows")
    if not isinstance(raw, (list, tuple)) or len(raw) == 0:
        return []
    return sorted({number for number in (positive_int(window) for window in raw) if number is not None})


def long_context_entries(models: list) -> list:
    entries = []
    for model in models:
        if not isinstance(model, dict):
            continue
        model_id = model.get("modelId")
        if not isinstance(model_id, str) or not model_id:
            continue
        meta = model.get("_meta") or {}
        if not isinstance(meta, dict):
            meta = {}
        windows = reported_windows(meta)
        total = positive_int(meta.get("totalContextTokens"))
        if windows:
            standard = total if total is not None else windows[0]
        elif total is not None:
            standard = total
        else:
            continue
        name = model.get("name") if isinstance(model.get("name"), str) and model.get("name") else model_id
        entries.append(_entry(model_id, name, standard))
        for size in windows:
            if size == standard:
                continue
            label = size_label(size)
            entries.append({
                "providerId": PROVIDER,
                "model": f"{model_id}[context={label}]",
                "displayName": f"{name} ({label.upper()})",
            })
    return entries


def _entry(model_id: str, name: str, tokens: int) -> dict:
    label = size_label(tokens)
    return {
        "providerId": PROVIDER,
        "model": model_id,
        "displayName": f"{name} ({label.upper()})",
    }


def merge_custom_models(existing: list, entries: list) -> list:
    """Drop acp-grok rows this run replaces. Keep every other customModels entry."""
    new_ids = {entry.get("model") for entry in entries}
    kept = []
    for item in existing or []:
        if isinstance(item, dict) and item.get("providerId") == PROVIDER and (
            "[context=" in str(item.get("model", "")) or item.get("model") in new_ids
        ):
            continue
        kept.append(item)
    return kept + list(entries)


def find_bb_app(data_dir: str) -> str | None:
    # The running server's own package first (Linux), then the newest installed version.
    for pid in os.listdir("/proc") if os.path.isdir("/proc") else []:
        if not pid.isdigit():
            continue
        try:
            with open(f"/proc/{pid}/cmdline", "rb") as fh:
                args = fh.read().split(b"\0")
        except OSError:
            continue
        for arg in args:
            text = arg.decode(errors="ignore")
            if text.startswith(data_dir) and text.endswith("bb-app/server/dist/index.js"):
                candidate = os.path.join(text.split("/node_modules/bb-app/")[0], "node_modules", ".bin", "bb-app")
                if os.path.exists(candidate):
                    return candidate
    found = sorted(glob.glob(os.path.join(data_dir, "app-versions", "*", "node_modules", ".bin", "bb-app")), key=os.path.getmtime)
    return found[-1] if found else shutil.which("bb-app")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--data-dir", default=os.environ.get("BB_DATA_DIR") or os.path.expanduser("~/.bb-machines/bogxxx.getbb.app"),
                        help="bb server data dir that holds config.json")
    parser.add_argument("--grok", default=shutil.which("grok") or os.path.expanduser("~/.local/bin/grok"))
    parser.add_argument("--bb-app", help="bb-app executable used for `config refresh`")
    parser.add_argument("--dry-run", action="store_true", help="print the entries, change nothing")
    parser.add_argument("--no-refresh", action="store_true", help="write config.json but do not run bb-app config refresh")
    args = parser.parse_args()

    entries = long_context_entries(probe_catalog(args.grok))
    if not entries:
        print("Grok Build listed no model with a context size (is it signed in with cursor.com?). Nothing changed.", file=sys.stderr)
        return 1
    if args.dry_run:
        print(json.dumps(entries, indent=2))
        return 0

    path = os.path.join(args.data_dir, "config.json")
    config = {}
    if os.path.exists(path):
        with open(path) as fh:
            config = json.load(fh)
        backup = f"{path}.bak-grokctx-{time.strftime('%Y%m%d-%H%M%S')}"
        shutil.copy2(path, backup)
        os.chmod(backup, 0o600)
    existing = config.get("customModels") or []
    config["customModels"] = merge_custom_models(existing, entries)
    kept_count = len(config["customModels"]) - len(entries)
    fd, tmp = tempfile.mkstemp(dir=args.data_dir, prefix=".config.json.")
    with os.fdopen(fd, "w") as fh:
        json.dump(config, fh, indent=2)
        fh.write("\n")
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)
    print(f"Wrote {len(entries)} acp-grok context entries to {path} ({kept_count} other customModels kept).")

    if args.no_refresh:
        return 0
    bb_app = args.bb_app or find_bb_app(args.data_dir)
    if not bb_app:
        print("bb-app not found; run `bb-app config refresh` yourself.", file=sys.stderr)
        return 1
    env = dict(os.environ, BB_DATA_DIR=args.data_dir)
    done = subprocess.run([bb_app, "config", "refresh"], env=env)
    return done.returncode


if __name__ == "__main__":
    sys.exit(main())
