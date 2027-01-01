#!/usr/bin/env bash
# Open Home, Explore, then Search on the Android preview connected to Metro.
# This reloads the JS runtime. It never clears app data or sends a key event.
set -euo pipefail
adb_cmd=("${ADB:-adb}")
if [[ -n "${ADB_SERIAL:-}" ]]; then adb_cmd+=(-s "$ADB_SERIAL"); fi
app=org.mention.app.preview

preview_pid() {
  "${adb_cmd[@]}" shell dumpsys activity activities |
    grep -F topResumedActivity | grep -F "$app/.MainActivity" >/dev/null || return 1
  "${adb_cmd[@]}" shell pidof "$app" | tr -d '\r'
}

stack() {
  "${adb_cmd[@]}" shell dumpsys activity "$app/.MainActivity" |
    awk '/^ +StackScreenFragment\{.*id=0x/ { print $1 }' | sort -u
}

pid=$(preview_pid) || { echo 'Bring the debug preview to the foreground.' >&2; exit 1; }
before=$(stack)
if [[ -z "$pid" || $(awk 'NF { n++ } END { print n+0 }' <<<"$before") != 3 ]]; then
  echo 'Start on Search pushed from Explore with Home underneath.' >&2
  exit 1
fi
"${adb_cmd[@]}" shell am broadcast -p "$app" -a "$app.RELOAD_APP_ACTION" >/dev/null
previous=""
deadline=$((SECONDS + 45))
while ((SECONDS < deadline)); do
  sleep 0.5
  [[ "$(preview_pid)" == "$pid" ]] || { echo 'Preview closed or restarted.' >&2; exit 1; }
  after=$(stack)
  # The new stack can pass through one screen while it is still mounting.
  if [[ -n "$after" && "$after" == "$previous" && "$after" != *$'\n'* ]] &&
    ! grep -Fxq "$after" <<<"$before"; then
    echo 'Reload left one new root screen in the same process.'
    exit 0
  fi
  previous="$after"
done
echo 'Reload failed to replace the previous Android stack.' >&2
exit 1
