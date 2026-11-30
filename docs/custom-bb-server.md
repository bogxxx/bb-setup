# Custom bb server build on oracle

The bb server on `oracle` (bogxxx.getbb.app) runs bb built from source instead of the npm release. The build carries fixes that bb has not shipped yet.

| | |
|---|---|
| Running | `app-versions/0.50.1-sidebar-archived-paste-title`, since 2026-11-30 |
| Rollback target | `app-versions/0.50.1-sidebar-archived` (sidebar fix only); `app-versions/0.50.1` is the stock release |
| Base | get-bb/bb `562cbc39` (desktop-nightly-25), package version 0.50.1 |
| Unit | `~/.config/systemd/user/bb-host-daemon-bogxxx-getbb-app-host_gr66cmhrbd.service`; its `ExecStart` names the app version |

The unit runs three things from this build: the server, the web app it serves, and oracle's own host daemon. Other machines keep their npm `bb-app` 0.50.1 host daemon.

## Fixes in the build

- **Sidebar shows all archived threads.** Uncommitted work on branch `fix/sidebar-all-archived-threads` in `~/src/bb-sidebar-archived` on the Mac. It is not upstream.
- **Thread titles from pasted text.** The composer turns a paste of 5000+ characters into a `Pasted text.txt` attachment. A thread started from only that attachment got no title and showed `Thread thr_xxxx`, and `bb thread regenerate-title` returned 409. The server now reads the start of the pasted text for the fallback title, the generated title and title regeneration. Upstream: issue [get-bb/bb#8395](https://github.com/get-bb/bb/issues/8395) and PR [get-bb/bb#8396](https://github.com/get-bb/bb/pull/8396) (commit `048e2c13` on branch `fix/thread-title-from-pasted-text` in the `bohdan-krechko-akerbp/bb` fork). The contributor gate closed the PR. It reopens after a maintainer approves the author in the bb Discord `#contributors` channel. After it reopens, turn on "Allow edits by maintainers".

Once a bb release has both fixes, switch the unit back to the npm release.

## Rebuild

On the Mac. The current build tree is `~/src/bb-deploy-paste-title` (branch `deploy/sidebar-archived-paste-title`, changes uncommitted).

```bash
cd ~/src/bb
git worktree add ~/src/bb-deploy-<name> -b deploy/<name> 562cbc39
cd ~/src/bb-deploy-<name>
git -C ~/src/bb-sidebar-archived diff | git apply
git -C ~/src/bb show 048e2c13 | git apply
npx -y pnpm@9.15.0 install --frozen-lockfile
npx -y pnpm@9.15.0 build
mkdir -p /tmp/bb-deploy-pack
cd packages/bb-app && npm pack --pack-destination /tmp/bb-deploy-pack
```

Use `npm pack`. `pnpm pack` ignores `!**/*.map` in the package's `files` and adds about 9 MB of source maps.

## Copy to oracle

The Mac has no SSH access to oracle. Both are on Tailscale, so serve the tarball from the Mac and fetch it on oracle. `tailscale status` on oracle lists the Mac's address.

```bash
python3 -m http.server 47391 --bind <mac tailscale ip> --directory /tmp/bb-deploy-pack
bb terminal run --machine oracle --cwd /tmp -- bash -lc 'curl -sS -o /tmp/bb-app-<name>.tgz http://<mac tailscale ip>:47391/bb-app-0.50.1.tgz && sha256sum /tmp/bb-app-<name>.tgz'
```

Compare the checksum with `shasum -a 256` on the Mac, then stop the HTTP server.

## Install next to the running version

On oracle. Nothing restarts. Copy the running version, which already has the Linux native modules, and swap in the new `bb-app` package:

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
systemd-run --user --collect --unit=bb-switch-$(date +%s) /bin/bash ~/src/bb-setup/scripts/switch-bb-app-version.sh <name>
cat ~/.bb-machines/bogxxx.getbb.app/bb-app-switch.status
```

Expect `bb` commands to fail for a few seconds while the server and host daemon reconnect. To roll back, run the script again with the previous version name. You can also copy a `.bak-<timestamp>` unit back, then run `systemctl --user daemon-reload` and restart the unit.
