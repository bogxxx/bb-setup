---
name: provider-orchestration
description: Route development work through the current provider's orchestrator, explorer, planner, and worker. Copilot reviews run on Opus 5.5. Claude reviews run on Gemini 4 Neon, Gemini 3.8 Flash, or Grok Build with the cantrip reviewer. Use for a task larger than a lookup or one-line edit, and when choosing models for Grok Build (formerly Cursor), Claude Code, or GitHub Copilot.
---

# Provider orchestration

The composer Role control chooses regular, orchestrator, or prompt generator. Call `role_choice` and follow it. Regular stays on this thread. Orchestrator follows the provider below. Prompt generator (`interviewer`) interviews the user, spawns only `explore`, and writes a prompt for an Orchestrator thread; its agent files are `interviewer` (Claude, Copilot) and `cantrip-interview` (Grok Build, formerly Cursor).

Detect the provider with `bb thread show $env:BB_THREAD_ID --json` and read `providerId`. The orchestrator file is the system prompt for that role. A lookup stays on the current thread.

## Planning default (every provider)

Planning is the default. Spawn the planner before any worker: the in-process `planner` agent, the `cantrip-plan` (Grok Build or the Cursor app), or the BB `spawn` name `plan`. Sequence for non-trivial work: explore (if needed), plan, contribute, review loop.

The planner designs; it does not diagnose. Finding a root cause, reading CI or job logs, reproducing a failure, and mapping unfamiliar code are exploration: spawn `explore` for them first, then give `plan` the findings (cause, evidence, paths) and ask only for the implementation plan. Never assign "find the root cause and plan the fix" to the planner. A bug with an unknown root cause is explore, then plan.

Skip the planner only when ALL of these hold: the change is small (about one file or a few lines); the request is unambiguous; the approach is obvious with no design choices; and no exploration is needed to know where or what to edit. State the skip in one line with the reason. When in doubt, plan. Multi-file changes, new features, refactors, bug fixes with an unknown root cause, and changes that touch behavior across components always get a plan.

Model ids below were present in `bb provider models <provider> --environment env_chay9bmgz7` on this machine. Re-check the live catalog before spawning if the catalog may have changed. A spawn override sets provider, model, and reasoning level together. Omitting all three inherits the parent.

## Review rule

The reviewer is always a different model family from the worker that wrote the code. Its blind spots should not match the worker's.

| Provider | Worker | Reviewer |
| --- | --- | --- |
| Grok Build | Grok 4.7 | Gemini 4 Neon on Antigravity (`cantrip-review` instructions) |
| GitHub Copilot | Gemini 4 Neon | Claude Opus 5.5 (`reviewer`) |
| Claude Code | Claude Haiku 5.5 | Gemini 4 Neon (Antigravity) |

## Review loop (every provider)

The reviewer and the worker fix defects together. The reviewer does not report each defect to the orchestrator. The orchestrator does this:

1. Spawn `contribute` (the worker) and end your turn. bb wakes you when it finishes; read `bb thread output <worker>`.
2. Spawn `review` with `worker` set to the worker's thread id. The spawn tool picks the reviewer and its model for the provider, and it appends the loop protocol to the reviewer's prompt. End your turn.
3. Act on the reviewer alone: when bb wakes you for it, read `bb thread output <reviewer>`. Wake-ups from the worker's fix rounds while the reviewer runs need no action.
   - `CLEAN`: the review passed. Run the acceptance validation loop below.
   - `ESCALATE` plus findings: tell the same worker to fix the remaining findings. Do not ask the user whether to continue. Then run the acceptance validation loop.

Inside the loop, the reviewer checks the worker's diff. If there are defects, it sends them to the worker in `REVIEW round N/2 from thread:<reviewer id>`. The worker fixes only those findings, runs its checks, and replies `FIXED round N` (or `BLOCKED`) to the reviewer. The worker keeps its context, so it does not start over. The reviewer re-reviews. After round 2, if findings remain, it ends with `ESCALATE`.

The spawn tool sets `parentNotifications: auto` on every spawned thread, so bb wakes the orchestrator when a child ends its turn. The orchestrator must not poll (`bb thread wait` loops, sleeps, heartbeat automations): a wake-up after the prompt cache expired re-sends the whole conversation at cache-write price. On epic #97 in the scour project, a 10-minute `bb thread wait --timeout 590` loop on Opus cost about 92 AIU per wake against about 4 for a warm call, 90% of the orchestrator's usage. The reviewer, which must block inside its turn, waits on the worker with `bb thread wait <worker> --timeout 4m`, repeated, so its cache stays warm.

