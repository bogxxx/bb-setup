# Custom bb server build on oracle

The bb server on `oracle` (bogxxx.getbb.app) runs `app-versions/0.51.0-custom-d410f427-picker-fix` (package version `0.51.0+d410f427.pickerfix1`).

`app-versions/0.51.0-custom-d410f427-ctx-copilot` is `0.51.0-custom-d410f427-ctx-suffix` plus one picker change: Copilot `-standard` model ids share a context control with the long-window id. The Copilot launcher reads `maxPromptTokens` (the old field was `contextMax`).

| | |
|---|---|
| Running | `app-versions/0.51.0-custom-d410f427-picker-fix` (package version `0.51.0+d410f427.pickerfix1`). |
| Rollback targets | `0.51.0-custom-d410f427-ctx-hold` (previous running build). Then `0.51.0-custom-d410f427-ctx-suffix`, `0.51.0` (stock npm `bb-app` 0.51.0), `0.51.0-custom-d410f427-ctx-meter`, `0.51.0-custom-d410f427-ctx`, `0.51.0-custom-d410f427`. Older: `app-versions/0.50.1+copilot-mcp-warn` (previous live build: 0.50.1 + sidebar fixes + Copilot warning fix; still has acp-cursor), `0.50.1-sidebar-nesting-9`, `0.50.1-sidebar-nesting-8`, `0.50.1` (stock 0.50.1). Switch back with `scripts/switch-bb-app-version.sh <name>`. A pre-switch backup (bb.db copy, plugin DB snapshots, unit file) is in `~/backups/bb-upgrade-0.51.0-20261209T012310Z/`. |
| Base | get-bb/bb tag `desktop-v0.51.0` (`2f766f523f`, package 0.51.0) |
| Source | fork `bogxxx/bb`, branch `custom-0.51.0`, tip `09db9ca14`. On top of `d410f4272`: `8719c3b51` (occupied count is `_meta.totalTokens`, selected window including `[context=]`, no session-start used 0) and `09db9ca14` (`session/set_model` and `session/set_config_option` receive the full `[context=]` id, and a prompt result with no modelId keeps that selected window). The branch also has `6adf5ddee` (sidebar port) and `d410f4272` (Copilot MCP warning fix). The version bump to `0.51.0+d410f427` in `packages/bb-app/package.json` is not committed, as in earlier deploys. The older 0.50.1 line is branch `deploy/sidebar-archived-paste-title` (tip `b9bfefcf`, `bohdan-krechko-akerbp/bb` `main` matches it). |
| Unit | `~/.config/systemd/user/bb-host-daemon-bogxxx-getbb-app-host_gr66cmhrbd.service`; its `ExecStart` names the app version |

## Stock npm 0.51.0 (2026-12-09)

Stock npm `bb-app` 0.51.0 remains in `app-versions/0.51.0` as a rollback. The running build is `0.51.0-custom-d410f427-picker-fix`.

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

0.51.0 has no Cursor provider; `acp-grok` (Grok Build) is its replacement. Installed with the official script from https://x.ai/cli/install.sh: grok 1.0.106 (aarch64) in `~/.grok/`, symlink `~/.local/bin/grok` (already in the bb unit's PATH; no unit edit or restart). Sign in with `grok login --device-code`. The Wispr Flow automation needs `grok mcp login wispr-flow` separately, since Grok does not reuse Cursor's MCP token. Do not run `cursor-agent update --channel grok`: it would replace the cursor-agent and agent binaries. Old Wispr settings (acp-cursor, grok-4.7, high) and the restore command are in /workspace/bb-setup/RUNBOOK.md on the CTO box.

## Cursor → Grok Build migration (2026-12-09, later)

- `grok` 1.0.106 installed with the official installer on MacBook (`~/.grok`, links in `~/.local/bin`; the installer re-pointed `~/.local/bin/agent` to grok, `cursor-agent` is unchanged) and on Old AkerBP VM (Windows, `%USERPROFILE%\.grok\bin`). Both signed in with `grok login --device-auth`. predator, grok-box and IAV-P-STD02-1 were offline: install and sign in when they reconnect (see the onboard-bb-machine skill, "Grok Build").
- role-picker 0.1.20 maps the Cursor chains to `acp-grok`: explore and contribute on `grok-4.7` xhigh with the cantrip files; plan on Antigravity Neon (mode=plan), then Grok xhigh; review on Antigravity Neon, then Copilot Sol, then Grok xhigh. The Claude review chain's last step is Grok instead of Cursor.
- oracle: `grok mcp add wispr-flow https://api.wisprflow.ai/connect/mcp` (user scope, `~/.grok/config.toml`), then `grok mcp login wispr-flow`. The login redirects to a random `127.0.0.1:<port>/callback` on oracle; finish it by curling the browser's final redirect URL there.
- Automation `auto_kxzgslkdljk` (Wispr Flow Meetings Sync) moved to `acp-grok` / `grok-4.7` / high, environment `env_qtqi8a43rn` kept; its prompt names `grok mcp login wispr-flow`. Note that `bb automation update --provider/--model/--prompt` resets the environment to project-default, so pass `--environment` again afterwards.

## Model picker hover & cache fix (2026-12-11)

`app-versions/0.51.0-custom-d410f427-picker-fix` is the running build. Its package version is `0.51.0+d410f427.pickerfix1`. Roll back with `scripts/switch-bb-app-version.sh 0.51.0-custom-d410f427-ctx-hold`.

- Removed `onMouseEnter` / `onHighlight` from `ModelReasoningMenu` and `plugin-frontend`, so hovering another model row does not become the selection when a Context or Reasoning control is clicked.
- Keyed `ctxHold` on `provider`, `preview`, and `model`, so a provider-tab preview shows that provider's Context and Reasoning.
- Transitively cache-busted all 154 active chunks and `index.html` to `-pickerfix1.js`.
- Bumped `package.json` to `0.51.0+d410f427.pickerfix1` so open clients auto-reload.
- Verified end-to-end in headless Chromium against `http://127.0.0.1:38886` on the New thread composer: one `Grok 4.7` row (not separate 256K and 500K rows), Context `256K` / `500K`, and Reasoning `Low` / `Medium` / `High` / `Extra High`. Hovering `GPT-6.2 Sol` and then clicking Reasoning or Context left the model on `Grok 4.7`. The Claude Code tab previewed Claude models and reasoning (`Ultracode`, `Max`) with no Grok context hold. The session loaded 63 `/assets/*.js` responses, all HTTP 200, including `index-BRkjJoIX-pickerfix1.js`, `plugin-frontend-B5xhfT08-pickerfix1.js`, and `ModelReasoningMenu-Dz4O8e4N-pickerfix1.js`. No request used `-ctxradio`, `-ctxcopilot`, `-ctxhold`, or `-ctxclick`. No page errors.
