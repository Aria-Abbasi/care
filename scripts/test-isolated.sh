#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d /tmp/care-tests.XXXXXXXX)
trap 'rm -rf "$work"' EXIT
export DATABASE_URL="file:$work/test.db" CARE_UPLOAD_DIR="$work/uploads" JWT_SECRET="$(openssl rand -hex 32)" NODE_ENV=test
# Middleware fixtures exercise the request origin at localhost:3000.
unset CARE_PUBLIC_ORIGIN CARE_TRUST_PROXY
export PATH="$PWD/node_modules/.bin:$PATH"
export CARE_BANK_KEY="$(openssl rand -hex 32)"
prisma db push --skip-generate
# Exercise the additive SQL against a pre-HR Care schema, including SQLite triggers.
sed '/^model Personnel {/,$d; /personnel Personnel?/d' prisma/schema.prisma > "$work/clinical.prisma"
DATABASE_URL="file:$work/clinical.db" prisma db push --schema "$work/clinical.prisma" --skip-generate
python3 -B scripts/migrate_v2.py "$work/clinical.db"
for suite in tests/clinical-flow.ts tests/activity.ts tests/verify.ts tests/timers.ts tests/v201-dvt.ts tests/v210-dvt.ts tests/v220-medical-docs.ts tests/v221-hardening.ts tests/photos.ts tests/forms.ts tests/meals.ts tests/security.ts tests/*232.ts tests/card-notes.ts tests/undo-integrity.ts tests/v233-phase-a.ts tests/performance.ts tests/hr25*.ts tests/systemHealth256.ts tests/backupApi257.ts tests/v258-release.ts; do
  export DATABASE_URL="file:$work/$(basename "$suite").db"
  if [[ "$suite" == tests/hr25* ]]; then source_db=clinical; else source_db=test; fi
  cp "$work/$source_db.db" "${DATABASE_URL#file:}"
  if [[ "$suite" == tests/verify.ts ]]; then node --import tsx scripts/seed_demo_data.ts; fi
  node --import tsx "$suite"
done
python3 -B tests/hrBackup.py "$work/hr252.ts.db"
python3 -B tests/portable.py
python3 -B tests/selfContainedBackup257.py "$work/test.db"
python3 -B tests/version_migration.py
python3 -B tests/hrRollback.py
python3 -B tests/maintenanceStorage.py
python3 -B tests/hostMetricsCollector.py