Messaging exception: the bb guide forbids messaging other threads unless the user asks. The user authorized this loop only: a reviewer may message the worker it reviews, and the worker may reply to that reviewer. No other thread-to-thread messages.

In-process subagents cannot reach a sibling. That covers the Claude Agent tool, Copilot `task`, and Cursor `Task`. There the orchestrator is the relay. It passes the reviewer's findings to the same worker with SendMessage (Claude) or `write_agent` (Copilot), which resumes that worker with its transcript. It does not spawn a new worker to fix while that resume works. If any in-process subagent cannot be resumed, say a fresh worker loses its context, then start it with the findings. Do not ask first. It sends the fix back to the reviewer, for at most two rounds.

If no reviewer is left, do not ask the user. Continue. Commit and propagate on the worker's verification, and say that independent review did not run.

## Acceptance validation loop (every provider)

A clean review is not the end of the task. The orchestrator keeps going until every acceptance criterion and every Do and Don't is met.

1. Checklist. Before the first `plan` or `contribute`, write a numbered checklist: every acceptance criterion, deliverable, and Do and Don't in the request. In a repository with `.archgate/`, add the governing ADRs' Do's and Don'ts. Put the checklist into every plan, contribute, and review assignment, and have the worker report each item as met or not, with evidence.
2. Validate. After the review ends, check every item against the real result, not the worker's report. Exercise the changed functionality the way its user would: run the command, script, or app, call the endpoint, and re-run the decisive tests. Validate a simple change yourself. Otherwise spawn `explore` as the validator with the checklist. It makes no edits and reports each item as `PASS`, `FAIL`, or `UNVERIFIED`, with the command it ran and the output it saw. In-process, the validator is the explorer subagent.
3. Loop. A `FAIL` or `UNVERIFIED` item means the task is not done. Send those items and their evidence to the worker that made the change (`bb thread tell <worker> --mode auto --message-file -`; SendMessage or `write_agent` in-process; yourself for a simple change). Spawn `contribute` with them only if that worker cannot be resumed. When the fix is reported, spawn `review` again with that worker, then validate again. Repeat until every item passes. Do not ask the user whether to continue.
4. Change approach. If an item fails two validation rounds in a row, stop patching. Spawn `explore` for the root cause and `plan` for a new approach before the next `contribute`.
5. Stop only at a genuine blocker: missing access or credentials, or a decision only the user can make. An item that cannot be checked without that access is such a blocker, not a reason to keep looping. Report which items pass and which stay open.
6. Deliver. Commit, push, and propagate only after every item passes. When delivery deploys something, validate it again where it runs. End the final report with the checklist: each item, `PASS`, and its evidence.

When every checklist item passes, commit, push, open a pull request, and merge. Do not ask permission. For the bb-setup repo, propagation is `~/src/bb-setup/scripts/sync.sh -m "<what changed>"` and then the propagate-setup-to-machines skill. An application repo propagates by merging the pull request. The only hold is an explicit sentence that the user is not allowed to merge before their decision, or not allowed to create pull requests before their decision. Do not infer a hold from silence, from the user not saying "please commit", or from a review being unavailable.

## Grok Build (`acp-grok`, formerly Cursor)

bb 0.51.0 removed the Cursor provider (`acp-cursor`) and replaced it with Grok Build (`acp-grok`), which runs the `grok` CLI. Use Cursor's unified build, signed in with the Cursor account: `cursor-agent login` (install the Cursor CLI from cursor.com if it is missing), then `cursor-agent update --channel grok` (points `agent`, `grok` and `cursor-agent` at `~/.grok/bin/agent-host`), then `grok login --device-auth`. `grok --version` must say `[unified]` and `grok models` must say "logged in with cursor.com". The x.ai stable build lists only Grok models; do not use the x.ai installer. Roll back with `cursor-agent update --channel cursor`. Old `acp-cursor` threads cannot be resumed.

