# Custom bb server build on oracle

The bb server on `oracle` (bogxxx.getbb.app) runs `app-versions/0.52.1-custom-d20b421a` (package version `0.52.1+d20b421a`) since 2027-01-02 16:15 UTC: bb 0.52.1 with the custom changes merged in. See "0.52.1 merge" below.

| | |
|---|---|
| Running | `app-versions/0.52.1-custom-d20b421a` (package version `0.52.1+d20b421a`). |
| Base | get-bb/bb tag `desktop-v0.52.1` (`8b6398322a`, package 0.52.1) |
| Source | `~/src/bb-fork` on oracle, branch `custom-0.52.1`, tip `f5a3e1a031` (test recordings only after the built commit `d20b421a76`). **Not on GitHub yet**: the push needs the `workflow` scope (`gh auth refresh -h github.com -s workflow` as `bogxxx`), because upstream changed CI files. `custom-0.52.0` on GitHub holds the previous source. |
| Rollback targets | `0.52.0-custom-228bd80f` (previous running build, 0.52.0; 0.52.1 only adds two tables to bb.db, so a plain switch should work; not tried). `0.52.1` (stock npm). Backup from just before the switch: `~/backups/bb-upgrade-0.52.1-20270102T161432Z/`. `0.52.0-custom-c5e89c00` (older 0.52.0 web app, plain switch). `0.52.0-custom-546a02f8` (older web app, same server and schema, plain switch). `0.52.0` (stock npm `bb-app` 0.52.0; same schema, plain switch). `0.51.0-custom-d410f427-picker-fix2` and every older 0.51/0.50 directory **only together with a bb.db restore**: 0.52 migrated bb.db, and 0.51 crash-loops on it with `no such column: plugins.enabled_follows_default`. Pre-switch backup (bb.db.zst, plugin DBs, unit file): `~/backups/bb-upgrade-0.52.0-20261213T022516Z/`. Restoring it loses everything written since 2026-12-13 02:25 UTC. |
| Unit | `~/.config/systemd/user/bb-host-daemon-bogxxx-getbb-app-host_gr66cmhrbd.service`; its `ExecStart` names the app version. The unit's cgroup also holds every agent thread running on oracle (`KillMode=control-group`), so run the switch with `systemd-run --user --collect /bin/bash ~/src/bb-setup/scripts/switch-bb-app-version.sh <name>`, never from the agent shell directly. |

## 0.52.1 merge (2027-01-02)

`desktop-v0.52.1` (433 commits) merged into `custom-0.52.0` as `custom-0.52.1`. Same host-daemon protocol (297). One migration, `0181_thread_timelines`, which only adds tables (25 ms on a copy of bb.db).

Conflicts and how they were resolved:

- **Model picker.** Upstream replaced the Reasoning buttons with a slider and a list page. Both are kept as upstream made them; our Context control sits above the slider. Levels still stay in place while a new model loads (`aria-busy`), and the mobile `min-h-32` floor stays.
- **Grok bridge.** Our context meter (occupied tokens from `_meta.totalTokens`) and upstream's per-turn token usage from `_meta.usage` are both kept.
- **Grok recordings.** Regenerated with `rerecord --provider acp-grok`. `steer` is upstream's file with our meter values, because `rerecord` cut that cell short (170 of 222 lines) while the parity test replays it in full.
- **Our thread-list tests** use `loadPluginApp` and `@get-bb/plugin/testing/app` now.

Package: npm `bb-app@0.52.1` with `app/dist`, `server/dist/index.js`, `server/dist/start-server.js`, provider-acp `dist`, thread-list `dist` and the version replaced. A full local build differs from npm in no other bundled plugin. Build with `turbo run build --filter=bb-app... --concurrency=2`; turbo needs a real `pnpm` on PATH (a shim that runs `corepack pnpm` is in `~/.cache/pnpm-shim`).

Rehearsal: the package ran as its own server with an empty data dir, its own HOME and ports 39886/39888, with copies of the plugins that do nothing outside bb. To check a new web app against real threads, use that server and answer only the thread, project, host and provider reads from the live API. A new web app on an old server does not work here: the thread-list RPC names changed.

After the switch: every plugin that ran before runs, and five bundled ones are new (`bb--ai-services`, `bb--local-network`, `bb--prompt-history`, `bb--skills-marketplace`, `bb--terminals`). Archived view 415 of 415 top-level threads, 0 order violations.

The desktop app has its own update: 0.52.0 and older let a crafted link run commands on the computer.

## Archived view: every thread, newest first (2027-01-02)

Problem: with Archived on, many projects were empty and the order looked random. "Snooze Old Threads" hides old threads (`visibility = hidden`) without archiving them: 1846 hidden live threads against 233 archived. The view loaded a hidden thread only when it was connected to an archived or visible one. Archived rows sorted by `archivedAt`, live ones by `latestAttentionAt`, and unread rows were hoisted.

Commits `86038569c9` and `228bd80f8a` (web app and thread-list only, no server or database change). With Archived on:

- Every thread is listed: visible, archived, and all hidden live ones. Left out: hidden live threads from the `agents` and `side-chat` plugins, and hidden threads under them.
- Order is `latestAttentionAt`, newest first, for all rows. Unread rows are not hoisted; running threads stay first.
- Projects with no threads are not shown unless `showEmptyProjects` is on.
- Hidden rows are in the sidebar entry store, so opening them works.
- The hidden list is one query paged at 500. Only thread created, deleted and archived-changed events refetch it, at most every 10 s, so a change made elsewhere can take up to 10 s to show.

