#!/usr/bin/env bash
# Nightly copy of the bb server's state, run on the host that runs the server (oracle).
#
#   bb-state-backup.sh               # back up now, then apply retention
#   bb-state-backup.sh --prune-only  # apply retention only
#
# Copies bb.db and every plugin database with VACUUM INTO (one consistent snapshot, safe
# while bb writes), checks each copy with integrity_check, compresses it with zstd, and
# copies config.json, auth.json and auth-secret unencrypted at mode 600. Backups stay on
# the host and are never committed. Nothing logs a secret's value.
#
# Environment overrides: BB_DATA_DIR, BB_BACKUP_ROOT, BB_BACKUP_KEEP, BB_BACKUP_LOG.
set -euo pipefail
umask 077
export PATH="/home/linuxbrew/.linuxbrew/bin:/home/linuxbrew/.linuxbrew/sbin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"

DATA_DIR="${BB_DATA_DIR:-/home/opc/.bb-machines/bogxxx.getbb.app}"
ROOT="${BB_BACKUP_ROOT:-/home/opc/backups/bb-state}"
KEEP="${BB_BACKUP_KEEP:-14}"
LOG="${BB_BACKUP_LOG:-$HOME/.local/state/bb-state-backup.log}"
STAMP="$(date +%F)"

mkdir -p "$(dirname "$LOG")" "$ROOT"
log() { printf '%s %s\n' "$(date -u +'%Y-%m-%dT%H:%M:%SZ')" "$*" | tee -a "$LOG"; }
fail() { log "error: $*"; exit 1; }

prune() {
  # Only folders named like a date are retention candidates; .failed-* and .tmp-* are never touched.
  local old
  old="$(find "$ROOT" -mindepth 1 -maxdepth 1 -type d -name '20??-??-??' -printf '%f\n' | sort | head -n "-$KEEP")"
  while read -r name; do
    [ -n "$name" ] || continue
    rm -rf -- "${ROOT:?}/$name"
    log "prune: removed $name"
  done <<< "$old"
}

if [ "${1:-}" = "--prune-only" ]; then
  prune
  exit 0
fi

exec 9>/tmp/bb-state-backup.lock
flock -n 9 || { log "skip: already running"; exit 0; }

[ -f "$DATA_DIR/bb.db" ] || fail "bb.db not found in $DATA_DIR"
for f in config.json auth.json auth-secret; do
  [ -f "$DATA_DIR/$f" ] || fail "$f not found in $DATA_DIR"
done

# Free space must cover the copy of bb.db twice: once as the snapshot, once while compressing.
need=$(( $(stat -c %s "$DATA_DIR/bb.db") * 2 ))
free=$(df -P -B1 "$ROOT" | awk 'NR==2 {print $4}')
[ "$free" -ge "$need" ] || fail "not enough free space in $ROOT (free=$free need=$need)"

TMP="$ROOT/.tmp-$STAMP-$$"
FINAL="$ROOT/$STAMP"
rm -rf "$TMP"
mkdir -m 700 "$TMP"

snapshot() {
  local src="$1" dst="$2"
  mkdir -p "$(dirname "$dst")"
  if ! sqlite3 -readonly "$src" ".timeout 15000" "VACUUM INTO '$dst'" 2>>"$LOG"; then
    log "warn: VACUUM INTO failed for ${src#"$DATA_DIR"/}, falling back to .backup"
    rm -f "$dst"
    sqlite3 -readonly "$src" ".timeout 15000" ".backup '$dst'" 2>>"$LOG" || return 1
  fi
  local check
  check="$(sqlite3 "$dst" "PRAGMA integrity_check")"
  [ "$check" = "ok" ] || { log "error: integrity_check on ${dst#"$TMP"/} printed: $check"; return 1; }
  zstd -q -f --rm "$dst"
}

log "backup: start (data dir $DATA_DIR)"
snapshot "$DATA_DIR/bb.db" "$TMP/bb.db" || { mv "$TMP" "$ROOT/.failed-$STAMP-$(date +%H%M%S)"; fail "bb.db snapshot failed"; }

# Plugin databases: plugins/<name>/data.db and any other plugins/<name>/*.db, never WAL or SHM files.
while IFS= read -r src; do
  rel="${src#"$DATA_DIR"/}"
  snapshot "$src" "$TMP/$rel" || { mv "$TMP" "$ROOT/.failed-$STAMP-$(date +%H%M%S)"; fail "$rel snapshot failed"; }
  log "backup: $rel"
done < <(find "$DATA_DIR/plugins" -mindepth 2 -maxdepth 2 -type f -name '*.db' ! -name '*-wal' ! -name '*-shm' | sort)

mkdir -m 700 "$TMP/secrets"
for f in config.json auth.json auth-secret; do
  cp -p "$DATA_DIR/$f" "$TMP/secrets/$f"
  chmod 600 "$TMP/secrets/$f"
done
log "backup: secrets copied (config.json, auth.json, auth-secret; values not logged)"

bb_version="$(bb --version 2>/dev/null | head -n 1 || true)"
{
  echo "created_utc: $(date -u +'%Y-%m-%dT%H:%M:%SZ')"
  echo "data_dir: $DATA_DIR"
  echo "bb_version: ${bb_version:-unavailable}"
  echo "sqlite_version: $(sqlite3 --version | awk '{print $1}')"
  echo
  (cd "$TMP" && find . -type f ! -name MANIFEST.txt -print0 | sort -z | xargs -0 sha256sum)
} > "$TMP/MANIFEST.txt"

find "$TMP" -type d -exec chmod 700 {} +
find "$TMP" -type f -exec chmod 600 {} +

rm -rf "$FINAL"
mv "$TMP" "$FINAL"
log "backup: ok $FINAL ($(du -sh "$FINAL" | awk '{print $1}'))"

prune