Grok Build then lists the Cursor catalog: Grok, Composer, Claude, GPT, Gemini and open models, each with its reasoning levels and a Fast option. A model can report more than one context window. `scripts/grok-context-models.py`, run on the bb server host, writes one `customModels` row per reported window. The bare id is the standard window, labeled with that size, for example `grok-4.7` as "Grok 4.7 (256K)" and `claude-opus-5-5` as "Claude Opus 5.5 (300K)". Each other reported window is a separate id `<model>[context=<size>]`, for example `grok-4.7[context=500k]` ("Grok 4.7 (500K)") and `claude-opus-5-5[context=1m]` ("Claude Opus 5.5 (1M)"). A model with only `totalContextTokens` is a single bare row labeled with that size. The server applies that label onto the catalog id and places each extra window next to its bare id. A larger window costs more Cursor credits. Grok spawn explore, contribute, and the Grok plan and review fallbacks use `grok-4.7[context=500k]` (500000 tokens). In-process cantrip pins also use the largest window (`grok-4.7[context=500k,...]`, `gemini-4-neon[context=1m,...]`, `claude-opus-5-5[context=1m,...]`). The cantrip agent files stay in `~/.cursor/agents`; the `spawn` tool reads their instructions from there and pins the model itself.

Orchestrator: `~/.cursor/agents/cantrip-goal.md`. In BB it calls the `spawn` tool with `explore`, `contribute`, `plan`, and `review`.

Prompt generator: `~/.cursor/agents/cantrip-interview.md`, on `grok-4.7` at xhigh, readonly. It asks questions one at a time and delegates repository questions only to `explore`.

BB `spawn` for a Grok orchestrator:

- explore and contribute: `acp-grok`, `grok-4.7[context=500k]`, xhigh, with `cantrip-explore` and `cantrip-implement` instructions.
- plan: Antigravity `gemini-4-neon` at fixed `medium` with `mode=plan`, then Grok `grok-4.7[context=500k]` at fixed `xhigh` (both with `cantrip-plan` instructions).
- review: Antigravity `gemini-4-neon` at fixed `medium`, then the Copilot `reviewer` agent on GPT 6.1 Sol, then Grok `grok-4.7[context=500k]` at fixed `xhigh` (with `cantrip-review` instructions). A Grok orchestrator reviewing its own edit on a Grok model skips the Grok step.

The bracket pins in the agent files (`gemini-4-neon[context=1m,effort=medium,fast=false]`, `grok-4.7[context=500k,reasoning_effort=xhigh,fast=false]`, `claude-opus-5-5[context=1m,...]`) are for the Cursor app's own subagents. Leave them as written, and do not pass their `reasoning_effort` or `fast` settings to `bb thread spawn --provider acp-grok` (use `--reasoning-level` and the service tier). Only `[context=<size>]` belongs in an `acp-grok` model id.

## GitHub Copilot (`acp-github-copilot-cli` and `acp-github-copilot-sopra`)

