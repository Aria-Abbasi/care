-- CreateTable
CREATE TABLE IF NOT EXISTS "HrRequest" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "personId" TEXT NOT NULL,
    "submitted" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "explanation" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "note" TEXT NOT NULL DEFAULT '',
    "reviewer" TEXT,
    "paid" BIGINT NOT NULL DEFAULT 0,
    CONSTRAINT "HrRequest_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Personnel" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "LeaveRequest" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "start" TEXT NOT NULL,
    "end" TEXT NOT NULL,
    CONSTRAINT "LeaveRequest_id_fkey" FOREIGN KEY ("id") REFERENCES "HrRequest" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "AdvanceRequest" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "amount" BIGINT NOT NULL,
    CONSTRAINT "AdvanceRequest_id_fkey" FOREIGN KEY ("id") REFERENCES "HrRequest" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "LoanRequest" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "amount" BIGINT NOT NULL,
    "installment" BIGINT NOT NULL,
    CONSTRAINT "LoanRequest_id_fkey" FOREIGN KEY ("id") REFERENCES "HrRequest" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "Payment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "personId" TEXT NOT NULL,
    "requestId" TEXT,
    "kind" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "title" TEXT NOT NULL,
    "location" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "created" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reference" TEXT NOT NULL,
    "reversalOf" TEXT,
    CONSTRAINT "Payment_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Personnel" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Payment_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "HrRequest" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Payment_reversalOf_fkey" FOREIGN KEY ("reversalOf") REFERENCES "Payment" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "HrRequest_personId_status_idx" ON "HrRequest"("personId", "status");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Payment_reference_key" ON "Payment"("reference");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Payment_reversalOf_key" ON "Payment"("reversalOf");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Payment_personId_date_idx" ON "Payment"("personId", "date");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Payment_requestId_idx" ON "Payment"("requestId");

CREATE TRIGGER IF NOT EXISTS Payment_no_update BEFORE UPDATE ON Payment
BEGIN SELECT RAISE(ABORT,'Reverse confirmed payments'); END;
CREATE TRIGGER IF NOT EXISTS Payment_no_delete BEFORE DELETE ON Payment
BEGIN SELECT RAISE(ABORT,'Reverse confirmed payments'); END;
