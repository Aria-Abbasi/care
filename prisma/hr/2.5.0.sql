-- CreateTable
CREATE TABLE IF NOT EXISTS "Personnel" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "birth" TEXT NOT NULL,
    "start" TEXT NOT NULL,
    "terminated" TEXT,
    CONSTRAINT "Personnel_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "BankAccount" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "personId" TEXT NOT NULL,
    "bank" TEXT NOT NULL,
    "sealed" TEXT NOT NULL,
    "priority" INTEGER NOT NULL,
    CONSTRAINT "BankAccount_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Personnel" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "EmploymentHistory" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "personId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "effective" TEXT NOT NULL,
    "explanation" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "submitted" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EmploymentHistory_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Personnel" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "HrAudit" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "personId" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "created" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HrAudit_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Personnel" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Personnel_userId_key" ON "Personnel"("userId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "BankAccount_personId_priority_key" ON "BankAccount"("personId", "priority");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "EmploymentHistory_personId_idx" ON "EmploymentHistory"("personId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "HrAudit_personId_created_idx" ON "HrAudit"("personId", "created");

