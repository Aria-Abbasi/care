-- v2.5.3 additive HR schema: daily salary rates, adjustments, idempotency, immutability triggers

CREATE TABLE IF NOT EXISTS "HrIdempotency" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "HrIdempotency_personId_createdAt_idx" ON "HrIdempotency"("personId", "createdAt");

CREATE TABLE IF NOT EXISTS "DailySalaryRate" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "personId" TEXT NOT NULL,
    "effective" TEXT NOT NULL,
    "dailyRate" BIGINT NOT NULL,
    "monthlyAllowance" BIGINT NOT NULL DEFAULT 0,
    "monthlyDeduction" BIGINT NOT NULL DEFAULT 0,
    "explanation" TEXT NOT NULL DEFAULT '',
    "actor" TEXT NOT NULL,
    "created" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DailySalaryRate_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Personnel" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "DailySalaryRate_personId_effective_key" ON "DailySalaryRate"("personId", "effective");
CREATE INDEX IF NOT EXISTS "DailySalaryRate_personId_effective_idx" ON "DailySalaryRate"("personId", "effective");

CREATE TABLE IF NOT EXISTS "HrAdjustment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "personId" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "explanation" TEXT NOT NULL,
    "referencePayrollId" TEXT,
    "leaveRequestId" TEXT,
    "actor" TEXT NOT NULL,
    "created" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HrAdjustment_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Personnel" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "HrAdjustment_personId_month_idx" ON "HrAdjustment"("personId", "month");

CREATE UNIQUE INDEX IF NOT EXISTS "BankAccount_personId_fingerprint_key" ON "BankAccount"("personId", "fingerprint");

-- Append-only immutability triggers
CREATE TRIGGER IF NOT EXISTS DailySalaryRate_no_update BEFORE UPDATE ON DailySalaryRate
BEGIN SELECT RAISE(ABORT, 'Immutable daily salary rate'); END;
CREATE TRIGGER IF NOT EXISTS DailySalaryRate_no_delete BEFORE DELETE ON DailySalaryRate
BEGIN SELECT RAISE(ABORT, 'Immutable daily salary rate'); END;

CREATE TRIGGER IF NOT EXISTS HrAdjustment_no_update BEFORE UPDATE ON HrAdjustment
BEGIN SELECT RAISE(ABORT, 'Immutable HR adjustment'); END;
CREATE TRIGGER IF NOT EXISTS HrAdjustment_no_delete BEFORE DELETE ON HrAdjustment
BEGIN SELECT RAISE(ABORT, 'Immutable HR adjustment'); END;

CREATE TRIGGER IF NOT EXISTS HrAudit_no_update BEFORE UPDATE ON HrAudit
BEGIN SELECT RAISE(ABORT, 'Immutable HR audit'); END;
CREATE TRIGGER IF NOT EXISTS HrAudit_no_delete BEFORE DELETE ON HrAudit
BEGIN SELECT RAISE(ABORT, 'Immutable HR audit'); END;

CREATE TRIGGER IF NOT EXISTS recovery_no_update BEFORE UPDATE ON Recovery
BEGIN SELECT RAISE(ABORT, 'Immutable recovery'); END;
CREATE TRIGGER IF NOT EXISTS recovery_no_delete BEFORE DELETE ON Recovery
BEGIN SELECT RAISE(ABORT, 'Immutable recovery'); END;

-- Upgrade payroll_lock to NULL-safe comparison and cover v2.5.3 columns
DROP TRIGGER IF EXISTS payroll_lock;
CREATE TRIGGER payroll_lock BEFORE UPDATE ON PayrollRecord
WHEN OLD.status = 'PAID' OR (OLD.status = 'FINALIZED' AND
  (NEW.status != 'PAID'
   OR NEW.id IS NOT OLD.id
   OR NEW.personId IS NOT OLD.personId
   OR NEW.month IS NOT OLD.month
   OR NEW.configId IS NOT OLD.configId
   OR NEW.calculationMode IS NOT OLD.calculationMode
   OR NEW.payableDays IS NOT OLD.payableDays
   OR NEW.leaveDays IS NOT OLD.leaveDays
   OR NEW.gross IS NOT OLD.gross
   OR NEW.advances IS NOT OLD.advances
   OR NEW.loans IS NOT OLD.loans
   OR NEW.deductions IS NOT OLD.deductions
   OR NEW.net IS NOT OLD.net
   OR NEW.carryForwardDebt IS NOT OLD.carryForwardDebt
   OR NEW.paidDate IS NULL
   OR NEW.location IS NULL))
BEGIN SELECT RAISE(ABORT, 'Final payroll'); END;

CREATE TRIGGER IF NOT EXISTS payroll_no_delete_locked BEFORE DELETE ON PayrollRecord
WHEN OLD.status IN ('FINALIZED', 'PAID')
BEGIN SELECT RAISE(ABORT, 'Cannot delete finalized or paid payroll'); END;
