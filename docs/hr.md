# Internal HR

## 2.5.0
Open /hr from either navigation. ADMIN selects an active Care account once. Other roles read their own profile. GET /api/hr accepts an id (personnel ID), optional for employees. POST accepts same-origin forms with action and personId. Configure CARE_PUBLIC_ORIGIN to the exact external origin behind a proxy. Dates use Gregorian ISO days with Tehran as today. Termination takes effect immediately and permits recording a past date. Employment events and actor IDs survive deactivation.

Provision CARE_BANK_KEY with 32 random bytes encoded as 64 hex digits from a secret manager. Keep it separate from JWT and backups. Escrow it securely for recovery. Missing or wrong keys prevent opening bank records. Rotation requires re-encrypting existing rows before switching keys. AES-256-GCM binds each payload to personnel and account IDs, with fresh 12-byte IV and 16-byte tag. Bank names and ordering remain visible. Highest unique priority is the single default. Use TLS and disable request body logging.

The existing migrate_v2.py applies prisma/hr SQL in order within its backup-first transaction. Keep these files together. Audit on a disposable copy only. npm test creates synthetic databases and keys. Run npm run build with an isolated DATABASE_URL.

## 2.5.1
Employees submit leave, advance or loan for themselves. Managers select each profile to review requests and add notes. Approval leaves the paid total unchanged. Post whole Iranian rials with a stable, globally unique receipt reference for each payment. Advance and loan disbursements require the matching approved request. Bonus and other entries stand alone. Confirmed entries are append-only. Reverse a whole transaction once with a new reference and reason in the title, then post any replacement. Administrators can settle outstanding payments after termination. See tests/hr251.ts for form payloads. JSON encodes money as decimal strings.

## 2.5.2
ADMIN appends a salary configuration with a unique effective day per employee. A period is a Gregorian calendar month. The latest configuration effective by month-end applies to the whole month, with no proration, statutory calculations or inferred taxes. Gross is base plus allowances, configured bonus and other earnings. Standalone bonus and other payments are separate cash transactions and are not added to payroll. Avoid entering the same benefit twice.

Net subtracts configured deductions, outstanding advances and up to one requested installment per disbursed loan. Recovery starts in the disbursement month. Negative net is refused. Finalize periods chronologically for predictable allocations. Finalization reserves recoveries, including before salary payment. Reversals that would underfund recoveries are rejected. Corrections to settled periods require a separately documented compensating entry. There is no automated retroactive recalculation.

Draft, review, finalize, then record actual payment date and location. Recalculate a draft or reviewed record if amounts changed before finalization. The server rechecks totals on each transition. A finalized snapshot stores Persian lines including identity, month and all amounts. Only the payment status, date and location are supplied separately from the locked payroll row. The existing browser renderer produces printable rasterized A4 PDFs locally. No delivery service is involved.

## Independent audit
Run from the release checkout with Node 22 or newer, Python 3 with cryptography and Care's locked dependencies. Use a disposable environment without production secrets. The browser suite also needs playwright-core with matching Chromium.
```sh
work=$(mktemp -d)
export DATABASE_URL="file:$work/audit.db" CARE_UPLOAD_DIR="$work/uploads"
export JWT_SECRET="$(openssl rand -hex 32)" CARE_BANK_KEY="$(openssl rand -hex 32)"
export CARE_PUBLIC_ORIGIN=http://127.0.0.1:3719
npm test
npm run build
# Use full Chromium for the fake camera if the headless shell lacks media support.
export CHROMIUM_PATH="$(node -p "require(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core').chromium.executablePath()")"
bash scripts/test-browser.sh
git diff --check bd3f628 HEAD
```
The isolated suite creates a pre-HR database, migrates it and runs tests/hr250.ts through tests/hr252.ts on independent copies. tests/hrBackup.py reruns the migrator, probes append-only triggers, restores a portable encrypted archive and compares rows. Prisma db push alone omits SQL triggers. For manual review inspect prisma/hr in release order and trace /api/hr through getUserFromRequest, profile and change. Inspect HrAudit for actor, action, target and time. Bank account reads are not individually logged. The database stores actor IDs and no decrypted banking payload in audits. No separate finance role exists.
