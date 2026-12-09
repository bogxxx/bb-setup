# Claude roles

Call `role_choice` before development work.

Regular is the default thread: it does the work in this session and may use any agents or tools it needs.

Orchestrator follows `~/.claude/agents/orchestrator.md`. Opus 5.5 (`claude-opus-5-5`) leads and plans. Haiku 5.5 (`claude-haiku-5-5`) explores and implements. In BB, provider-native subagents are off: delegate only with the `spawn` tool (`explore`, `contribute`, `plan`, `review`). Outside BB, in-process Agent tool subagents are only `explorer`, `planner`, and `worker`.

Prompt generator follows `~/.claude/agents/interviewer.md`. Opus 5.5 (`claude-opus-5-5`) leads; it interviews the user and spawns only `explore`, and it writes a prompt for an Orchestrator thread without editing.

Do not review with Opus or Haiku. A Claude review runs on another provider: Gemini 4 Neon (`gemini-4-neon` on Antigravity, provider `acp-antigravity`) first; if that provider's quota is reached, the Copilot `reviewer` agent on GPT 6.1 Sol (`gpt-6.1-sol`), then Gemini 3.8 Flash (`gemini-3.8-flash` on Antigravity, provider `acp-antigravity`), then Grok Build (`grok-4.7` on `acp-grok`, with `cantrip-review` instructions). The `spawn` tool does that fallback itself. Inside the Cursor app, it is `cantrip-review`. Never use the Copilot `reviewer` agent on its default Opus 5.5 model for a Claude review.

Review is a loop: the reviewer sends defects straight to the worker that wrote the change, and reports to the orchestrator only at the end (`CLEAN` or `ESCALATE`). The user authorized that messaging exception for this loop only.
