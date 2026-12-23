#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d /tmp/care-tests.XXXXXXXX)
trap 'rm -rf "$work"' EXIT
export DATABASE_URL="file:$work/test.db" CARE_UPLOAD_DIR="$work/uploads" JWT_SECRET="$(openssl rand -hex 32)" NODE_ENV=test
export PATH="$PWD/node_modules/.bin:$PATH"
export CARE_BANK_KEY="$(openssl rand -hex 32)"
prisma db push --skip-generate
for suite in tests/clinical-flow.ts tests/activity.ts tests/verify.ts tests/timers.ts tests/v201-dvt.ts tests/v210-dvt.ts tests/v220-medical-docs.ts tests/v221-hardening.ts tests/photos.ts tests/forms.ts tests/meals.ts tests/security.ts tests/*232.ts tests/card-notes.ts tests/undo-integrity.ts tests/v233-phase-a.ts tests/performance.ts tests/hr25*.ts; do
  export DATABASE_URL="file:$work/$(basename "$suite").db"
  cp "$work/test.db" "${DATABASE_URL#file:}"
  if [[ "$suite" == tests/verify.ts ]]; then node --import tsx scripts/seed_demo_data.ts; fi
  node --import tsx "$suite"
done
python3 -B tests/portable.py
python3 -B tests/version_migration.py