With Archived off nothing changes. This replaces the snoozed-subtree loading (#3) and the `archivedAt` sort (#2) described further down.

Checked before the switch in a headless browser on oracle, with the new bundles over the live API and preferences overridden in the page only:

| Check | Old build | New build |
|---|---|---|
| Top-level threads shown, of 415 expected | 73 | 415 |
| Order violations | 5 | 0 |
| Archived off: top-level rows | 13 | 13, same order |

Review: Gemini 4 Neon (`@thread:thr_nsed4be2sy`), one round of fixes, then CLEAN.

## 0.52.0 port (2026-12-13)

Commits on `desktop-v0.52.0`, all in `bogxxx/bb` `custom-0.52.0`:

| Commit | What |
|---|---|
| `9f8f4c4907` | Sidebar fixes (fork PRs #1 to #4: archived children, order and forks, snoozed trees, hidden-row marker). Conflicts in `cached-thread.ts`, `sidebar-thread-entries.ts`, `plugin-sidebar-hooks.ts` (merged with upstream's scoped, paginated and compact sidebar pages) and `useSidebarThreadReveal.ts`. |
| `40b233d999` | Copilot bb-bridge MCP warning filter. |
| `baa1343ca2` | Grok context meter from `_meta.totalTokens`. It sits next to upstream's new `emitPromptTokenUsage`; both are kept. |
| `3cdb3468b5` | Grok receives the full `[context=]` model id. |
| `c010b62d99` | Copilot Agent, Permissions and Allow All hidden (categories `_agent`, `permissions`, id `allow_all`, picker-fix2). `displayName` overlay in `appendCustomModels`, and a `[context=]` id placed after its bare id, inheriting reasoning, tiers and session options from it. |
| `546a02f840` | Model picker: one row per model with a Context control, Copilot `-standard` ids share the control, held controls keyed on provider, preview and model (picker-fix1), mobile list floor `min-h-32` (picker-fix2). |
| `bdf94c53a0`, `c5e89c00e9` | Model picker: instant provider and model switching (web app only; see the section below). |

Changed or dropped while porting:

- The picker hover fix is now the removal of provider-tab hover/focus prefetch, which is what caused the hover selection in 0.52. Clicking still selects; hovering does nothing.
- The hold is a React state reconcile (`reconcileHeldMenuControls`) instead of ref writes during render, because the 0.52 app runs the React compiler.
- Dropped: the `supportedReasoningEfforts` field on picker options. Nothing read it.
- Nothing became redundant upstream. Pasted-text titles were already upstream in 0.51.

Tests on the branch: thread-list 427 pass; app pickers, plugin, hooks and lib 2706 pass (300 files); provider-bridge-acp 753 pass; server `execution-options` 35 pass. Typecheck passes for app, server, provider-bridge-acp and thread-list. oxlint (`bb(no-comments)`) and oxfmt are clean on the changed files.

Package: stock `bb-app@0.52.0` copied to `0.52.0-custom-546a02f8`, with `app/dist`, `server/dist/start-server.js`, provider-acp `host.js`, `server.js` and `host.meta.json` (`artifactDigest` matches the new `host.js`), thread-list `dist/app.js`, and `package.json` version `0.52.0+546a02f8` replaced.

### Outage during the switch

The switch to 0.52 succeeded at 02:28 UTC, but the switch script then rolled back to 0.51. The wrapper that launched it set a PATH without `/usr/sbin`, so `ss` was missing and the script's port check always failed. 0.52 had already migrated bb.db, so 0.51 crash-looped (`no such column: plugins.enabled_follows_default`) from about 02:28 to 18:39 UTC: about 16 hours down and 14,812 restarts. The unit was pointed back at `0.52.0-custom-546a02f8` at 18:39. `scripts/switch-bb-app-version.sh` now sets a full PATH itself, checks the port with `curl` on `/api/v1/system/version` before falling back to `ss`, and warns that a rollback across a migration needs bb.db restored.

### Verification (2026-12-13, after 18:39 UTC)

| Check | Result |
|---|---|
| Version | `/api/v1/system/version` `currentVersion` is `0.52.0+546a02f8`. |
| Providers | `bb provider list`: claude-code, codex, acp-grok, acp-hermes-agent, acp-github-copilot-cli, acp-github-copilot-sopra, acp-antigravity. |
| Logs | No digest or artifact errors. Only "Host is not connected" and protocol-mismatch refusals from older daemons while they auto-updated. All hosts connected except IAV-P-STD02-1. |
| Grok Build picker | One `Grok 4.7` row, Context `256K`/`500K`, Reasoning `Low`/`Medium`/`High`/`Extra High`. |
| Hover | Hovering `GPT-6.2 Sol` and clicking Context left the model on Grok 4.7 Medium. |
| SopraSteria Copilot | Model and Reasoning sections only; no Agent, Permissions or Allow All. Personal Copilot on oracle still shows "Could not load models" (known, not a regression). |
| Mobile 412x839 | Model list has `min-h-32`, 179 px tall, scrolls (scrollHeight 2240); Context shown. |
| Archived view | With Archived on (prefs overridden in the test tab only, user prefs untouched): 12 hidden markers, archived children nest under their parent (padding 32 under 8). |
| Test threads | acp-grok (`grok-4.7[context=500k]`) and claude-code (`claude-haiku-5-5`) threads on oracle replied `SMOKE-OK`; both archived. |

Browser checks ran in headless Chrome on the MacBook against oracle's Tailscale address. oracle's Playwright Chromium cannot start (missing `libatk`).

## Shrinking the custom build (2026-12-13)

Goal: stop rebasing a custom bb every release. Each fix moves to something this repo owns, or upstream, and leaves the fork when the replacement is live. Findings from a code read of `custom-0.52.0` (`@thread:thr_q7nfxq7z82`):

| Fix | Where it can live | Status |
|---|---|---|
| Copilot Agent, Permissions, Allow All hidden (`c010b62d99`, filter half) | `copilot-acp` launcher | **Done**, see below. Drop from the fork at the next rebuild. |
| Copilot bb-bridge policy warning (`40b233d999`, warning filter) | `copilot-acp` launcher | **Done**, see below. Drop the filter at the next rebuild. Check first whether the same commit also stops offering bb-bridge to Copilot (`tool-proxy-mcp.ts` `shouldRegisterAcpBridgeMcpServer`); that part is a behaviour change, not a filter. |
| Grok model names | A `grok` wrapper earlier on the daemon's PATH (`acp-grok` is reserved, so `customAgents` cannot override it) | Possible, not started. |
| Grok meter numbers and full `[context=]` id | Same wrapper, rewriting usage and `currentModelId` | Possible but fragile (token accounting would count occupied tokens as input). Not started. |
| One Grok row with a Context control, all picker fixes | Core app code, no plugin or config hook | Stays custom until upstream. |
| Sidebar nesting | Core queries (parent anchors, snoozed subtrees, uncapped archived) are not in the Plugin SDK; a plugin can replace the list (`experimental_threadList`) but not get the data | Stays custom until upstream. |

Upstream (`get-bb/bb` `CONTRIBUTING.md`): outside PRs need an author in `.github/APPROVED_CONTRIBUTORS`, a linked issue, and maintainer sign-off for features and UI; `pr-gate.yml` closes the rest. This account is not approved, so the path is issues first. Upstream PR #9289 (Grok prompt-usage fallback, merged after the 0.52 base) overlaps `baa1343ca2`; expect a conflict at the next rebase.

### Copilot options and bb-bridge warning in copilot-acp

`bb/bin/copilot-acp.mjs` now:

- Removes every config option with id `agent` or `allow_all`, or category `_agent` or `permissions`, from session replies and `config_option_update` notifications. allow_all is still read first and turned off in Copilot exactly as before (same queueing and fail-closed rules); bb just never sees the option.
- Drops an `agent_message_chunk` whose whole text is Copilot's MCP policy warning naming only `bb-bridge` (`Warning: 1 MCP server was blocked by policy: 'bb-bridge'`; same regex and name parsing as the fork's `classifyAcpMcpPolicyWarning`). A warning that names any other server, or sits inside other text, still reaches bb.
- Copilot's slash commands `/allow-all` and `/permissions` are still listed. Typing them is the gap noted in the allow_all section.

Tests: `node --test scripts/test_copilot_acp.mjs`, 31 pass on Windows (8 new: permissions category, three dropped warnings, three passed-through warnings, byte-for-byte line with nothing to hide).

Live check on predator, Copilot CLI 1.0.125, through a logging pass-through between the launcher and Copilot:

| Check | Result |
|---|---|
| Copilot's `session/new` reply | `mode`, `model`, `reasoning_effort`, `contextTier`, `agent/_agent`, `allow_all/permissions=off` |
| What bb receives | `mode`, `model`, `reasoning_effort`, `contextTier` |
| `session/set_config_option allow_all=on` | Copilot reported `on`; the launcher sent its own off request at once; Copilot settled on `off`; bb's reply had no allow_all |
| stderr | Empty |

The bb-bridge warning was not reproduced live: this account's policy does not block bb-bridge.

## Model picker: instant provider and model switching (2026-12-13)

Running build `app-versions/0.52.0-custom-c5e89c00` (package version `0.52.0+c5e89c00`). Rollback: `systemd-run --user --collect /bin/bash ~/src/bb-setup/scripts/switch-bb-app-version.sh 0.52.0-custom-546a02f8`. No database or server change is involved in either direction.

Problem: changing the provider tab or the model dropped the picker to its loading state ("Loading models", four skeleton rows, Reasoning and Context gone, popover 432 → 160 → 501 px) for as long as the server took (0.1 to 8 s). Two causes:

- A provider tab is a new query. Its placeholder came only from a per-route `localStorage` cache (`bb.model-catalog`, 8 entries), which was nearly always cold with seven providers, several machines and one environment per thread.
- A model whose reasoning levels are unknown (`reasoningDiscovery: "unknown"`, for example the Gravity Claude and Carbon/Hydrogen models) triggers a per-model lookup of about 2 s, during which Reasoning became placeholders and the trigger a skeleton.

What changed (frontend only: `apps/app`, commits `bdf94c53a0` and `c5e89c00e9`):

- **Provider-wide catalog memory.** Each provider's last verified model list is also kept per provider (`bb.model-catalog-provider`, 16 entries) and replayed as the placeholder on any machine or environment until that route's own list lands. The route's own remembered list still wins. The latest provider list (`bb.provider-list-latest`) is replayed on a route that has none, when a provider is chosen.
- **Warm-up on open.** Opening the picker loads only the provider tabs this browser has never loaded or remembered. Hovering or focusing a tab still loads nothing (kept from `546a02f840`).
- **Reasoning stays in place.** While a newly selected model's levels are looked up, the levels that were showing stay (`aria-busy`, clickable) and the trigger keeps its level label. When the lookup ends, the model's own levels replace them, or the row goes away if it has none.
- **Held controls give way when loading ends.** `reconcileHeldMenuControls` now has an `isLoading` field: Context and Reasoning are held only while the same provider, preview and model is loading.
- **Menu height.** The menu keeps its height while a list loads.
- **Previews.** A provider preview that knows the provider only by name shows loading rows, not "No models available".

Not changed: the server, provider-acp, thread-list, the Context control, the Copilot Agent/Permissions filter, the mobile `min-h-32` floor.

Limits: a browser must have loaded a provider once (the warm-up does this the first time the picker opens) before its tab is instant. A provider whose list has never loaded successfully, such as personal Copilot on oracle, still shows its loading state or error.

Build and deploy:

- Mac worktree `~/src/bb-custom-0.52.0` (pnpm 12 through `npx -y pnpm@12.26.0 install --frozen-lockfile`). In `apps/app`: `node scripts/generate-pwa-icons.mjs && node_modules/.bin/vite build --logLevel warn && node ../../scripts/precompress-app-dist.mjs dist`. The Mac build is reproducible against oracle's: 803 files, 601 byte-identical to `0.52.0-custom-546a02f8`, 201 JS chunks with new hashes, `index.html`.
- On oracle: `cp -a` of `0.52.0-custom-546a02f8` to a temporary directory, the 202 changed files (with their `.br` and `.gz`) unpacked over `node_modules/bb-app/app/dist`, `package.json` version set to `0.52.0+c5e89c00`, then `mv` to `app-versions/0.52.0-custom-c5e89c00`. The old chunks stay in the directory for tabs still open on the old build. Outside `app/dist` only `package.json` differs.
- Transfer: a connection from the Mac to another port on oracle was refused (the bb port works), so the Mac served the package (`python3 -I -m http.server --bind <Mac Tailscale IP>`) and oracle fetched it with `curl`, with a sha256 check. From oracle to the Mac, use an upload to a listener on the Mac.
- Switch: `systemd-run --user --unit=bbfix-switch-<epoch> --collect /bin/bash ~/src/bb-setup/scripts/switch-bb-app-version.sh 0.52.0-custom-c5e89c00`, launched when no other thread was mid-turn. `bb terminal run` answers `502 Bad Gateway` because the restart cuts its reply; read `bb-app-switch.status` afterwards. Listening again after 8 s.

Review: Gemini 4 Neon (`@thread:thr_6ctrgyatfb`), one round. Two defects found and fixed in `c5e89c00e9` (the preview loading state above, and held reasoning levels that could reappear after a model with none reloaded), then CLEAN.

Verification:

| Check | Result |
|---|---|
| Typecheck, oxlint, oxfmt | Clean (`tsrs --noEmit`, both configs). |
| Tests | `src/components/pickers src/hooks src/components/plugin src/components/promptbox src/views/thread-detail src/lib`: 354 files, 3621 tests pass. The three regression tests for the review findings fail on `bdf94c53a0`. |
| Server after the switch | `currentVersion` `0.52.0+c5e89c00`, `bb-app-switch.status` "listening on 0.52.0-custom-c5e89c00", providers listed, all machines connected except IAV-P-STD02-1, served bundle `index-BhvWsU4_.js`. |
| New thread composer, cold browser (1440 px) | Every provider tab shows its full list, Reasoning and (Grok) Context in 32 to 99 ms. No skeleton row, no "Loading models". Personal Copilot on oracle shows its known error at once. |
| Model with unknown levels (Gravity, Claude Sonnet 5.5) | Reasoning stays with `aria-busy`, trigger keeps "Medium", then settles to Low/Medium/High. |
| Grok Context 256K / 500K | Toggles in 23 ms, one `Grok 4.7` row. |
| SopraSteria Copilot | No Agent, Permissions or Allow All. |
| Existing thread composer (MacBook environment) | Handoff tabs paint in 20 to 68 ms while the requests finish in the background. |
| Phone width | List has `min-h-32` (236 px), Grok tab in 52 ms, Context and Reasoning shown. |
| Page errors | None. |

Browser checks ran in headless Chrome on the MacBook against oracle's Tailscale address, in an isolated profile. Selections made there were put back.

## Previous build: 0.51.0 custom

Until 2026-12-13 the server ran `app-versions/0.51.0-custom-d410f427-picker-fix2` (package version `0.51.0+d410f427.pickerfix2`), base `desktop-v0.51.0` (`2f766f523f`), source fork `bogxxx/bb` branch `custom-0.51.0`. Its other directories (`picker-fix`, `ctx-hold`, `ctx-suffix`, `ctx-copilot`, `ctx-meter`, `ctx`, `d410f427`, stock `0.51.0`) and the 0.50.1 ones stay in `app-versions/`. The sections below describe that line.

## Stock npm 0.51.0 (2026-12-09)

Stock npm `bb-app` 0.51.0 remains in `app-versions/0.51.0` as a rollback. The running build is `0.51.0-custom-d410f427-picker-fix2`.

These behaviors are in the running custom build. They are not in the stock `app-versions/0.51.0` rollback. They cannot move into a plugin or into config:

- Native context meter. History stays in [`patches/grok-context-meter/`](../patches/grok-context-meter/).
- Sidebar archive, snooze, and hidden-row changes inside builtin thread-list.
- Copilot bb-bridge warning filter (`classifyAcpMcpPolicyWarning`).
- `displayName` overlay inside `appendCustomModels`. Stock adds custom model ids that are not in the catalog and ignores `displayName` on ids that are already in the catalog, so the bare row shows the catalog name. Extra windows such as `grok-4.7[context=500k]` still come from the data dir `config.json`.

The unit runs three things from the app version named in `ExecStart`: the server, the web app it serves, and oracle's own host daemon. Daemons on other machines are matched by protocol version: the server (protocol 286) rejects an older daemon (0.50.1 = 284) unless it has auto-update on, in which case it installs the server's bb-app. grok-box did this on 9 Dec 02:58. MacBook and predator were offline at the switch; their daemons update (or need a manual update) when they reconnect.

## 0.51.0 regression to know about: the Cursor provider is gone

Upstream 0.51.0 replaced the `acp-cursor` provider with the unified Grok Build provider (`acp-grok`, upstream PR #8405). `bb provider list --all` on this server no longer lists Cursor. `acp-grok` needs the `grok` CLI, which is not installed on oracle (`spawn grok ENOENT`), and a `grok login`. 411 existing threads and automation `auto_kxzgslkdljk` (Wispr Flow Meetings Sync, provider acp-cursor, model grok-4.7) still reference `acp-cursor`. Use claude-code, codex, copilot or antigravity for new threads until Grok Build is installed and signed in, or roll back to `0.50.1+copilot-mcp-warn`. Rolling back also needs the grok-box daemon on 0.50.1, because a newer daemon is refused by an older server.

## Fixes in the build

Fork PRs #1 to #4 in `bohdan-krechko-akerbp/bb` (ported unchanged to 0.51.0, no conflicts):

- **#1 Archived children.** Archived children nest under their parents. All archived threads load (no cap). Hidden parents load as anchor rows.
- **#2 Order and forks.** Archived rows sort by `archivedAt`, newest first. Forks nest under their source (`originKind` fork plus `sourceThreadId`). Unread grouping no longer hoists archived rows.
- **#3 Snoozed trees.** With Archived on, a snoozed parent (Superhuman "Snooze Old Threads") shows its whole hidden live subtree, rendered once with no pop-in.
- **#4 Hidden-row marker.** Hidden but not archived rows show a closed-eye "Hidden, not archived" marker and keep the Archive button. A refetch no longer drops the sidebar to the skeleton or scrolls it to the top.
- **Copilot bb-bridge warning (new commit `d410f4272b`).** New GitHub Copilot sessions are not offered the `bb-bridge` MCP server, so Copilot no longer prints `Warning: 1 MCP server was blocked by policy: 'bb-bridge'`. Cursor and Claude still get bb-bridge. A real policy notice for another server is emitted as its own message ending in a newline. New file `packages/provider-bridge-acp/src/mcp-policy-warning.ts` (`classifyAcpMcpPolicyWarning`), changes in `bridge.ts` and `tool-proxy-mcp.ts`. This was recovered from an uncommitted diff on the Mac (copy of the original patch: Mac `~/src/bb-patches/copilot-mcp-warn.patch`, base 85c8ec74). The `return []` in `buildDynamicToolMcpServer` became `return null` for 0.51.0.
- **Thread titles from pasted text: now upstream.** 0.51.0 has it (upstream #8416, `readTextAttachmentPrefix`), so the fork's server change was dropped. Fork PR get-bb/bb#8396 is obsolete.

Verification markers in the built package: `classifyAcpMcpPolicyWarning` (provider-acp host.js and server.js), `Hidden, not archived` (builtin-plugins/thread-list/dist/app.js), `readTextAttachmentPrefix` (server/dist/start-server.js). Tests on the branch: provider-bridge-acp 653 pass, thread-list 525 pass, app 209 pass, server title tests 31 pass; typecheck passes.

The unit is already on the npm release. The sidebar and Copilot fixes are not in that release, so they are not in the running server.

## Data change

On 2026-12-07, with the server stopped, 15 `parent_thread_id` values were backfilled in oracle's `bb.db`. Their creators never set a parent: Loom spawns without one, and the monero workers ran `bb thread spawn` without `--parent-self`.

- 6 Loom threads under the Loom plan `thr_q3ys99rqxg`.
- 9 monero "phase1" threads under contribute worker `thr_x6sim4y57c`.

Backup and rollback are on oracle in `~/.bb-machines/bogxxx.getbb.app/backups/bbfix6-20261207101952/` (`bb.db.backup` and `rollback.sql`). To roll back, stop the server and run `sqlite3 -bail ~/.bb-machines/bogxxx.getbb.app/bb.db < rollback.sql`. It is safe to run twice.

## Rebuild

0.52 line: on oracle in `~/src/bb-fork` (branch `custom-0.52.0`). pnpm 12 runs through corepack (`corepack pnpm`, `COREPACK_ENABLE_DOWNLOAD_PROMPT=0`), and Node 26 needs `NODE_OPTIONS=--no-experimental-webstorage` for tests. Keep the build polite on oracle (`nice`, limited turbo concurrency). Push to the fork with `gh auth token --user bogxxx`; never `gh auth switch`. The steps below are the older Mac flow for the 0.50 line; the bundle list and version bump still apply.

On the Mac. Build from fork `main`, which matches the deployed tip. The current build tree is `~/src/bb-deploy-paste-title` (branch `deploy/sidebar-archived-paste-title`, tip `b9bfefcf`, nothing uncommitted).

```bash
git -C ~/src/bb fetch fork
git -C ~/src/bb worktree add ~/src/bb-deploy-<name> -b deploy/<name> fork/main
cd ~/src/bb-deploy-<name>
npx -y pnpm@9.15.0 install --frozen-lockfile
npx -y pnpm@9.15.0 build
```

Ship both bundles:

- **App bundle:** `apps/app` (vite build), built by the root build above into `packages/bb-app/app/dist`.
- **Thread-list bundle:** build it with `bb-plugin-build prepare-bundled` and copy the output into the package:

```bash
plugins/thread-list/node_modules/.bin/bb-plugin-build prepare-bundled
cp plugins/thread-list/.bundled-runtime/dist/app.js packages/bb-app/server/dist/builtin-plugins/thread-list/dist/app.js
```

Bump `version` in `packages/bb-app/package.json` to `0.50.1+<short sha>` on every deploy, or open desktop windows won't auto-reload. Then pack:

```bash
mkdir -p /tmp/bb-deploy-pack
cd packages/bb-app && npm pack --pack-destination /tmp/bb-deploy-pack
```

`npm pack` names the tarball after the bumped version, `bb-app-<version>.tgz`. The commands below use that name.

Use `npm pack`. `pnpm pack` ignores `!**/*.map` in the package's `files` and adds about 9 MB of source maps.

Notes:

- pnpm is not on PATH on the Mac. Run it as `npx -y pnpm@9.15.0`, and call installed binaries from `node_modules/.bin`.
- On Node 26, run the thread-list tests with `NODE_OPTIONS=--no-experimental-webstorage` or `--localstorage-file`. Otherwise they fail on `window.localStorage`.

## Copy to oracle

The Mac has no SSH access to oracle. Both are on Tailscale, so serve the tarball from the Mac and fetch it on oracle. `tailscale status` on oracle lists the Mac's address.

```bash
python3 -m http.server 47391 --bind <mac tailscale ip> --directory /tmp/bb-deploy-pack
bb terminal run --machine oracle --cwd /tmp -- bash -lc 'curl -sS -o /tmp/bb-app-<name>.tgz http://<mac tailscale ip>:47391/bb-app-<version>.tgz && sha256sum /tmp/bb-app-<name>.tgz'
```

Compare the checksum with `shasum -a 256` on the Mac, then stop the HTTP server. Before installing, confirm the tarball has both bundles:

```bash
tar tzf /tmp/bb-deploy-pack/bb-app-<version>.tgz | grep -E 'app/dist/index-|builtin-plugins/thread-list/dist/app.js'
```

## Install next to the running version

On oracle. Nothing restarts. Copy the running version, which already has the Linux native modules, and swap in the new `bb-app` package. Always use a new directory name; never overwrite a version directory in place, because the plugin asset hash is computed at server start.

```bash
D=~/.bb-machines/bogxxx.getbb.app/app-versions
mkdir -p /tmp/pack && tar xzf /tmp/bb-app-<name>.tgz -C /tmp/pack
cp -a $D/<running> $D/.<name>.tmp
rm -rf $D/.<name>.tmp/node_modules/bb-app
mv /tmp/pack/package $D/.<name>.tmp/node_modules/bb-app
mv $D/.<name>.tmp $D/<name>
```

This only works while `dependencies` in `bb-app`'s `package.json` are unchanged. If they change, install the tarball with npm instead.

## Switch and roll back

[`scripts/switch-bb-app-version.sh`](../scripts/switch-bb-app-version.sh) backs up the unit and points its `ExecStart` at `app-versions/<name>`. It then restarts the unit and waits up to 60 s for the server to listen. If the server does not come up, it restores the backup and restarts again. The restart also restarts oracle's host daemon, which would kill a script started from a bb terminal. So start the script in its own unit:

```bash
git -C ~/src/bb-setup pull --ff-only
systemd-run --user --unit=bbfix-switch-$(date +%s) --collect /bin/bash ~/src/bb-setup/scripts/switch-bb-app-version.sh <name>
cat ~/.bb-machines/bogxxx.getbb.app/bb-app-switch.status
```

Expect `bb` commands to fail for a few seconds while the server and host daemon reconnect. `GET /api/v1/system/version` shows the `currentVersion` the server is running. To roll back, run the script again with the previous version name, such as `0.50.1-sidebar-nesting-8` or `0.50.1` for stock. You can also copy a `.bak-<timestamp>` unit back, then run `systemctl --user daemon-reload` and restart the unit.

## Known behaviour

- Superhuman's "Snooze Old Threads" (3 days, hourly) hides old top-level threads and all their children. They appear only in the Archived view, with the hidden marker.
- A `bb thread spawn` without `--parent-self` creates an unlinked top-level thread. AGENTS.md requires `--parent-self`.

## Rebuild notes for 0.51.0 (done 2026-12-09)

- Worktree on the Mac: `~/src/bb-custom-0.51.0` (branch `custom-0.51.0`, from tag `desktop-v0.51.0`). Create with `git worktree add ~/src/bb-custom-0.51.0 -b custom-0.51.0 <tag commit>`. `git fetch origin --tags` reports rejected moving tags (desktop-latest, desktop-nightly); that is harmless.
- Turbo needs `pnpm` on PATH: use a shim `/tmp/bb051-bin/pnpm` that runs `npx -y pnpm@9.15.0 "$@"`.
- In 0.51.0 the root build already writes the thread-list bundle into the package, so the manual `prepare-bundled` copy is a no-op. The app entry is `app/dist/assets/index-<hash>.js`, so the old `app/dist/index-` grep finds nothing.
- Tarball: `npm pack` gives `bb-app-0.51.0+<sha>.tgz` (30.6 MB). Dependencies must equal stock 0.51.0 (they do), because oracle installs it by swapping the `bb-app` folder into a copy of the running version.
- Transfer used: `python3 -m http.server --bind <Mac tailscale ip>` in a bb terminal on the Mac, `curl` on oracle, sha256 compared (da800adc...2ff2c), then the server was closed. The build thread was Claude Code (Opus 5.5, medium) thr_arjqyvd59k on the MacBook.
- The switch ran as `systemd-run --user --unit=bb-switch-1796781526 scripts/switch-bb-app-version.sh 0.51.0-custom-d410f427`; status in `bb-app-switch.status`; unit backup `.service.bak-20261209015846`.
- Before the next upgrade, compare `bb provider list --all` with the old build, since upstream removes providers (Cursor in 0.51.0).

## Context-window labels (2026-12-09)

`app-versions/0.51.0-custom-d410f427-ctx` is a copy of `0.51.0-custom-d410f427`. The only code change is `appendCustomModels` in `node_modules/bb-app/server/dist/start-server.js`. When a custom model id is already in the catalog and its `displayName` is a non-empty string, that display name is applied onto the existing model, so the standard window is labeled (for example "Grok 4.7 (256K)"). A custom id that is not in the catalog, such as `grok-4.7[context=500k]`, is still added, and a `[context=]` id is inserted immediately after its bare id. `scripts/grok-context-models.py` writes one `customModels` row per reported window. Grok spawn explore, contribute, and the Grok plan and review fallbacks use `grok-4.7[context=500k]`. In-process pins with no `context=` keep the standard window. Switch back with `scripts/switch-bb-app-version.sh 0.51.0-custom-d410f427` if this copy misbehaves. The later `ctx-suffix` directory was the running build after this one; see below. Neither directory is the running server now.

## Context meter (2026-12-09)

That build was `app-versions/0.51.0-custom-d410f427-ctx-suffix` (package version still `0.51.0+d410f427`). Its rollback at the time was `0.51.0-custom-d410f427-ctx-meter`, then `0.51.0-custom-d410f427-ctx`. The `ctx` and `ctx-meter` directories remain on disk. The server has since moved to stock npm `bb-app` 0.51.0; this section is the record of that custom build.

Source is fork `bogxxx/bb`, branch `custom-0.51.0`, tip `09db9ca14`. The two commits on top of `d410f4272`:

- `8719c3b51` — occupied count is `_meta.totalTokens`, selected window including `[context=]`, no session-start used 0.
- `09db9ca14` — `session/set_model` and `session/set_config_option` receive the full `[context=]` id, and a prompt result with no modelId keeps that selected window.

The same diffs are in [`patches/grok-context-meter/`](../patches/grok-context-meter/).

## Grok Build on oracle (2026-12-09)

0.51.0 has no Cursor provider; `acp-grok` (Grok Build) is its replacement. On 2026-12-09 oracle got grok 1.0.106 from the x.ai installer (`~/.grok/`, symlink `~/.local/bin/grok`). That was wrong: the x.ai build lists only Grok models. oracle now runs the unified build (`grok 2.0.15 ... [unified]` on 2026-12-13). The right install is Cursor's unified build: `cursor-agent login`, `cursor-agent update --channel grok`, then `grok login --device-auth` with the Cursor account; `grok --version` ends in `[unified]` and the model list includes Claude, GPT and Gemini. Never use the x.ai installer. The onboard-bb-machine skill ("Grok Build") has the steps and the rollback (`cursor-agent update --channel cursor`). The Wispr Flow automation needs `grok mcp login wispr-flow` separately, since Grok does not reuse Cursor's MCP token. Old Wispr settings (acp-cursor, grok-4.7, high) and the restore command are in /workspace/bb-setup/RUNBOOK.md on the CTO box.

## Cursor → Grok Build migration (2026-12-09, later)

- `grok` 1.0.106 installed with the x.ai installer (wrong, see above; reinstall as the unified build) on MacBook (`~/.grok`, links in `~/.local/bin`; the installer re-pointed `~/.local/bin/agent` to grok, `cursor-agent` is unchanged) and on Old AkerBP VM (Windows, `%USERPROFILE%\.grok\bin`). Both signed in with `grok login --device-auth`. predator, grok-box and IAV-P-STD02-1 were offline: install and sign in when they reconnect (see the onboard-bb-machine skill, "Grok Build").
- role-picker 0.1.20 maps the Cursor chains to `acp-grok`: explore and contribute on `grok-4.7` xhigh with the cantrip files; plan on Antigravity Neon (mode=plan), then Grok xhigh; review on Antigravity Neon, then Copilot Sol, then Grok xhigh. The Claude review chain's last step is Grok instead of Cursor.
- oracle: `grok mcp add wispr-flow https://api.wisprflow.ai/connect/mcp` (user scope, `~/.grok/config.toml`), then `grok mcp login wispr-flow`. The login redirects to a random `127.0.0.1:<port>/callback` on oracle; finish it by curling the browser's final redirect URL there.
- Automation `auto_kxzgslkdljk` (Wispr Flow Meetings Sync) moved to `acp-grok` / `grok-4.7` / high, environment `env_qtqi8a43rn` kept; its prompt names `grok mcp login wispr-flow`. Note that `bb automation update --provider/--model/--prompt` resets the environment to project-default, so pass `--environment` again afterwards.

## Model picker hover & cache fix (2026-12-11)

`app-versions/0.51.0-custom-d410f427-picker-fix` was the running build until the pickerfix2 switch (2026-12-11, see the next section). Its package version was `0.51.0+d410f427.pickerfix1`. Roll back with `scripts/switch-bb-app-version.sh 0.51.0-custom-d410f427-ctx-hold`.

- Removed `onMouseEnter` / `onHighlight` from `ModelReasoningMenu` and `plugin-frontend`, so hovering another model row does not become the selection when a Context or Reasoning control is clicked.
- Keyed `ctxHold` on `provider`, `preview`, and `model`, so a provider-tab preview shows that provider's Context and Reasoning.
- Transitively cache-busted all 154 active chunks and `index.html` to `-pickerfix1.js`.
- Bumped `package.json` to `0.51.0+d410f427.pickerfix1` so open clients auto-reload.
- Verified end-to-end in headless Chromium against `http://127.0.0.1:38886` on the New thread composer: one `Grok 4.7` row (not separate 256K and 500K rows), Context `256K` / `500K`, and Reasoning `Low` / `Medium` / `High` / `Extra High`. Hovering `GPT-6.2 Sol` and then clicking Reasoning or Context left the model on `Grok 4.7`. The Claude Code tab previewed Claude models and reasoning (`Ultracode`, `Max`) with no Grok context hold. The session loaded 63 `/assets/*.js` responses, all HTTP 200, including `index-BRkjJoIX-pickerfix1.js`, `plugin-frontend-B5xhfT08-pickerfix1.js`, and `ModelReasoningMenu-Dz4O8e4N-pickerfix1.js`. No request used `-ctxradio`, `-ctxcopilot`, `-ctxhold`, or `-ctxclick`. No page errors.

## Copilot Agent/Permissions options hidden, mobile model list floor (2026-12-11)

Running build: `app-versions/0.51.0-custom-d410f427-picker-fix2` (package version `0.51.0+d410f427.pickerfix2`). Rollback: `scripts/switch-bb-app-version.sh 0.51.0-custom-d410f427-picker-fix`.

Goals:
- The model picker no longer shows Copilot's own "Agent" and "Permissions"/"Allow All" rows. The Role control and BB's permission mode are the only sources.
- Saved values of those options are never sent to Copilot.
- On a phone the model list has a height floor, so it can be seen and tapped.

What changed, applied by [`patches/copilot-picker-options/apply.py`](../patches/copilot-picker-options/apply.py) to a copy of `0.51.0-custom-d410f427-picker-fix` (no change to any other file):
- **provider-acp `host.js` and `server.js`:** `isUserSelectableSessionOption` (`ON` in host.js, `dj` in server.js) now rejects the categories `_agent` and `permissions` (added to the category set), and the id `allow_all` (guard added to the return expression, as a fallback). The function feeds both the model-list options and `applySessionOptionSelections`, which is the only place saved selections are sent to Copilot (`set_config_option` / `set_mode`). So the rows disappear and saved values are dropped in one place. The filter applies to every ACP provider. Today only Copilot has these categories or ids. BB's own permission handler is unchanged.
- **provider-acp `host.meta.json`:** `artifactDigest` is the sha256 of the new `host.js` (`4c0a31a7…745b25`). Every daemon fetches `host.js` by digest, so a changed digest makes each stored Copilot catalog stale and it is fetched again with the new code. The server refuses provider-acp if the digest does not match `host.js`. Backup: `host.meta.json.bak-<timestamp>`.
- **`ModelReasoningMenu` chunk:** the list base class drops `min-h-0`. The height class is ``ce=K?`min-h-32`:`min-h-0 max-h-64` ``, where `K` is the mobile flag (`(max-width: 767px)`). Desktop gets the same classes as before. Phones get `min-h-32` (8rem, present in the precompiled `index-B6Ht5cU3.css`) and `flex-1`. Writing `min-h-[8rem]` would not work, because the CSS is precompiled.
- **Cache bust:** all 154 `*-pickerfix1.js` chunks are copied to `*-pickerfix2.js`, the references in the copies and in `index.html` are renamed, and `package.json` gets the `pickerfix2` version so open clients reload. The pickerfix1 files are kept for tabs still open on the old build.

Interaction with `af5475b` ("Hide Copilot CLI Agent picker in copilot-acp while keeping agent files"): oracle's `~/.local/bin/copilot-acp` links to `bb/bin/copilot-acp`, the launcher that commit changes. That launcher strips `agent`/`_agent` `configOptions` from Copilot's ACP output, which is a second layer. The two do not conflict. The launcher also turns `allow_all` off for each session (see the 2026-12-11 section below). The provider-acp filter covers `permissions` and `allow_all` in the picker and the selection-sending path. The patch does not change the launcher.

Procedure, run on oracle:
1. `cp -a` the running version to `app-versions/.0.51.0-custom-d410f427-picker-fix2.tmp`, run `apply.py` on it, and `mv` it to `app-versions/0.51.0-custom-d410f427-picker-fix2`. `apply.py` checks each match count before it writes, runs `node --check` on the output, and is idempotent (a second run reports "already applied").
2. Switch with `systemd-run --user --unit=bbfix-switch-<epoch> --collect /bin/bash ~/src/bb-setup/scripts/switch-bb-app-version.sh 0.51.0-custom-d410f427-picker-fix2`, then read `bb-app-switch.status`. The switch restarts the server and oracle's host daemon.

Database check before the switch (read-only, `bb.db`, no writes):
- `allow_all` was `on` in 88 `thread/extensionState/updated` snapshots across 31 Copilot threads (22 live, 9 archived; 2026-11-04 to 2026-12-03). The snapshots reflect Copilot's live state. No stored record shows BB sending `allow_all` as a saved selection. The 10 stored `client/turn/requested` events that mention `set_config_option` are not selection records. The `set_config_option` hits that mention `allow_all` are agent tool-call text, for example a manual experiment script in thread `thr_e6p5db2vpv` (2026-11-04). Whether BB ever sent `allow_all` cannot be settled from the DB, because the ACP RPCs are not logged.
- `agent` values (`worker`, `reviewer`, `orchestrator`, `explorer`, `planner`) appear in snapshots and are not covered by this decision beyond the filter. Role delivery uses the prepended agent body, not this option.
- Open question from the plan: a Copilot session that resumes with `allow_all=on` may come back that way. The filter in `isUserSelectableSessionOption` does not force it off. Closed by the launcher change in the 2026-12-11 section below.

Verification (2026-12-11, after the switch):

| Check | Result |
|---|---|
| `apply.py` assertions and `node --check` | Passed on the copy. Re-run prints `already applied`, exit 0. |
| `sha256(host.js)` equals `artifactDigest` | `4c0a31a7ed2226d34afd9e4d0b8d2c7f64ee700d185a8288dd0fb1b671745b25` in both. Artifact directory `plugin-host-artifacts/provider-acp/4c0a31a7…/host.mjs` created. |
| No `pickerfix1` in `index.html` | `index.html` has 15 `pickerfix2` references and no `pickerfix1`. |
| Server version | `/api/v1/system/version` → `currentVersion` `0.51.0+d410f427.pickerfix2`. `bb-app-switch.status`: `listening on 0.51.0-custom-d410f427-picker-fix2`. |
| Providers load | `bb provider list` shows `claude-code`, `codex`, `acp-grok`, `acp-github-copilot-cli`, `acp-github-copilot-sopra`, `acp-antigravity`. Server and daemon logs show no digest error. |
| Catalog rows refreshed | Old AkerBP VM Copilot CLI (`host_kyqzh83p22`), oracle and grok-box SopraSteria rows have `fetched_at` after the switch. Those rows have `mode` and no `allow_all`, `agent` or `permissions`. Rows from before the switch still have all three. MacBook and predator are disconnected, so their rows are not refreshed. |
| Desktop, Old AkerBP VM, GitHub Copilot tab, 1280×800 | List `clientHeight` 256 (classes `… min-h-0 max-h-64`). No "Agent", "Permissions" or "Allow All" in the menu. Reasoning `Medium`. |
| Mobile, Old AkerBP VM, GitHub Copilot tab, Pixel 7 viewport 412×839 | List `clientHeight` 303, `scrollHeight` 1024, 26 options, class `… min-h-32`. No forbidden labels. Tapping `Claude Haiku 5.5` changed the trigger to `Claude Haiku 5.5`. |
| Desktop, Claude Code tab | List 256 px, Reasoning `Low`…`Max`, no Context. No forbidden labels. |
| Desktop, Grok Build tab | List 256 px, Context `256K`/`500K`, Reasoning `Low`…`Extra High`. No forbidden labels. The Grok Mode control is in the `mode` category, which the patch does not touch. It was not measured directly. |
| Assets | Claude and Grok runs: 63 `/assets/*.js`, all HTTP 200, no `pickerfix1` requested, no page errors. Mobile run: same. |
| Oracle's own Copilot tab | Not usable, and not caused by this change: "Could not load models for GitHub Copilot. ACP model list command failed to provide a model catalog." |
| BB permission mode still in charge (new Copilot thread, Manual mode, `echo hi` shows a BB approval prompt) | **Not run.** It needs a new Copilot thread on a remote machine, which I did not start without an explicit request. The patch does not touch BB's permission handler. The diff is only the two `isUserSelectableSessionOption` spans and the category set, +43 bytes each (`,"_agent","permissions"` plus `&&e.id!=="allow_all"`). |
| Role-picker: spawned Copilot thread still gets its agent body | **Not run.** No role-picker code changed, and no thread was spawned for this check. |

Follow-ups:
- Port to fork `custom-0.51.0` (`isUserSelectableSessionOption` and `ModelReasoningMenu`) so the next rebuild keeps this. A rebuild from the fork or the 0.52.0 upgrade drops the patch.
- Decide whether to hide Copilot's Mode footer, which still offers `autopilot`. Left as is at the user's request.
- Closed 2026-12-11: a resumed or new Copilot session has `allow_all` forced `off` by the launcher (see the section below).
- Copilot threads already running keep the old code until their session restarts.

## Copilot allow_all forced off by copilot-acp (2026-12-11)

Goal: bb's permission mode is the only one in effect in every GitHub Copilot session bb starts or resumes (`acp-github-copilot-cli` and `acp-github-copilot-sopra`). Copilot's own `allow_all` option approves every tool call, and a session can come back with it on, for example after the user typed `/allow-all` or after a resume.

Mechanism, all in [`bb/bin/copilot-acp.mjs`](../bb/bin/copilot-acp.mjs). Both providers run this launcher: `copilot-acp-sopra` runs the `copilot-acp` next to it.
- `COPILOT_ALLOW_ALL` is removed from Copilot's environment, next to the token variables.
- Lines from bb go to Copilot whole, so the launcher's own requests never land inside a bb line.
- When a Copilot reply to a session start or resume (`session/new`, `load`, `resume`, `fork`), a `session/set_config_option` reply, or a `config_option_update` notification has `allow_all` with a current value other than `off`, the launcher sends Copilot `session/set_config_option` with `value: "off"`. The request id is a string with the prefix `copilot-acp/allow-all/`, so it cannot collide with bb's ids. The reply to it is never forwarded to bb.
- Copilot's output is held, in order, until the off request is answered. bb therefore never sees the session as ready with `allow_all` on, and the rewritten line shows `off`. The stored `thread/extensionState/updated` snapshots do not record `allow_all` at all: the picker patch under `picker-fix2` strips it before it is persisted, so bb.db cannot confirm the value (see the verification table).
- Fail closed, for a session start: the launcher returns a JSON-RPC error with bb's id, `copilot-acp: could not turn off Copilot allow_all: <reason>`. The reasons are a Copilot error reply, no reply within 10 s, the option having no `off` choice, or Copilot exiting first. For a notification it forwards the line unchanged and writes the reason to stderr.
- The agent option is still removed, as before. `--print-args` is unchanged.

Not covered: a `/allow-all` typed into a prompt can let one tool call run before the off request lands. Blocking such prompts, and the `permissions.disableBypassPermissionsMode` setting, are out of scope.

Copilot versions: oracle and the Old AkerBP VM both have Copilot CLI 1.0.124 (oracle was 1.0.115 when the change was planned). The string-id request was checked on 1.0.124 only; see the verification table. A Copilot version without an `off` choice for `allow_all` makes every session start fail, by design. The troubleshoot skill has the probe.

Tests: [`scripts/test_copilot_acp.mjs`](../scripts/test_copilot_acp.mjs), run with `node --test scripts/test_copilot_acp.mjs`. They start the real launcher against [`scripts/fixtures/fake-copilot.mjs`](../scripts/fixtures/fake-copilot.mjs), which answers the ACP calls and logs every line. Twenty-three tests cover on/off/auto on new and load, the already-off byte-for-byte case, a later turn-on, queued output order, a request that must not split a bb line, each failure path, agent stripping, `--print-args`, stdin close, the environment in any letter case, CRLF framing with chunks split between `\r` and `\n`, a bb write after Copilot exits, and a closed stdout. The fake Copilot runs on Windows too: a `.mjs` `COPILOT_BIN` is started through node.

Rollout: commits `6ca4bdc` (the launcher, tests, docs and skill) and `0c29b73` (the fake-Copilot tests skip on Windows) on `main`. Copilot sessions that are already running keep the old launcher until they restart, which is when they start or resume. Machines pick it up at their next `git pull` of bb-setup: macOS and Linux link `~/.local/bin/copilot-acp` into the repo, and Windows runs the repo file through `copilot-acp.cmd`.

Verification (2026-12-11):

| Check | Result |
|---|---|
| `node --check bb/bin/copilot-acp.mjs`; `--print-args --model claude-opus-5.5-high` | Passed on oracle. Output identical to the output from before the change. |
| `node --test scripts/test_copilot_acp.mjs` on oracle (Linux, Node v26.0.0) | 23 of 23 pass. Against the pre-change launcher, 11 fail, so the tests detect the old behaviour. Against the launcher before `c2365dc`, the closed-stdout and mixed-case cases fail. |
| `node --test scripts/test_copilot_acp.mjs` on the Old AkerBP VM (Windows, after `git pull` to `c2365dc`) | 23 of 23 pass, exit 0. The fake Copilot runs through node there. |
| String ids accepted by Copilot CLI 1.0.124 (Old AkerBP VM, Windows) | Yes. The new launcher, driven with `initialize`, `session/new`, `session/set_config_option` on `allow_all` = `on`, then the same tests: the reply to the set request showed `allow_all=off`, notifications showed `off`, no stderr, and no `copilot-acp/` id reached the driver. The original launcher, same driver, showed `on` in the same position. |
| Fresh session on the VM | Copilot reports `allow_all=off` by default, with values `off`, `auto`, `on`. |
| Resumed session: `session/load` with `allow_all=on` | Not checked with a probe. `session/load` of a probe session that was only configured, in a separate process, returned `Resource not found`. The check uses a live bb thread instead. |
| Test thread asks for approval, VM (`echo hi`) | **Inconclusive.** The CLI has no "Manual" mode; the test used `--permission-mode accept-edits`. `thr_2wek48zx5i` printed `hi` and `bb thread interactions list` showed no interaction, so no approval prompt was raised. The thread was archived. |
| bb.db shows `allow_all=off` for the test thread | **Not usable.** The picker patch (2026-12-11, previous section) removes `allow_all` from the stored session options, so no `allow_all` row exists for the thread (0 events match). The bb.db check in the plan cannot see this option. |
| Resumed bb thread with `allow_all=on` asks for approval, VM | **Not run.** It needs the approval prompt above, which could not be driven from the CLI. |
| Launcher on the VM, string ids | Checked as above, through a driver outside the checkout: the same launcher file, hash-matched to 6ca4bdc. |
| Every host updated | Oracle: the checkout is this repo, so `~/.local/bin/copilot-acp` and `copilot-acp-sopra` run commit `0c29b73`. Old AkerBP VM: at `0c29b73`, clean, shim runs the repo file, `node --test` 23 of 23 pass after `c2365dc`. Its local commit `4d5aa67` (which rewrote `bb/plugins.json` to Linux paths) is kept on branch `backup/4d5aa67-plugins-json`. grok-box: reported connected, but its terminal timed out and a spawn returned "Host is not connected", so it is not updated. MacBook, predator and IAV-P-STD02-1: disconnected, so they pick up the change at their next pull or sync. |
