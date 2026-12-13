#!/bin/bash
# Point the bb systemd unit on a Linux server at another app-versions/<name> build,
# restart it, and roll back to the previous unit if the server does not listen.
# Run it outside the bb unit, or the restart kills it:
#   systemd-run --user --collect --unit=bb-switch-$(date +%s) /bin/bash switch-bb-app-version.sh <name>
set -u
# ss is in /usr/sbin on Oracle Linux; a caller with a short PATH must not make the
# listen check fail (on 2026-12-13 that rolled 0.52.0 back onto a migrated bb.db).
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/home/linuxbrew/.linuxbrew/bin:$HOME/.local/bin:${PATH:-}"
VERSION="${1:?usage: switch-bb-app-version.sh <app-versions dir name>}"
DATA="${BB_DATA_DIR:-$HOME/.bb-machines/bogxxx.getbb.app}"
UNIT="${BB_UNIT:-bb-host-daemon-bogxxx-getbb-app-host_gr66cmhrbd.service}"
UNIT_PATH="$HOME/.config/systemd/user/$UNIT"
PORT="${BB_SERVER_PORT:-38886}"
STATUS="$DATA/bb-app-switch.status"
NEW_JS="$DATA/app-versions/$VERSION/node_modules/bb-app/dist/bb-app.js"

note() { echo "$(date -u +%FT%TZ) $1" >> "$STATUS"; }
listening() {
  curl -s --max-time 2 -o /dev/null "http://127.0.0.1:$PORT/api/v1/system/version" && return 0
  ss -ltn 2>/dev/null | grep -q "127.0.0.1:$PORT "
}
restart_and_wait() {
  systemctl --user daemon-reload
  systemctl --user restart "$UNIT"
  for _ in $(seq 1 120); do
    sleep 0.5
    if listening; then return 0; fi
  done
  return 1
}

if [ ! -f "$NEW_JS" ]; then
  echo "missing $NEW_JS" >&2
  exit 1
fi
CURRENT_JS=$(sed -n 's/^ExecStart="[^"]*" "\([^"]*\)".*/\1/p' "$UNIT_PATH")
if [ -z "$CURRENT_JS" ]; then
  echo "cannot read the app entry from $UNIT_PATH" >&2
  exit 1
fi
BAK="$UNIT_PATH.bak-$(date +%Y%m%d%H%M%S)"
cp "$UNIT_PATH" "$BAK"
: > "$STATUS"
note "switch $CURRENT_JS -> $NEW_JS (unit backup $BAK)"
sed -i "s#\"$CURRENT_JS\"#\"$NEW_JS\"#" "$UNIT_PATH"
if restart_and_wait; then
  note "listening on $VERSION"
  exit 0
fi
note "not listening, rolling back (if the new version migrated bb.db, the old version may not start: restore bb.db from the pre-switch backup)"
cp "$BAK" "$UNIT_PATH"
if restart_and_wait; then
  note "rolled back, listening"
  exit 2
fi
note "rollback failed"
exit 3
