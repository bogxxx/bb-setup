# CLI and outputs (notebooklm-py 0.8.7)

Prefer `--json`. Always pass `-n <id>` on notebook-scoped commands. Do not rely on `notebooklm use` as the only selector. Generate Studio output only after the user confirms that output.

`notebooklm generate` defaults to `--no-wait`. Download only after the matching wait succeeds, with `-a <task_id>`, `-n <id>`, and an explicit output path. Do not use the cwd filename default. Do not use `--all`, which writes into `./audio`, `./video`, `./slide-decks`, `./infographic`, `./reports`, `./mind-maps`, `./data-tables`, `./quizzes`, or `./flashcards`.

`notebooklm artifact wait` defaults to 300 seconds (`src/notebooklm/cli/artifact_cmd.py`). Pass `--timeout` when the budget below is longer.

## Notebooks

```bash
notebooklm list --json
notebooklm create "Title" --json
notebooklm use <id> --json
```

`create --json` reads `.notebook.id`. It does not select the new notebook unless `--use`.

## Sources

URL or YouTube (YouTube is autodetected):

```bash
notebooklm source add "<url>" -n <id> --json
```

`--type` is `url`, `youtube`, `text`, or `file`.

File:

```bash
notebooklm source add ./file.pdf -n <id> --json
```

HTML is rejected. Symlinks are rejected unless `--follow-symlinks`. `--timeout` / `--request-timeout` is the HTTP timeout (default 30s), not readiness.

Text is stdin `-` with `--type text --title`, or a non-path string.

Drive:

```bash
notebooklm source add-drive <file-id> "<title>" --mime-type google-doc|google-slides|google-sheets|pdf -n <id> --json
```

Wait:

```bash
notebooklm source wait <source-id> -n <id> --json
```

Proceed only on exit 0 and status `ready`. Default timeout is 120s and the interval is 1s. Timeout exits 2. Exit 1 is missing or processing failed. A failed add can stay `preparing` and still count toward the source cap.

Web research is `notebooklm source add-research`. `--mode` is `fast` (default) or `deep`. Warn before `--mode deep`: it is web-only and often takes 15–30+ minutes. Do not start it without that warning and a confirmation.

## Ask

```bash
notebooklm ask "question" -n <id> --json
```

The JSON has `answer`, `conversation_id`, and `references[].source_id`. Map citations from `source_id`. `-s` repeats source ids. `-c` continues a conversation. A follow-up can return empty `references` and raw `[cite: N]`; say so when that happens.

Analytics has no Studio generator. Answer it with `notebooklm ask`. `notebooklm usage --json` is the account compute meter, not the writeup.

## Audio

```bash
notebooklm generate audio ["instructions"] -n <id> --json
notebooklm artifact wait <task_id> -n <id> --timeout 1200
notebooklm download audio -a <task_id> -n <id> <path>.m4a
```

`--format` is `deep-dive` (default), `brief`, `critique`, or `debate`. `--length` is `short`, `default`, or `long`. Wait budget is 1200s. The file is AAC in an MP4 container (`.m4a`), not MP3.

## Video

```bash
notebooklm generate video ["instructions"] -n <id> --json
notebooklm artifact wait <task_id> -n <id> --timeout 1800
notebooklm download video -a <task_id> -n <id> <path>.mp4
```

`--format` is `explainer`, `brief`, `cinematic`, or `short`. Wait budget is 1800s. Cinematic uses `--timeout 3600` and needs AI Ultra.

## Infographic

```bash
notebooklm generate infographic ["instructions"] -n <id> --json
notebooklm artifact wait <task_id> -n <id> --timeout 300
notebooklm download infographic -a <task_id> -n <id> <path>.png
```

`--orientation` is `landscape`, `portrait`, or `square`. `--detail` is `concise`, `standard`, or `detailed`.

## Slide deck

```bash
notebooklm generate slide-deck ["instructions"] -n <id> --json
notebooklm artifact wait <task_id> -n <id> --timeout 300
notebooklm download slide-deck -a <task_id> -n <id> --format pdf <path>.pdf
```

`--format` on generate is `detailed` (default) or `presenter`. `--length` is `default` or `short`. Download `--format` is `pdf` (default) or `pptx`.

Wait budget is 300 seconds. notebooklm-py 0.8.7 `src/notebooklm/cli/generate_cmd.py` sets `@wait_polling_options(default_timeout=300, default_interval=2)` on `generate slide-deck`.

## Report

```bash
notebooklm generate report ["instructions"] -n <id> --json
notebooklm artifact wait <task_id> -n <id> --timeout 300
notebooklm download report -a <task_id> -n <id> <path>.md
```

`--format` is `briefing-doc` (default), `study-guide`, `blog-post`, or `custom`. There is no FAQ generator. A custom report or `notebooklm ask` covers that. The same file sets `default_timeout=300` on `generate report`.

## Quiz and flashcards

Click options in notebooklm-py 0.8.7 `src/notebooklm/cli/generate_cmd.py` (`_QUIZ_QUANTITY_MAP`, `_QUIZ_DIFFICULTY_MAP`):

- `--quantity` is `fewer`, `standard` (default), or `more`
- `--difficulty` is `easy`, `medium` (default), or `hard`

```bash
notebooklm generate quiz ["instructions"] -n <id> --quantity standard --difficulty medium --json
notebooklm generate flashcards ["instructions"] -n <id> --quantity standard --difficulty medium --json
notebooklm artifact wait <task_id> -n <id> --timeout 300
notebooklm download quiz -a <task_id> -n <id> --format json <path>.json
notebooklm download flashcards -a <task_id> -n <id> --format json <path>.json
```

Download `--format` is `json` (default), `markdown`, or `html`. The same file sets `default_timeout=300` on both generate commands.

## Mind map

```bash
notebooklm generate mind-map -n <id> --kind interactive --json
notebooklm download mind-map -a <note_id> -n <id> <path>.json
```

`--kind` is `interactive` or `note-backed`. The command blocks and returns JSON. Do not run `artifact wait`. `--json` is `mind_map`, `note_id`, and `kind` (`_output_mind_map_result` in `src/notebooklm/cli/generate_cmd.py`). There is no `task_id`. Read `note_id` and pass it to `-a`. For `--kind interactive` that value is the studio artifact id; for `--kind note-backed` it is the note id. `download_mind_map` matches `-a` against either (`src/notebooklm/_web/artifact/downloads.py`).

## Data table

`notebooklm generate data-table` exists, but Studio no longer supports creating new tables. Use `notebooklm ask` and take CSV text from the answer. `notebooklm download data-table -a <task_id> -n <id> <path>.csv` only exports a table that already exists.

## Fantasy map

Fantasy maps are listable (`notebooklm artifact list --type fantasy-map`). There is no `generate fantasy-map` command.

## Limits

The README states no numeric RPM. The client retries HTTP 429 (`rate_limit_max_retries` default 3 in `src/notebooklm/client.py`). That is separate from the CLI `--retry` flag, which defaults to 0. Studio refusals use `USER_DISPLAYABLE_ERROR`. Do not quote the 2026-07-09 quota snapshot as current.
