#!/usr/bin/env bash
# Lightweight read-only daily storage & rollback audit for Care production host.
# Strictly read-only: never modifies containers, images, databases, backups, or logs.
set -euo pipefail

WARN_PCT="${CARE_DISK_WARN_PCT:-80}"
CRIT_PCT="${CARE_DISK_CRIT_PCT:-90}"
EMERG_PCT="${CARE_DISK_EMERG_PCT:-95}"
APP_DIR="${CARE_APP_DIR:-/root/care-app}"

read -r _ total_kb used_kb avail_kb pct_raw _ < <(df -Pk / | awk 'NR==2')
used_pct="${pct_raw%\%}"
severity="ok"
if (( used_pct >= EMERG_PCT )); then
  severity="emergency"
elif (( used_pct >= CRIT_PCT )); then
  severity="critical"
elif (( used_pct >= WARN_PCT )); then
  severity="warning"
fi

journal_usage=$(journalctl --disk-usage 2>/dev/null | tr '\n' ' ' | sed 's/  */ /g' | sed 's/ $//')
release_sha=$(cat "$APP_DIR/.care-release" 2>/dev/null | tr -d '[:space:]' || echo "unknown")
active_img=$(docker inspect -f '{{.Image}}' care-web-app 2>/dev/null || echo "unknown")
care_img_count=$(docker image ls --no-trunc -q 'care-web' 2>/dev/null | sort -u | wc -l | tr -d ' ')
dangling_count=$(docker image ls --filter dangling=true --no-trunc -q 2>/dev/null | wc -l | tr -d ' ')

printf 'care-storage-audit timestamp=%s severity=%s used_pct=%s used_kb=%s avail_kb=%s total_kb=%s release_sha=%s active_img=%s care_web_images=%s dangling_images=%s journal="%s"\n' \
  "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  "$severity" \
  "$used_pct" \
  "$used_kb" \
  "$avail_kb" \
  "$total_kb" \
  "$release_sha" \
  "$active_img" \
  "$care_img_count" \
  "$dangling_count" \
  "$journal_usage"

if (( used_pct >= CRIT_PCT )); then
  echo "ALERT: Care host root disk usage is ${used_pct}% (${severity}). Run manual dry-run/cleanup per docs/SERVER_MAINTENANCE.md." >&2
fi
