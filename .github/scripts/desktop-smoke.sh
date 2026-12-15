#!/usr/bin/env bash
set -euo pipefail
nyx-browser --disable-gpu > smoke/app.log 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
sleep 15
kill -0 "$pid"
grep -q 'NYX_PROTECTED_RENDERER=shell' smoke/app.log || { cat smoke/app.log; exit 1; }
grep -q 'NYX_PROTECTED_RENDERER=tab' smoke/app.log || { cat smoke/app.log; exit 1; }
import -window root smoke/desktop-window.png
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
