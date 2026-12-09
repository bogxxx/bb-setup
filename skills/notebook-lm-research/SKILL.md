---
name: notebook-lm-research
description: Run source-grounded research in Google NotebookLM (Gemini Notebook) via the notebooklm-py CLI—managing notebooks and sources, returning grounded Gemini answers with citations, and generating confirmed Studio outputs (audio/podcasts, infographics, slides, reports, quizzes, flashcards, mind maps, video)—rather than generic Gemini chat, local HTML slide decks, BB Docs vaults, or animation scenes.
---

# NotebookLM research

Run source-grounded research in NotebookLM (Gemini Notebook) with the notebooklm-py 0.8.7 CLI. Put the grounded answer in the thread. Generate Studio files only after the user confirms each output.

## Scope

NotebookLM / Gemini Notebook via notebooklm-py 0.8.7. This is not generic Gemini chat, not a local HTML deck (html-presentation or slide-brief), not a BB Docs vault, and not an animation scene. Do not vendor the package's Claude skill named notebooklm.

## Preflight

Before any notebook operation, `notebooklm` must be on PATH and `notebooklm auth check --test --json` must show `checks.token_fetch` true. If the binary is missing, or the check is `AUTH_REQUIRED` or exits 1, stop and follow `references/setup-and-auth.md`. Never automate login or print auth files.

## Intake

Before any Studio generate, and before creating a notebook the user did not specify, ask only for what is missing:

- research question
- reuse a notebook id or create one
- sources (URLs, YouTube, local files except HTML, pasted text, Drive file ids)
- which outputs they explicitly want
- output directory

The default grounded answer is in-thread. Outputs to offer:

- grounded answer with citations
- analytics writeup (ask synthesis, not a Studio generator)
- audio/podcast .m4a (format and length)
- infographic .png (orientation and detail)
- slide deck pdf or pptx
- report md (briefing-doc, study-guide, blog-post, custom)
- quiz or flashcards
- mind map json
- video mp4

If they ask: new Data Tables are unsupported (offer ask-generated CSV); there is no FAQ generator.

## Output directory

Deliverables go in `<workspace>/notebooklm-outputs/<notebook-slug-or-id>/`. Scratch goes in `$BB_THREAD_STORAGE/notebooklm/<notebook-slug-or-id>/`. Never write inside `/home/opc/src/bb-setup`.

## References

Read a reference only when that step needs it.

- Install and auth: `references/setup-and-auth.md`
- Commands, flags, waits, and quirks: `references/cli-and-outputs.md`

## Done

The grounded answer is in the thread, with citations mapped from `references[].source_id`. If a follow-up returned empty references or raw `[cite: N]`, say so. Every requested file is in the explicit directory and linked. Source waits exited 0 with status ready. Artifact waits completed before download.

## Constraints

Do not generate Studio output without confirmation. Do not automate login or read, log, or commit `storage_state.json`, `master_token.json`, or `NOTEBOOKLM_AUTH_JSON`. Do not install with `/usr/bin/python3` (3.9.25). Do not use download cwd defaults or `--all` implicit folders. Always pass `-n <id>` and an explicit output path. Do not quote the 2026-07-09 quota snapshot as current. Warn before `--mode deep` (web-only, often 15–30+ minutes).
