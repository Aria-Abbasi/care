-- v2.5.4 additive HR schema: loan installment schedules & advance override metadata

CREATE TABLE IF NOT EXISTS "LoanInstallment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "loanId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "dueMonth" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    CONSTRAINT "LoanInstallment_loanId_fkey" FOREIGN KEY ("loanId") REFERENCES "LoanRequest" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "LoanInstallment_loanId_seq_key" ON "LoanInstallment"("loanId", "seq");
CREATE UNIQUE INDEX IF NOT EXISTS "LoanInstallment_loanId_dueMonth_key" ON "LoanInstallment"("loanId", "dueMonth");
CREATE INDEX IF NOT EXISTS "LoanInstallment_dueMonth_idx" ON "LoanInstallment"("dueMonth");
