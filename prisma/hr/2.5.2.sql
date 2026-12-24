-- CreateTable
CREATE TABLE IF NOT EXISTS "SalaryConfig" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "personId" TEXT NOT NULL,
    "effective" TEXT NOT NULL,
    "base" BIGINT NOT NULL,
    "allowances" BIGINT NOT NULL,
    "bonus" BIGINT NOT NULL,
    "other" BIGINT NOT NULL,
    "deductions" BIGINT NOT NULL,
    "actor" TEXT NOT NULL,
    CONSTRAINT "SalaryConfig_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Personnel" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PayrollPeriod" (
    "month" TEXT NOT NULL PRIMARY KEY
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PayrollRecord" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "personId" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "configId" TEXT,
    "gross" BIGINT NOT NULL,
    "advances" BIGINT NOT NULL,
    "loans" BIGINT NOT NULL,
    "net" BIGINT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "paidDate" TEXT,
    "location" TEXT,
    CONSTRAINT "PayrollRecord_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Personnel" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PayrollRecord_month_fkey" FOREIGN KEY ("month") REFERENCES "PayrollPeriod" ("month") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PayrollRecord_configId_fkey" FOREIGN KEY ("configId") REFERENCES "SalaryConfig" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "Recovery" (
    "payrollId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,

    PRIMARY KEY ("payrollId", "requestId"),
    CONSTRAINT "Recovery_payrollId_fkey" FOREIGN KEY ("payrollId") REFERENCES "PayrollRecord" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Recovery_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "HrRequest" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PayslipSnapshot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "content" TEXT NOT NULL,
    "finalized" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PayslipSnapshot_id_fkey" FOREIGN KEY ("id") REFERENCES "PayrollRecord" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "SalaryConfig_personId_effective_key" ON "SalaryConfig"("personId", "effective");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PayrollRecord_configId_idx" ON "PayrollRecord"("configId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "PayrollRecord_personId_month_key" ON "PayrollRecord"("personId", "month");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Recovery_requestId_idx" ON "Recovery"("requestId");

CREATE TRIGGER IF NOT EXISTS snapshot_no_update BEFORE UPDATE ON PayslipSnapshot
BEGIN SELECT RAISE(ABORT,'Immutable payslip'); END;
CREATE TRIGGER IF NOT EXISTS snapshot_no_delete BEFORE DELETE ON PayslipSnapshot
BEGIN SELECT RAISE(ABORT,'Immutable payslip'); END;
CREATE TRIGGER IF NOT EXISTS payroll_lock BEFORE UPDATE ON PayrollRecord
WHEN OLD.status='PAID' OR (OLD.status='FINALIZED' AND
 (NEW.status!='PAID' OR NEW.id!=OLD.id OR NEW.personId!=OLD.personId OR NEW.month!=OLD.month
 OR NEW.configId!=OLD.configId OR NEW.gross!=OLD.gross OR NEW.net!=OLD.net OR NEW.loans!=OLD.loans
 OR NEW.advances!=OLD.advances OR NEW.paidDate IS NULL OR NEW.location IS NULL))
BEGIN SELECT RAISE(ABORT,'Final payroll'); END;
CREATE TRIGGER IF NOT EXISTS recovery_no_update BEFORE UPDATE ON Recovery
BEGIN SELECT RAISE(ABORT,'Immutable recovery'); END;
CREATE TRIGGER IF NOT EXISTS recovery_no_delete BEFORE DELETE ON Recovery
BEGIN SELECT RAISE(ABORT,'Immutable recovery'); END;
