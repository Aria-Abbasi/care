# Internal HR

## 2.5.0
Open /hr from either navigation. ADMIN selects an active Care account once. Other roles read their own profile. GET /api/hr accepts an id (personnel ID), optional for employees. POST accepts same-origin forms with action and personId. Configure CARE_PUBLIC_ORIGIN to the exact external origin behind a proxy. Dates use Gregorian ISO days with Tehran as today. Termination takes effect immediately and permits recording a past date. Employment events and actor IDs survive deactivation.

Provision CARE_BANK_KEY with 32 random bytes encoded as 64 hex digits from a secret manager. Keep it separate from JWT and backups. Escrow it securely for recovery. Missing or wrong keys prevent opening bank records. Rotation requires re-encrypting existing rows before switching keys. AES-256-GCM binds each payload to personnel and account IDs, with fresh 12-byte IV and 16-byte tag. Bank names and ordering remain visible. Highest unique priority is the single default. Use TLS and disable request body logging.

The existing migrate_v2.py applies prisma/hr SQL in order within its backup-first transaction. Keep these files together. Audit on a disposable copy only. npm test creates synthetic databases and keys. Run npm run build with an isolated DATABASE_URL.

## 2.5.1
Employees submit leave, advance or loan for themselves. Managers select each profile to review requests and add notes. Approval leaves the paid total unchanged. Post whole Iranian rials with a stable, globally unique receipt reference for each payment. Advance and loan disbursements require the matching approved request. Bonus and other entries stand alone. Confirmed entries are append-only. Reverse a whole transaction once with a new reference and reason in the title, then post any replacement. Administrators can settle outstanding payments after termination. See tests/hr251.ts for form payloads. JSON encodes money as decimal strings.
