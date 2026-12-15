#!/usr/bin/env bash
set -euo pipefail
binary=${1:-nyx-browser}
log=${2:-smoke/app}
"$binary" --disable-gpu --user-data-dir="$(mktemp -d)" > "$log.log" 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
sleep 15
kill -0 "$pid" || { cat "$log.log"; exit 1; }
if grep -q 'ERR_FILE_NOT_FOUND' "$log.log"; then cat "$log.log"; exit 1; fi
grep -q 'NYX_TOOLBAR_READY=ok' "$log.log" || { cat "$log.log"; exit 1; }
grep -q 'NYX_PROTECTED_RENDERER=shell' "$log.log" || { cat "$log.log"; exit 1; }
grep -q 'NYX_PROTECTED_RENDERER=tab' "$log.log" || { cat "$log.log"; exit 1; }
import -window root "$log.png"
count=0
for renderer in $(pgrep -x nyx-browser); do
  cmd="/proc/$renderer/cmdline"
  grep -qa -- '--type=renderer' "$cmd" || continue
  if grep -qa -- '--no-sandbox' "$cmd"; then exit 1; fi
  status="/proc/$renderer/status"
  grep -E '^(NoNewPrivs|Seccomp|NSpid):' "$status"
  grep -Eq '^NoNewPrivs:[[:space:]]+1$' "$status"
  grep -Eq '^Seccomp:[[:space:]]+2$' "$status"
  count=$((count + 1))
done
test "$count" -ge 2
echo DESKTOP_APP_RUNNING=ok
