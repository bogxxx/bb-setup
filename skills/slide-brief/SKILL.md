---
name: slide-brief
description: Plan a talk or slide deck as a written slide-by-slide brief (audience, narrative arc, on-slide copy, speaker notes, and visual suggestions) in chat or Markdown; do not use for .pptx/.potx file work, HTML charts, animation scenes, or BB Docs.
---

# Slide brief

Produce a written presentation brief: name the audience, lay out the narrative arc, and give one slide per beat. Answer in chat. Write a Markdown file only when the user asks for one.

## Scope and routing

Use this for planning talks, presentations, or slide decks as written outlines. Do not create, read, edit, unpack, validate, or render `.pptx` or `.potx` files. If the user asks to create or edit one, state that the Office-file skill owns that work and stop. Do not use this skill for interactive HTML charts or diagrams (inline-vis), step-based motion explainers (animation), or BB Docs vault authoring (docs).

## Workflow and output

Establish the audience, the core takeaway, and the time or slide budget. When those are missing, ask briefly or state explicit assumptions. Define a narrative arc: an opening hook, the beat progression, and a closing takeaway or call to action. Draft one slide per beat. Each beat carries a slide number and title, concise on-slide words, speaker notes, and a plain-text visual suggestion. Deliver that draft in chat unless the user requests a Markdown file.

## Rules and completion

Keep on-slide copy short and distinct from speaker notes. Hold to one idea per slide. Never generate Office XML, PptxGenJS code, LibreOffice commands, schemas, or rendered thumbnails. Finish when the audience, the narrative arc, and every slide beat (all four fields) are delivered in the requested medium, or when an out-of-scope `.pptx` or `.potx` request is declined with a pointer to the Office-file skill.
