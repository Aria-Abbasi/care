-- v2.5.5 additive HR schema: final employment settlement records & immutability triggers

CREATE TABLE IF NOT EXISTS "FinalSettlement" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "personId" TEXT NOT NULL,
    "settlementDate" TEXT NOT NULL,
    "lastWorkingDay" TEXT NOT NULL,
    "unpaidSalaries" BIGINT NOT NULL,
    "outstandingAdvances" BIGINT NOT NULL,
    "outstandingLoans" BIGINT NOT NULL,
    "otherObligations" BIGINT NOT NULL,
    "netDueToEmployee" BIGINT NOT NULL,
    "remainingDebt" BIGINT NOT NULL,
    "explanation" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "created" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FinalSettlement_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Personnel" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "FinalSettlement_personId_created_idx" ON "FinalSettlement"("personId", "created");

CREATE TRIGGER IF NOT EXISTS FinalSettlement_no_update BEFORE UPDATE ON FinalSettlement
BEGIN SELECT RAISE(ABORT, 'Immutable final settlement'); END;
CREATE TRIGGER IF NOT EXISTS FinalSettlement_no_delete BEFORE DELETE ON FinalSettlement
BEGIN SELECT RAISE(ABORT, 'Immutable final settlement'); END;
