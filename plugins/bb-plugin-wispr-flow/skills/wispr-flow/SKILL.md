---
name: wispr-flow
description: Use Wispr Flow (meetings, transcripts, notes, folders) from any bb thread through the wispr_* bb-bridge tools or `bb wispr`, and sign the bb server in to Wispr. Use when a task needs Wispr meetings or a Wispr tool says it is not signed in.
---

# Wispr Flow in bb

The Wispr Flow plugin holds one Wispr MCP sign-in on the bb server and offers every Wispr tool to every thread as a bb-bridge tool named `wispr_<tool>` (for example `wispr_search_meetings`, `wispr_get_meeting_transcript`). Any provider and machine gets the same tools, so do not add a separate `wispr-flow` MCP server to Claude Code, Grok, Cursor or Copilot.

- Where bb-bridge tools are missing (GitHub Copilot), use the CLI: `bb wispr call <tool> --args '<json object>'`. `bb wispr tools` lists the tools and their arguments.
- `bb wispr status` shows whether the server is signed in and how many tools threads get.
- Not signed in, or a call says so: run `bb wispr login`, give the user the link, and wait. The browser returns to the bb server's callback and the sign-in finishes there. If that page does not load, the user copies its URL and you run `bb wispr finish '<url>'`. Do not paste codes into any other place.
- After the first sign-in, or when Wispr adds or changes tools, run `bb plugin reload wispr-flow`; tool lists apply to threads started after that.
- One tool result is capped at 200,000 characters; request smaller pages or transcript chunks when it says truncated.
