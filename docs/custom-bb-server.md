# Custom bb server build on oracle

The bb server on `oracle` (bogxxx.getbb.app) runs bb built from source instead of the npm release. The build carries fixes that bb has not shipped yet.

| | |
|---|---|
| Running | `app-versions/0.50.1-sidebar-nesting-9`, package version `0.50.1+b9bfefcf`, live since 2026-12-07 |
| Rollback targets | `app-versions/0.50.1-sidebar-nesting-8` (same fixes, except that archiving a snoozed parent briefly flashes the sidebar to loading); `app-versions/0.50.1` is the stock release |
| Base | get-bb/bb `562cbc39` (desktop-nightly-25), package version 0.50.1 |
| Source | fork `bohdan-krechko-akerbp/bb`, branch `deploy/sidebar-archived-paste-title`, tip `b9bfefcf`. Fork `main` matches it (merge `b0415172`, PR #5). |
| Unit | `~/.config/systemd/user/bb-host-daemon-bogxxx-getbb-app-host_gr66cmhrbd.service`; its `ExecStart` names the app version |

The unit runs three things from this build: the server, the web app it serves, and oracle's own host daemon. Other machines keep their npm `bb-app` 0.50.1 host daemon.

All other build dirs were deleted on 2026-12-07. The server reports that 0.51.0 is available. Updating to stock bb drops every fix below until the build is redeployed from the fork.

## Fixes in the build

Fork PRs #1 to #4 in `bohdan-krechko-akerbp/bb`:

- **#1 Archived children.** Archived children nest under their parents. All archived threads load (no cap). Hidden parents load as anchor rows.
- **#2 Order and forks.** Archived rows sort by `archivedAt`, newest first. Forks nest under their source (`originKind` fork plus `sourceThreadId`). Unread grouping no longer hoists archived rows.
- **#3 Snoozed trees.** With Archived on, a snoozed parent (Superhuman "Snooze Old Threads") shows its whole hidden live subtree, rendered once with no pop-in.
- **#4 Hidden-row marker.** Hidden but not archived rows show a closed-eye "Hidden, not archived" marker and keep the Archive button. A refetch no longer drops the sidebar to the skeleton or scrolls it to the top.
- **Thread titles from pasted text.** The composer turns a paste of 5000+ characters into a `Pasted text.txt` attachment. A thread started from only that attachment got no title and showed `Thread thr_xxxx`, and `bb thread regenerate-title` returned 409. The server now reads the start of the pasted text for the fallback title, the generated title and title regeneration. Upstream: issue [get-bb/bb#8395](https://github.com/get-bb/bb/issues/8395) and PR [get-bb/bb#8396](https://github.com/get-bb/bb/pull/8396) (commit `048e2c13` on branch `fix/thread-title-from-pasted-text` in the `bohdan-krechko-akerbp/bb` fork). The contributor gate closed the PR. It reopens after a maintainer approves the author in the bb Discord `#contributors` channel. After it reopens, turn on "Allow edits by maintainers".

Once a bb release has all of these fixes, switch the unit back to the npm release.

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
