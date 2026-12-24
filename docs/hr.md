# Internal HR & Payroll

## Scope & Access Control
- Internal Care accounts only (`ADMIN` and `NURSE`). No external employees or standalone payroll recipients.
- One `Personnel` profile per Care `User`. `VIEWER` accounts are strictly denied HR access (`/hr` and `/api/hr` return redirect/403).
- All `ADMIN` users manage personnel, daily salary rates, bank accounts, payments, adjustments, requests, payroll and settlements.
- Employees (`NURSE`) access only their own profile, requests, request statuses, advance availability, loan balances and finalized/paid personal payslips.
- Non-admin responses never contain bank account data.

## 2.5.3 — Core Corrections, Toman, Jalali, Daily Salary, Banking Privacy & Idempotency
- **Monetary unit (Toman / Rial):** All HR inputs and outputs are in Iranian Toman (`تومان`) with Persian/Arabic/ASCII digit normalization and Persian grouping (`٬`). Storage remains integer Iranian Rial (`BigInt`, `1 تومان = 10 ریال`) via `src/lib/hrMoney.ts`. Zero floating-point arithmetic is used; legacy non-divisible Rial rows preserve their exact Rial remainder when displayed.
- **Jalali calendar (`Asia/Tehran`):** Payroll periods use canonical Jalali months (`jYYYY-jMM`, e.g. `1404-01`, `1403-12`) with exact 29/30/31-day bounds (leap years and year transitions via `src/lib/hrCalendar.ts`). Internal day dates remain canonical Gregorian ISO (`YYYY-MM-DD`). Never uses fabricated `month + "-31"`.
- **Daily salary rates:** Append-only, effective-dated `DailySalaryRate` records replace fixed monthly salary configs. Each eligible payable day uses the rate effective on that day; mid-month changes affect only applicable days. Legacy `SalaryConfig` rows are preserved untouched and explicitly classified as `LEGACY_MONTHLY` without automatic conversion.
- **Actual payable days & leave:** Payable days equal inclusive calendar days inside `[start, terminated]` minus unique `APPROVED` unpaid leave days (weekends/holidays are not inferred as unpaid). Overlapping pending/approved leave and leave outside employment dates are rejected. Leave overlapping finalized/paid payroll is rejected; late corrections use append-only `HrAdjustment` records in an open period.
- **Employment vs login access:** `User.isActive` (login), `Personnel.terminated` (employment), and settlement status are decoupled. Disabling a login does not terminate employment or block administrators from bank management, payroll finalization, or settlement.
- **Banking privacy & key management:** `BankAccount` payloads are encrypted with AES-256-GCM bound to `personId/accountId` using `CARE_BANK_KEY` (64 hex chars, strictly distinct from `JWT_SECRET`, escrowed outside backups). Default admin profile responses return masked values only; complete reveal requires an explicit authorized `revealBank` action logged to `HrAudit` without plaintext. Duplicate bank accounts are blocked via keyed HMAC fingerprints (`BankAccount.fingerprint`).
- **Server-side idempotency:** Transaction-safe `HrIdempotency` enforces safe retries (returning existing outcomes for identical payloads) and rejects conflicting payloads with HTTP `409` while permitting separate legitimate requests with fresh keys.
- **Deployment & readiness:** `scripts/deploy.sh` validates `CARE_BANK_KEY` format, distinctness from `JWT_SECRET`, and actual decryption of existing `BankAccount` rows *before* stopping `care-web-app`, and triggers verified `rollback` on any post-stop failure. `/api/health` exposes non-sensitive `hr` readiness flags (`schemaReady`, `bankKeyConfigured`, `bankKeyDistinct`, `bankKeyVerified`, `ready`).

