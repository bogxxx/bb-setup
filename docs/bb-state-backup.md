# bb server state backup

The bb server keeps its state in its data dir on the oracle host, `/home/opc/.bb-machines/bogxxx.getbb.app`. That state is not in GitHub. `scripts/bb-state-backup.sh` copies it once a night to `/home/opc/backups/bb-state`.

## What is backed up

| Item | Where in the data dir | Form in the backup |
|---|---|---|
| Main database (threads, environments, hosts, settings) | `bb.db` | `bb.db.zst` |
| Plugin databases | `plugins/<name>/*.db`, for example `plugins/memory/data.db` | `plugins/<name>/<file>.db.zst` |
| Server config | `config.json` | `secrets/config.json` |
| Account and secret files | `auth.json`, `auth-secret` | `secrets/auth.json`, `secrets/auth-secret` |
| Checksums and versions | | `MANIFEST.txt` (sha256 of each file, bb version, sqlite version) |

Thread storage (`thread-storage/`), worktrees and plugin caches are not backed up.

Each database is copied with `VACUUM INTO`, which gives one consistent snapshot while bb keeps writing. If that fails, the script falls back to the sqlite `.backup` command. Every copy must pass `PRAGMA integrity_check` and print `ok`, or the run stops and the partial folder is renamed to `.failed-<date>-<time>`.

**The backup holds secrets in plain form.** `auth.json` and `auth-secret` are unencrypted. The folder and its files are mode 700 and 600. The backups are on the same disk as the server, so losing the host loses the backups too. Do not copy them into git, and do not copy them off the host without a decision to do so.

## Schedule and retention

- Cron on oracle runs the script at 03:30 every day: `30 3 * * * /home/opc/bin/bb-state-backup.sh # bb-state-backup.sh`. `~/bin/bb-state-backup.sh` links to `scripts/bb-state-backup.sh` in this repo, which oracle pulls.
- Folders are named `YYYY-MM-DD`. The newest 14 are kept; older ones are removed. Folders with other names (`.failed-*`, `.tmp-*`) are never removed by the script.
- Log: `~/.local/state/bb-state-backup.log` on oracle. A failure is only logged; no alert is sent.
- Run `bb-state-backup.sh --prune-only` to apply retention without copying.
- The script takes `/tmp/bb-state-backup.lock`, so overlapping runs skip.

Overrides for testing: `BB_DATA_DIR`, `BB_BACKUP_ROOT`, `BB_BACKUP_KEEP`, `BB_BACKUP_LOG`.

## Restore

Restore from an SSH session or with `systemd-run --user`, not from a bb terminal. The restart stops the host daemon, and that stops any bb terminal session that is running.

The unit is `bb-host-daemon-bogxxx-getbb-app-host_gr66cmhrbd.service` (see `docs/custom-bb-server.md`). `D` below is the data dir, and `B` is the backup folder to restore, for example `/home/opc/backups/bb-state/2026-12-07`.

1. Stop the server: `systemctl --user stop bb-host-daemon-bogxxx-getbb-app-host_gr66cmhrbd.service`.
2. Keep the current files of every database you restore, and their WAL and shared-memory files. For `bb.db`: `ts=$(date +%Y%m%d%H%M%S); for f in bb.db bb.db-wal bb.db-shm; do [ -e "$D/$f" ] && mv "$D/$f" "$D/$f.pre-restore-$ts"; done`. For a plugin database, do the same with its own name: `P="$D/plugins/<name>/<file>.db"; for f in "$P" "$P-wal" "$P-shm"; do [ -e "$f" ] && mv "$f" "$f.pre-restore-$ts"; done`. A `-wal` file left next to a restored database is replayed into it on open, so it must be moved aside even when it looks stale.
3. Decompress the database: `zstd -d "$B/bb.db.zst" -o "$D/bb.db"`. For a plugin database, do the same with `"$B/plugins/<name>/<file>.db.zst"` as the input and `"$P"` (from step 2) as the output.
4. `chmod 600 "$D/bb.db"`.
5. Check it: `sqlite3 "$D/bb.db" "PRAGMA integrity_check"` must print `ok`.
6. Start the server: `systemctl --user start bb-host-daemon-bogxxx-getbb-app-host_gr66cmhrbd.service`.
7. Confirm from a shell: `bb status`.

Restore the `secrets/` files only when the data dir itself is lost. Copy them back with `cp -p`, and check that they are mode 600.

To check a backup without restoring it, decompress a copy into a temp folder and run `PRAGMA integrity_check` on it. Delete the temp folder afterwards.
