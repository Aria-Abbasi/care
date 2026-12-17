"""Add Care V2 timer and photo fields to an existing SQLite DB, offline."""
import argparse
from pathlib import Path
import sqlite3
import tempfile

COLUMNS = {
    "Schedule": {"groupId": "TEXT", "legSide": "TEXT"},
    "AdhocSuggestion": {"defaultNotes": "TEXT", "mealRelation": "TEXT",
                        "requiresNote": "BOOLEAN NOT NULL DEFAULT false", "medicationId": "TEXT",
                        "isActive": "BOOLEAN NOT NULL DEFAULT true", "vitalType": "TEXT", "legSide": "TEXT"},
    "ClinicalNote": {"legSide": "TEXT", "timerId": "TEXT", "taskLogId": "TEXT",
                     "deletedAt": "DATETIME", "deletedById": "TEXT", "deleteReason": "TEXT"},
    "ActiveTimer": {"occurrenceTime": "TEXT", "legSide": "TEXT", "occurrenceKey": "TEXT", "photoNoteId": "TEXT",
                    "templateId": "TEXT", "emergencyReason": "TEXT"},
    "TaskLog": {"medicationId": "TEXT", "templateId": "TEXT", "occurrenceTime": "TEXT",
                "isOffSchedule": "BOOLEAN NOT NULL DEFAULT false", "offScheduleMinutes": "INTEGER",
                "legSide": "TEXT", "timerId": "TEXT", "startedById": "TEXT",
                "startedAt": "DATETIME", "durationSeconds": "INTEGER", "emergencyReason": "TEXT"},
}


def migrate(path):
    db = sqlite3.connect(path.resolve(strict=True).as_uri() + "?mode=rw", uri=True)
    if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise RuntimeError("Source database failed integrity check")
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix="backup-v2-", suffix=".db", delete=False) as backup:
        copy = sqlite3.connect(backup.name)
        db.backup(copy)
        if copy.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise RuntimeError("Backup failed integrity check")
        copy.close()
        print("Backup:", backup.name)
    with db:
        db.execute("BEGIN IMMEDIATE")
        for table, columns in COLUMNS.items():
            existing = {row[1] for row in db.execute(f'PRAGMA table_info("{table}")')}
            if not existing:
                raise RuntimeError(f"Expected existing Care table {table}")
            for name, sql_type in columns.items():
                if name not in existing:
                    db.execute(f'ALTER TABLE "{table}" ADD COLUMN "{name}" {sql_type}')
        db.execute("""CREATE TABLE IF NOT EXISTS "TimerEvent" (
            "id" TEXT NOT NULL PRIMARY KEY, "timerId" TEXT NOT NULL, "action" TEXT NOT NULL,
            "actorId" TEXT NOT NULL, "starterId" TEXT, "startedAt" DATETIME NOT NULL,
            "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "taskTitle" TEXT,
            "scheduleId" TEXT, "templateId" TEXT, "occurrenceTime" TEXT, "legSide" TEXT,
            "photoNoteId" TEXT, "emergencyReason" TEXT, "durationSeconds" INTEGER,
            "taskLogId" TEXT, "vitalLogId" TEXT)""")
        for table, column in (("ClinicalNote","timerId"), ("ActiveTimer","occurrenceKey"), ("TaskLog","timerId")):
            db.execute(f'CREATE UNIQUE INDEX IF NOT EXISTS "{table}_{column}_key" ON "{table}"("{column}")')
        db.execute('CREATE UNIQUE INDEX IF NOT EXISTS "TimerEvent_timerId_action_key" ON "TimerEvent"("timerId","action")')
        db.execute('CREATE INDEX IF NOT EXISTS "ClinicalNote_taskLogId_idx" ON "ClinicalNote"("taskLogId")')
        db.execute('CREATE INDEX IF NOT EXISTS "Schedule_groupId_idx" ON "Schedule"("groupId")')
        if db.execute("PRAGMA foreign_key_check").fetchone():
            raise RuntimeError("Foreign key check failed")
    db.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    migrate(parser.parse_args().database)