## 2.5.4 — Advances, Loans, Debt Carry-Forward & Unified Financial Ledger
- **Advance availability (`src/lib/hrFinance.ts`):** Projected end-of-month ceiling = `projectedMonthlySalary - leaveDeduction + guaranteedEarnings - configuredDeductions - previousDebt - loanInstallmentsDue - advancesAlreadyPaid - pendingReservations`, clamped to `>= 0`. Discretionary unpaid bonuses are never counted as guaranteed salary. Pending/approved advance reservations atomically convert into disbursed balances without double-counting and release on rejection or cancellation. Limits are recalculated server-side on submission, approval and disbursement inside a per-person write-serialized SQLite transaction. Explicit ADMIN override requires `overrideCeiling=1`, mandatory `overrideReason`, and writes an `HrAudit` entry.
- **Negative payroll & debt carry-forward:** Excess obligations no longer block payroll finalization. Configured deductions are capped at gross salary (`available = gross - configuredDeductionsRecovered`), then debt recoveries allocate strictly up to `available` in priority order: (1) overdue obligations (overdue loan installments, then prior-month unrecovered advances), (2) current-month due loan installments, (3) current-month advances. `net >= 0` always; unresolved balances stay on their original advance/loan records and carry forward transparently without creating duplicate debt rows.
- **Loans & installment schedules:** `LoanRequest` tracks requested principal, approved principal, disbursed principal, monthly installment, and Jalali `repaymentStartMonth`. `LoanInstallment` rows synchronize strictly to disbursed principal (only disbursed principal creates recoverable debt), with the final installment adjusted to the exact remaining balance across Jalali year boundaries. Future installments are never deducted early; partial/full early manual repayments use append-only `Payment(kind="repayment")` entries with compensating reversals.
- **Unified financial ledger:** Combines cash movements (advance/loan disbursements, repayments, standalone bonuses/other, paid salaries, reversals) separately from non-cash payroll deductions (`Recovery`) and adjustments (`HrAdjustment`). Approved requests create no cash movements; standalone paid bonuses/other are never added again to payroll payable.

## 2.5.5 — Live Payroll Preview, Immutable Payslips/PDF, Final Settlement & UX
- **Live payroll preview (`previewPayroll`):** Administrators view itemized monthly previews (Jalali month, calendar/eligible/leave/payable days, effective-dated rate breakdown, guaranteed earnings, adjustments, gross, previous debt, loan/advance/other deductions, net payable, remaining debt, and clearly separated standalone paid items). Projections for an incomplete current month are clearly marked and blocked from accidental finalization (`INCOMPLETE_PAYROLL_PERIOD`) unless employment has ended.
- **Immutable payslips, print & PDF:** Structured v2 `PayslipSnapshot` stores full reproducible inputs and Persian Toman/Jalali lines. Subsequent edits to employee identity, daily rates, requests or loans never alter finalized payslips. Supports zero-net payslips cleanly without fake payments. Provides both browser print (`window.print()`) and rasterized multipage A4 RTL Persian PDF output.
- **Final employment settlement (`src/lib/hrSettlement.ts`, `FinalSettlement`):** Administrator settlement view for terminated employees (including inactive-login accounts) displays last working day, unpaid finalized salaries, outstanding advances/loans/other obligations, net amount due, and remaining employee debt. Recording a settlement writes an immutable `FinalSettlement` snapshot without forgiving outstanding debt or destroying history.
- **UX improvements:** Dual-mode Jalali date fields (calendar picker + direct Jalali entry), quick profile section navigation, Toman formatting everywhere, loading/duplicate-submission prevention, confirmation prompts on irreversible financial actions, and full RTL light/dark responsiveness from 375px to 1920px.

## Key Escrow & Recovery Procedure
1. Provision `CARE_BANK_KEY` with 32 random bytes (`openssl rand -hex 32`), independent of `JWT_SECRET`.
2. Store an encrypted offline escrow copy in a separate secret vault (never in Git, logs, browser responses, or ordinary downloadable backups).
3. On disaster recovery from `scripts/portable_backup.py`, restore the archive to a fresh staging directory, reset user passwords, generate a fresh `JWT_SECRET`, and restore the escrowed `CARE_BANK_KEY` so existing `BankAccount` rows remain readable.
4. Key rotation requires an offline re-encryption pass over `BankAccount.sealed` and `BankAccount.fingerprint` before replacing `CARE_BANK_KEY`.

## Release integrity checks
- Payroll for a historical month caps recoveries at both period-end obligations and the live remaining collectible amount. Previously uncollected configured deductions are reconciled from locked daily payroll, effective rates and signed adjustments. They remain separate from loan and advance principal.
- A new bank write requires successful decryption of all existing accounts. Failed HR readiness returns HTTP 503. The rollback path retains the live environment file, including any first-install key, and starts the prior image against the additive database. Keep a separately escrowed copy of the keys.
- The isolated test suite uses a local request origin. The browser suite sets its own loopback origin.

## Independent Audit
```sh
work=$(mktemp -d)
export DATABASE_URL="file:$work/audit.db" CARE_UPLOAD_DIR="$work/uploads"
export JWT_SECRET="$(openssl rand -hex 32)" CARE_BANK_KEY="$(openssl rand -hex 32)"
export CARE_PUBLIC_ORIGIN=http://127.0.0.1:3719
npm test
npm run build
# Use full Chromium for the synthetic camera, with matching playwright-core.
CHROMIUM_PATH=/path/to/chrome bash scripts/test-browser.sh
git diff --check bd3f628 HEAD
```