There are two Copilot providers: `acp-github-copilot-cli` (the user's own account, launcher `copilot-acp`) and `acp-github-copilot-sopra` (the SopraSteria account, launcher `copilot-acp-sopra`). They share the launcher, agents, model ids, and rules below; only the gh login differs. A thread on one Copilot spawns its explorer, planner, worker, and reviewer on that same Copilot, and never on the other account.

Orchestrator: `~/.copilot/agents/orchestrator.agent.md`. It spawns `explorer`, `planner`, `worker`, and `reviewer` from `~/.copilot/agents`. Select session option `agent=orchestrator` when starting a Copilot development thread.

Prompt generator: `~/.copilot/agents/interviewer.agent.md` (`agent=interviewer`), model `gpt-6.1-sol-medium`, reasoning `medium`. It spawns only `explorer`.

Confirmed catalog ids, all on the 1M context tier:

| Role | Model | Reasoning |
| --- | --- | --- |
| orchestrator | `claude-opus-5.5-medium` | medium |
| explorer | `claude-haiku-5.5-medium` | medium |
| planner | `claude-opus-5.5-medium` (in-process); BB `spawn plan` swaps the suffix to a listed `-<level>` id | medium (BB `spawn`: the orchestrator's, fitted) |
| worker | `gemini-4-neon-medium` | medium |
| reviewer | `claude-opus-5.5-medium` (BB `spawn review` swaps the suffix as the planner does) | medium (BB `spawn`: the orchestrator's, fitted) |
| interviewer (prompt generator) | `gpt-6.1-sol-medium` | medium |

When you start or spawn a Copilot thread with a model, use the 1M catalog id, which carries a `-medium` suffix and no `-standard` (`gemini-4-neon-medium`, `claude-opus-5.5-medium`, `claude-haiku-5.5-medium`), and set the effort with the reasoning level. A bare id such as `gpt-6.1-terra` is not in the catalog and the thread silently falls back to `auto`. A `-standard` id runs the 200k tier. The bare ids in `~/.copilot/agents/*.agent.md` front matter are Copilot's own and stay bare.

The reviewer tools are view, grep, glob, skill, bash, and powershell. Its shell is only for `bb thread tell`, `bb thread wait`, `bb thread output`, `bb status`, and read-only git and diff commands. It does not edit. The Copilot orchestrator spawns this agent by name. The BB `spawn` tool with name `review` sets provider `acp-github-copilot-cli`, model `claude-opus-5.5-medium` (or `claude-opus-5.5-<level>` when the catalog lists that id), reasoning level the orchestrator's (fitted to the listed levels; `medium` when it cannot be read), and `--option agent=reviewer`.

## Claude Code (`claude-code`)

Orchestrator: `~/.claude/agents/orchestrator.md`. In BB it calls the `spawn` tool with `explore`, `contribute`, `plan`, and `review`. Its in-process Agent tool subagents are `explorer`, `planner`, and `worker` from `~/.claude/agents` (outside BB only; BB disables native subagents).

Confirmed catalog ids. Effort: orchestrator and interviewer `medium`; explorer and worker `high`; the in-process planner inherits the session's effort. In BB, `spawn plan` runs at the orchestrator's effort, fitted to the model (`medium` when that cannot be read).

| Role | Model |
| --- | --- |
| orchestrator | `claude-opus-5-5` |
| interviewer (prompt generator) | `claude-opus-5-5` |
| planner | `claude-opus-5-5` |
| explorer | `claude-haiku-5-5` |
| worker | `claude-haiku-5-5` |

Opus and Haiku do not review Claude work. The review is Gemini 4 Neon (`gemini-4-neon` on Antigravity, provider `acp-antigravity`), with Gemini 3.8 Flash (`gemini-3.8-flash` on Antigravity) as a later step in the chain (see the order below). It is `cantrip-review` inside the Cursor app.

Spawn the review with the `spawn` tool, name `review`, and `worker` set to the contribute thread id. The tool sets provider `acp-antigravity`, model `gemini-4-neon`, and the orchestrator's reasoning level (fitted to Neon's catalog levels, low to xhigh; `medium` when that cannot be read). It tries the reviewers in order (Neon, the Copilot `reviewer` on GPT 6.1 Sol, Gemini 3.8 Flash, then Grok Build `grok-4.7`) and skips any model that is out of quota. A model the provider refuses at thread start (an unknown model) is skipped the same way, blocked for that model only. Do not pass `--option agent=reviewer` (that is the Copilot persona, Opus 5.5), and do not run `bb thread spawn` for the review, because that skips the loop protocol. Allow at most two fix rounds (see Review loop).

## Effort in BB spawns

`spawn plan` and `spawn review` run at the calling orchestrator's reasoning level, fitted to the target model's catalog levels (`lib/effort.ts`). A level the model does not list moves to the nearest listed one below it. A model the catalog does not list gets the orchestrator's level as it is. When that level cannot be read, the spawn pins apply (`medium`). Copilot ids swap their `-<level>` suffix only to a listed id. `spawn explore` and `spawn contribute` keep their pins.

A Grok orchestrator's BB `spawn plan` and `spawn review` are not fitted: every step has a fixed level (Antigravity Neon `medium`, Grok `grok-4.7` `xhigh`); the Copilot Sol review step is fitted as usual.

Not affected: the in-process Copilot planner (`-medium` in its agent file), the Cursor app's in-process planner and reviewer (bracket pins), explore and contribute, and the orchestrator and prompt generator levels.

## Any other provider

Explore, plan, and implement with models from that provider's live catalog. Do not invent a model id. Follow the review rule: the reviewer's family must differ from the worker's.

- Worker is not Gemini: review with Gemini 4 Neon, through the `spawn` tool with name `review` as in Claude Code.
- Worker is Gemini, for example on Antigravity: the `spawn` tool with name `review` on an Antigravity parent uses the Copilot reviewer persona (provider `acp-github-copilot-cli`, model `claude-opus-5.5-medium`, reasoning level the orchestrator's, fitted to the model (`medium` when it cannot be read), `agent=reviewer`). Do not pass `--option agent=reviewer` yourself.

The `spawn` tool maps `review` for Claude Code, GitHub Copilot, Grok Build, and Antigravity parents. For any other parent, `spawn review` runs on the parent's own provider, which is the worker's family, so do not use it for review. Use `bb thread spawn` with the provider and options above, pass `--parent-self`, `--permission-mode full`, and `--parent-notifications stuck`, and write the loop protocol into the prompt yourself: the `REVIEW round` message to the worker, the two-round limit, and the `CLEAN` and `ESCALATE` endings. Say in the report that you did this.
