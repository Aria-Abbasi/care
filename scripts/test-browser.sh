#!/usr/bin/env bash
# Run after npm run build. Requires playwright-core and its Chromium binary.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d /tmp/care-browser.XXXXXXXX)
trap 'if [[ -n "${pid:-}" ]]; then kill "$pid" 2>/dev/null || true; fi; rm -rf "$work"' EXIT
export DATABASE_URL="file:$work/test.db" CARE_UPLOAD_DIR="$work/uploads" JWT_SECRET="$(openssl rand -hex 32)" CARE_BANK_KEY="$(openssl rand -hex 32)"
export CARE_PUBLIC_ORIGIN=http://127.0.0.1:3719
mkdir -m 700 "$CARE_UPLOAD_DIR"
export QA_SHOTS=$(mktemp -d /tmp/care-screenshots.XXXXXXXX)
echo "Synthetic screenshots in $QA_SHOTS"
node_modules/.bin/prisma db push --skip-generate
python3 -B scripts/migrate_v2.py "$work/test.db" --backup-dir "$work/bak"
node node_modules/next/dist/bin/next start -H 127.0.0.1 -p 3719 &
pid=$!
for i in {1..60}; do
  kill -0 "$pid"
  if curl -fs http://127.0.0.1:3719/api/health >/dev/null; then ready=1; break; fi
  sleep 0.5
done
[[ "${ready:-}" == 1 ]] || exit 1
kill -0 "$pid"
node --import tsx tests/browser.cjs
