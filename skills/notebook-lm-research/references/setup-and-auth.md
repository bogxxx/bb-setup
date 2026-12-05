# Setup and auth

NotebookLM research uses the notebooklm-py 0.8.7 CLI. Do not log in for the user, and do not print, copy, log, or commit credential files.

## Install

Python must be >= 3.10. Never use `/usr/bin/python3` when it is 3.9.25.

CLI with browser login support:

```bash
uv tool install "notebooklm-py[browser]"
```

or:

```bash
pipx install "notebooklm-py[browser]"
```

The first `notebooklm login` downloads Chromium. Library-only, with no CLI, is `pip install notebooklm-py` inside a venv whose Python is >= 3.10.

## Preflight

```bash
command -v notebooklm
notebooklm auth check --test --json
```

`checks.token_fetch` is the validity check. It must be true before any notebook operation. A notebook-count failure does not change the exit code.

## Not logged in

Exit code is 1. JSON is:

```json
{"error": true, "code": "AUTH_REQUIRED", "message": "Auth not found. Run 'notebooklm login' first."}
```

plus the paths that were checked. Plain text is `Not logged in.` plus the storage path, `NOTEBOOKLM_AUTH_JSON`, and three options: `notebooklm login`, set that env var, or pass `--storage`.

Stop and tell the user. Do not run login yourself.

## Human login only

- `notebooklm login` needs a display. If `DISPLAY` is unset, tell the user to run it in a desktop session.
- `notebooklm login --browser-cookies <browser>` imports cookies from an existing browser profile.
- `NOTEBOOKLM_AUTH_JSON` carries inline cookies (web-only). Do not read or echo the value.
- A master token is only if the user asks. Then say it is ToS-grey and a dedicated account is safer.
- `notebooklm auth refresh` only rotates an existing session. It does not create one.

## Secret paths

These are mode 0600. Never copy their contents into the thread, logs, commits, or the workspace:

- `~/.notebooklm/profiles/default/storage_state.json`
- `master_token.json` (same profile directory)
- `NOTEBOOKLM_HOME`
- `NOTEBOOKLM_PROFILE`
- `NOTEBOOKLM_AUTH_JSON`
- `NOTEBOOKLM_NOTEBOOK`
