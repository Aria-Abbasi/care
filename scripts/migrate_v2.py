"""Add Care V2 timer and photo fields to an existing SQLite DB, offline."""
import argparse
from pathlib import Path
import sqlite3
import tempfile

COLUMNS = {
    "Schedule": {"archivedAt": "DATETIME", "groupId": "TEXT", "legSide": "TEXT"},
    "AdhocSuggestion": {"defaultNotes": "TEXT", "mealRelation": "TEXT",
                        "requiresNote": "BOOLEAN NOT NULL DEFAULT false", "medicationId": "TEXT",
                        "isActive": "BOOLEAN NOT NULL DEFAULT true", "vitalType": "TEXT", "legSide": "TEXT"},
    "ClinicalNote": {"pendingDvtStart": "BOOLEAN NOT NULL DEFAULT false", "legSide": "TEXT", "timerId": "TEXT", "taskLogId": "TEXT",
                     "deletedAt": "DATETIME", "deletedById": "TEXT", "deleteReason": "TEXT"},
    "ActiveTimer": {"occurrenceTime": "TEXT", "legSide": "TEXT", "occurrenceKey": "TEXT", "photoNoteId": "TEXT",
                    "templateId": "TEXT", "emergencyReason": "TEXT"},
    "TaskLog": {"restockHistoryId": "TEXT", "stockDeducted": "BOOLEAN", "occurrenceKey": "TEXT", "medicationId": "TEXT", "templateId": "TEXT", "occurrenceTime": "TEXT",
                "isOffSchedule": "BOOLEAN NOT NULL DEFAULT false", "offScheduleMinutes": "INTEGER",
                "legSide": "TEXT", "timerId": "TEXT", "startedById": "TEXT",
                "startedAt": "DATETIME", "durationSeconds": "INTEGER", "emergencyReason": "TEXT",
                "recoveredAt": "DATETIME", "recoveredById": "TEXT", "recoveryReason": "TEXT"},
}

TIMER_EVENT_COLUMNS = {
    "cancelReason": "TEXT",
    "notes": "TEXT",
}

BACKUP_JOB_COLUMNS = {
    "formatVersion": "INTEGER",
    "appVersion": "TEXT",
    "selfContained": "BOOLEAN",
    "includesBankRecovery": "BOOLEAN",
    "verificationStatus": "TEXT",
    "verifiedAt": "DATETIME",
}


def current_versions(db):
    if any(row[1] == "currentPrescriptionId" for row in db.execute("pragma table_info(Medication)")):
        return  # NULL is authoritative after cutover, including after deletion.
    assignments = []
    ambiguous = deleted = empty = 0
    for mid, active in db.execute("SELECT id,isActive FROM Medication"):
        rows = db.execute("""SELECT id,createdAt,isActive,endedReason FROM Prescription
                             WHERE medicationId=? ORDER BY createdAt DESC,id DESC""", (mid,)).fetchall()
        if not rows:
            empty += 1
            continue
        rid, stamp, live, reason = rows[0]
        if ((len(rows)>1 and rows[1][1] == stamp) or any(r[2] for r in rows[1:])
                or (live and not active) or db.execute("""SELECT 1 FROM Schedule WHERE medicationId=?
                AND isActive AND (prescriptionId IS NOT ? OR NOT ?)""", (mid,rid,live)).fetchone()):
            ambiguous += 1
        elif reason == "حذف فعالیت از لیست برنامه‌ها":
            deleted += 1
        else:
            assignments.append((rid, mid))
    print(f"Prescription audit: current={len(assignments)} deleted={deleted} unversioned={empty} ambiguous={ambiguous}")
    if ambiguous:
        raise RuntimeError("Ambiguous prescription history requires review before cutover")
    db.execute("ALTER TABLE Medication ADD COLUMN currentPrescriptionId TEXT REFERENCES Prescription(id) ON DELETE SET NULL ON UPDATE CASCADE")
    db.execute("CREATE UNIQUE INDEX Medication_currentPrescriptionId_key ON Medication(currentPrescriptionId)")
    db.executemany("UPDATE Medication SET currentPrescriptionId=? WHERE id=?", assignments)


def migrate(path, backup_dir=None):
    db = sqlite3.connect(path.resolve(strict=True).as_uri() + "?mode=rw", uri=True)
    if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise RuntimeError("Source database failed integrity check")
    target_backup_dir = Path(backup_dir) if backup_dir else path.parent
    target_backup_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=target_backup_dir, prefix="backup-v2-", suffix=".db", delete=False) as backup:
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
        current_versions(db)
        db.execute("""CREATE TABLE IF NOT EXISTS "TimerEvent" (
            "id" TEXT NOT NULL PRIMARY KEY, "timerId" TEXT NOT NULL, "action" TEXT NOT NULL,
            "actorId" TEXT NOT NULL, "starterId" TEXT, "startedAt" DATETIME NOT NULL,
            "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "taskTitle" TEXT,
            "scheduleId" TEXT, "templateId" TEXT, "occurrenceTime" TEXT, "legSide" TEXT,
            "photoNoteId" TEXT, "emergencyReason" TEXT, "cancelReason" TEXT, "notes" TEXT,
            "durationSeconds" INTEGER, "taskLogId" TEXT, "vitalLogId" TEXT)""")
        existing_te = {row[1] for row in db.execute('PRAGMA table_info("TimerEvent")')}
        for name, sql_type in TIMER_EVENT_COLUMNS.items():
            if name not in existing_te:
                db.execute(f'ALTER TABLE "TimerEvent" ADD COLUMN "{name}" {sql_type}')
        for table, column in (("ClinicalNote","timerId"), ("ActiveTimer","occurrenceKey"), ("TaskLog","timerId"), ("TaskLog","occurrenceKey"), ("TaskLog","restockHistoryId")):
            db.execute(f'CREATE UNIQUE INDEX IF NOT EXISTS "{table}_{column}_key" ON "{table}"("{column}")')
        db.execute('CREATE UNIQUE INDEX IF NOT EXISTS "TimerEvent_timerId_action_key" ON "TimerEvent"("timerId","action")')
        db.execute('CREATE INDEX IF NOT EXISTS "TimerEvent_createdAt_idx" ON "TimerEvent"("createdAt")')
        db.execute('CREATE INDEX IF NOT EXISTS "TimerEvent_legSide_createdAt_idx" ON "TimerEvent"("legSide","createdAt")')
        db.execute('CREATE INDEX IF NOT EXISTS "ClinicalNote_taskLogId_idx" ON "ClinicalNote"("taskLogId")')
        db.execute('CREATE INDEX IF NOT EXISTS "Schedule_groupId_idx" ON "Schedule"("groupId")')

        db.execute("""CREATE TABLE IF NOT EXISTS BackupJob (
            id TEXT PRIMARY KEY NOT NULL, ownerId TEXT NOT NULL, actor TEXT NOT NULL,
            kind TEXT NOT NULL, status TEXT NOT NULL, "lock" TEXT,
            progress INTEGER NOT NULL DEFAULT 0, bytes REAL NOT NULL DEFAULT 0,
            createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, expiresAt DATETIME NOT NULL,
            downloadedAt DATETIME, error TEXT,
            formatVersion INTEGER, appVersion TEXT, selfContained BOOLEAN,
            includesBankRecovery BOOLEAN, verificationStatus TEXT, verifiedAt DATETIME)""")
        existing_bj = {row[1] for row in db.execute('PRAGMA table_info("BackupJob")')}
        for name, sql_type in BACKUP_JOB_COLUMNS.items():
            if name not in existing_bj:
                db.execute(f'ALTER TABLE "BackupJob" ADD COLUMN "{name}" {sql_type}')
        db.execute('CREATE UNIQUE INDEX IF NOT EXISTS BackupJob_lock_key ON BackupJob("lock")')
        db.execute("""CREATE TABLE IF NOT EXISTS BackupPreference (
            ownerId TEXT PRIMARY KEY NOT NULL, reminderDays INTEGER NOT NULL DEFAULT 7)""")

        db.execute("""CREATE TABLE IF NOT EXISTS BackupDownload (
            id TEXT PRIMARY KEY NOT NULL, jobId TEXT NOT NULL, ownerId TEXT NOT NULL,
            actor TEXT NOT NULL, downloadedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)""")
        db.execute('CREATE INDEX IF NOT EXISTS BackupDownload_jobId_idx ON BackupDownload(jobId)')

        db.execute("""CREATE TABLE IF NOT EXISTS "BackupAudit" (
            "id" TEXT NOT NULL PRIMARY KEY,
            "jobId" TEXT,
            "ownerId" TEXT NOT NULL,
            "actor" TEXT NOT NULL,
            "action" TEXT NOT NULL,
            "outcome" TEXT NOT NULL,
            "detail" TEXT,
            "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)""")
        db.execute('CREATE INDEX IF NOT EXISTS "BackupAudit_jobId_idx" ON "BackupAudit"("jobId")')
        db.execute('CREATE INDEX IF NOT EXISTS "BackupAudit_ownerId_createdAt_idx" ON "BackupAudit"("ownerId","createdAt")')

        db.execute("""CREATE TABLE IF NOT EXISTS "UserRoleAudit" (
            "id" TEXT NOT NULL PRIMARY KEY,
            "actorId" TEXT NOT NULL,
            "targetUserId" TEXT NOT NULL,
            "previousRole" TEXT NOT NULL,
            "newRole" TEXT NOT NULL,
            "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)""")
        db.execute('CREATE INDEX IF NOT EXISTS "UserRoleAudit_targetUserId_createdAt_idx" ON "UserRoleAudit"("targetUserId","createdAt")')
        db.execute('CREATE INDEX IF NOT EXISTS "UserRoleAudit_actorId_createdAt_idx" ON "UserRoleAudit"("actorId","createdAt")')

        # V2.1: Canonical DvtSession table + safe idempotent backfill
        dvt_table_existed = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='DvtSession'").fetchone()
        db.execute("""CREATE TABLE IF NOT EXISTS "DvtSession" (
            "id" TEXT NOT NULL PRIMARY KEY,
            "timerId" TEXT,
            "status" TEXT NOT NULL DEFAULT 'RUNNING',
            "legSide" TEXT NOT NULL DEFAULT 'unknown',
            "taskTitle" TEXT NOT NULL DEFAULT 'مراقبت DVT',
            "scheduleId" TEXT,
            "templateId" TEXT,
            "occurrenceTime" TEXT,
            "starterId" TEXT,
            "finisherId" TEXT,
            "startedAt" DATETIME NOT NULL,
            "endedAt" DATETIME,
            "durationSeconds" INTEGER,
            "originalDurationSeconds" INTEGER,
            "photoNoteId" TEXT,
            "taskLogId" TEXT,
            "vitalLogId" TEXT,
            "emergencyReason" TEXT,
            "cancelReason" TEXT,
            "recoveredAt" DATETIME,
            "recoveredById" TEXT,
            "recoveryReason" TEXT,
            "isLegacy" BOOLEAN NOT NULL DEFAULT false,
            "isManual" BOOLEAN NOT NULL DEFAULT false,
            "manualReason" TEXT,
            "needsReview" BOOLEAN NOT NULL DEFAULT false,
            "notes" TEXT,
            "editedAt" DATETIME,
            "editedById" TEXT,
            "editHistoryJson" TEXT,
            "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            CONSTRAINT "DvtSession_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "Schedule" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
            CONSTRAINT "DvtSession_starterId_fkey" FOREIGN KEY ("starterId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
            CONSTRAINT "DvtSession_finisherId_fkey" FOREIGN KEY ("finisherId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
        )""")
        db.execute('CREATE UNIQUE INDEX IF NOT EXISTS "DvtSession_timerId_key" ON "DvtSession"("timerId")')
        db.execute('CREATE UNIQUE INDEX IF NOT EXISTS "DvtSession_photoNoteId_key" ON "DvtSession"("photoNoteId")')
        db.execute('CREATE UNIQUE INDEX IF NOT EXISTS "DvtSession_taskLogId_key" ON "DvtSession"("taskLogId")')
        db.execute('CREATE UNIQUE INDEX IF NOT EXISTS "DvtSession_vitalLogId_key" ON "DvtSession"("vitalLogId")')
        db.execute('CREATE INDEX IF NOT EXISTS "DvtSession_startedAt_idx" ON "DvtSession"("startedAt")')
        db.execute('CREATE INDEX IF NOT EXISTS "DvtSession_endedAt_idx" ON "DvtSession"("endedAt")')
        db.execute('CREATE INDEX IF NOT EXISTS "DvtSession_status_legSide_idx" ON "DvtSession"("status","legSide")')
        db.execute('CREATE INDEX IF NOT EXISTS "DvtSession_scheduleId_occurrenceTime_idx" ON "DvtSession"("scheduleId","occurrenceTime")')
        db.execute('CREATE INDEX IF NOT EXISTS "DvtSession_starterId_idx" ON "DvtSession"("starterId")')
        db.execute('CREATE INDEX IF NOT EXISTS "DvtSession_finisherId_idx" ON "DvtSession"("finisherId")')

        if not dvt_table_existed:
            _backfill_dvt_sessions(db)
        _migrate_medical_documents(db)

        def _hr_version(path: Path):
            parts = path.stem.split(".")
            return tuple(int(p) for p in parts) if all(p.isdigit() for p in parts) else (999999, path.name)

        def _apply_hr_sql(migration_path: Path):
            statement = ""
            for line in migration_path.read_text().splitlines(keepends=True):
                statement += line
                if sqlite3.complete_statement(statement):
                    if statement.strip():
                        db.execute(statement)
                    statement = ""
            if statement.strip():
                raise RuntimeError(f"Incomplete HR migration: {migration_path.name}")

        hr_dir = Path(__file__).resolve().parents[1] / "prisma" / "hr"
        hr_files = sorted(hr_dir.glob("*.sql"), key=_hr_version)

        # Apply base HR migrations (2.5.0..2.5.2) first so base HR tables exist
        for migration in hr_files:
            if _hr_version(migration) <= (2, 5, 2):
                _apply_hr_sql(migration)

        # Ensure additive HR columns & nullable PayrollRecord.configId idempotently
        _migrate_hr_additive_columns(db)

        # Apply 2.5.3+ SQL migrations (new tables, indexes, triggers)
        for migration in hr_files:
            if _hr_version(migration) > (2, 5, 2):
                _apply_hr_sql(migration)

        _verify_hr_structure(db, hr_files)
        if db.execute("PRAGMA foreign_key_check").fetchone():
            raise RuntimeError("Foreign key check failed")
    db.close()


INITIAL_DOC_TYPES = [
    ("mdt_ultrasound", "سونوگرافی", "ultrasound", 1, 1),
    ("mdt_ct", "سی‌تی‌اسکن", "ct-scan", 1, 2),
    ("mdt_mri", "MRI", "mri", 1, 3),
    ("mdt_xray", "رادیولوژی / عکس‌برداری", "radiology", 1, 4),
    ("mdt_blood", "آزمایش خون", "blood-test", 0, 5),
    ("mdt_urine", "آزمایش ادرار", "urine-test", 0, 6),
    ("mdt_echo", "اکوکاردیوگرافی", "echocardiography", 1, 7),
    ("mdt_ecg", "نوار قلب", "ecg", 0, 8),
    ("mdt_pathology", "پاتولوژی", "pathology", 0, 9),
    ("mdt_report", "گزارش پزشکی", "medical-report", 0, 10),
    ("mdt_other", "سایر", "other", 0, 99),
]

INITIAL_BODY_PARTS = [
    ("bp_head", "سر", 1),
    ("bp_brain", "مغز", 2),
    ("bp_ear", "گوش", 3),
    ("bp_neck", "گردن", 4),
    ("bp_heart", "قلب", 5),
    ("bp_lung", "ریه", 6),
    ("bp_chest", "قفسه سینه", 7),
    ("bp_abdomen", "شکم", 8),
    ("bp_stomach", "معده", 9),
    ("bp_liver", "کبد", 10),
    ("bp_kidney", "کلیه", 11),
    ("bp_pelvis", "لگن", 12),
    ("bp_spine", "ستون فقرات", 13),
    ("bp_knee", "زانو", 14),
    ("bp_right_leg", "پای راست", 15),
    ("bp_left_leg", "پای چپ", 16),
]


def _migrate_medical_documents(db: sqlite3.Connection):
    """Idempotently add V2.2 Medical Documents tables, indexes, and initial reference records."""
    import time

    now_ms = int(time.time() * 1000)

    db.execute("""CREATE TABLE IF NOT EXISTS "DocumentSequence" (
        "yearKey" TEXT NOT NULL PRIMARY KEY,
        "lastNumber" INTEGER NOT NULL DEFAULT 0,
        "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )""")

    db.execute("""CREATE TABLE IF NOT EXISTS "MedicalDocumentType" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "name" TEXT NOT NULL,
        "slug" TEXT NOT NULL,
        "isActive" BOOLEAN NOT NULL DEFAULT true,
        "requiresBodyPart" BOOLEAN NOT NULL DEFAULT false,
        "sortOrder" INTEGER NOT NULL DEFAULT 0,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )""")
    db.execute('CREATE UNIQUE INDEX IF NOT EXISTS "MedicalDocumentType_name_key" ON "MedicalDocumentType"("name")')
    db.execute('CREATE UNIQUE INDEX IF NOT EXISTS "MedicalDocumentType_slug_key" ON "MedicalDocumentType"("slug")')

    db.execute("""CREATE TABLE IF NOT EXISTS "BodyPart" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "name" TEXT NOT NULL,
        "isActive" BOOLEAN NOT NULL DEFAULT true,
        "sortOrder" INTEGER NOT NULL DEFAULT 0,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )""")
    db.execute('CREATE UNIQUE INDEX IF NOT EXISTS "BodyPart_name_key" ON "BodyPart"("name")')

    db.execute("""CREATE TABLE IF NOT EXISTS "Doctor" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "name" TEXT NOT NULL,
        "specialty" TEXT,
        "isActive" BOOLEAN NOT NULL DEFAULT true,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )""")
    db.execute('CREATE UNIQUE INDEX IF NOT EXISTS "Doctor_name_key" ON "Doctor"("name")')

    db.execute("""CREATE TABLE IF NOT EXISTS "MedicalCenter" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "name" TEXT NOT NULL,
        "city" TEXT,
        "isActive" BOOLEAN NOT NULL DEFAULT true,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )""")
    db.execute('CREATE UNIQUE INDEX IF NOT EXISTS "MedicalCenter_name_key" ON "MedicalCenter"("name")')

    db.execute("""CREATE TABLE IF NOT EXISTS "MedicalDocument" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "registrationNumber" TEXT NOT NULL,
        "documentDate" DATETIME NOT NULL,
        "status" TEXT NOT NULL DEFAULT 'CURRENT',
        "documentTypeId" TEXT NOT NULL,
        "doctorId" TEXT,
        "medicalCenterId" TEXT,
        "description" TEXT,
        "extractedText" TEXT,
        "internalNotes" TEXT,
        "physicalLocation" TEXT,
        "deliveredToDoctorAt" DATETIME,
        "returnedFromDoctorAt" DATETIME,
        "isPinned" BOOLEAN NOT NULL DEFAULT false,
        "externalUrl" TEXT,
        "hasCd" BOOLEAN NOT NULL DEFAULT false,
        "hasFilm" BOOLEAN NOT NULL DEFAULT false,
        "hasPrintedReport" BOOLEAN NOT NULL DEFAULT false,
        "physicalMaterialsNote" TEXT,
        "createdById" TEXT NOT NULL,
        "updatedById" TEXT,
        "archivedAt" DATETIME,
        "archivedById" TEXT,
        "deletedAt" DATETIME,
        "deletedById" TEXT,
        "deleteReason" TEXT,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "MedicalDocument_documentTypeId_fkey" FOREIGN KEY ("documentTypeId") REFERENCES "MedicalDocumentType" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
        CONSTRAINT "MedicalDocument_doctorId_fkey" FOREIGN KEY ("doctorId") REFERENCES "Doctor" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
        CONSTRAINT "MedicalDocument_medicalCenterId_fkey" FOREIGN KEY ("medicalCenterId") REFERENCES "MedicalCenter" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
        CONSTRAINT "MedicalDocument_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
        CONSTRAINT "MedicalDocument_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
    )""")
    db.execute('CREATE UNIQUE INDEX IF NOT EXISTS "MedicalDocument_registrationNumber_key" ON "MedicalDocument"("registrationNumber")')
    db.execute('CREATE INDEX IF NOT EXISTS "MedicalDocument_documentDate_idx" ON "MedicalDocument"("documentDate")')
    db.execute('CREATE INDEX IF NOT EXISTS "MedicalDocument_status_deletedAt_idx" ON "MedicalDocument"("status","deletedAt")')
    db.execute('CREATE INDEX IF NOT EXISTS "MedicalDocument_isPinned_deletedAt_idx" ON "MedicalDocument"("isPinned","deletedAt")')
    db.execute('CREATE INDEX IF NOT EXISTS "MedicalDocument_documentTypeId_idx" ON "MedicalDocument"("documentTypeId")')
    db.execute('CREATE INDEX IF NOT EXISTS "MedicalDocument_doctorId_idx" ON "MedicalDocument"("doctorId")')
    db.execute('CREATE INDEX IF NOT EXISTS "MedicalDocument_medicalCenterId_idx" ON "MedicalDocument"("medicalCenterId")')
    db.execute('CREATE INDEX IF NOT EXISTS "MedicalDocument_createdAt_idx" ON "MedicalDocument"("createdAt")')
    db.execute('CREATE INDEX IF NOT EXISTS "MedicalDocument_updatedAt_idx" ON "MedicalDocument"("updatedAt")')

    db.execute("""CREATE TABLE IF NOT EXISTS "MedicalDocumentBodyPart" (
        "documentId" TEXT NOT NULL,
        "bodyPartId" TEXT NOT NULL,
        PRIMARY KEY ("documentId", "bodyPartId"),
        CONSTRAINT "MedicalDocumentBodyPart_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "MedicalDocument" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "MedicalDocumentBodyPart_bodyPartId_fkey" FOREIGN KEY ("bodyPartId") REFERENCES "BodyPart" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
    )""")
    db.execute('CREATE INDEX IF NOT EXISTS "MedicalDocumentBodyPart_bodyPartId_idx" ON "MedicalDocumentBodyPart"("bodyPartId")')

    db.execute("""CREATE TABLE IF NOT EXISTS "MedicalDocumentAttachment" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "documentId" TEXT NOT NULL,
        "storageKey" TEXT NOT NULL,
        "thumbKey" TEXT,
        "originalName" TEXT NOT NULL,
        "mimeType" TEXT NOT NULL,
        "sizeBytes" INTEGER NOT NULL,
        "sha256" TEXT NOT NULL,
        "pageCount" INTEGER,
        "caption" TEXT,
        "sortOrder" INTEGER NOT NULL DEFAULT 0,
        "uploadedById" TEXT NOT NULL,
        "deletedAt" DATETIME,
        "deletedById" TEXT,
        "deleteReason" TEXT,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "MedicalDocumentAttachment_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "MedicalDocument" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "MedicalDocumentAttachment_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
    )""")
    db.execute('CREATE UNIQUE INDEX IF NOT EXISTS "MedicalDocumentAttachment_storageKey_key" ON "MedicalDocumentAttachment"("storageKey")')
    db.execute('CREATE INDEX IF NOT EXISTS "MedicalDocumentAttachment_documentId_deletedAt_sortOrder_idx" ON "MedicalDocumentAttachment"("documentId","deletedAt","sortOrder")')
    db.execute('CREATE INDEX IF NOT EXISTS "MedicalDocumentAttachment_sha256_idx" ON "MedicalDocumentAttachment"("sha256")')

    db.execute("""CREATE TABLE IF NOT EXISTS "MedicalDocumentHistory" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "documentId" TEXT NOT NULL,
        "action" TEXT NOT NULL,
        "actorId" TEXT NOT NULL,
        "fromStatus" TEXT,
        "toStatus" TEXT,
        "reason" TEXT,
        "diffJson" TEXT,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "MedicalDocumentHistory_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "MedicalDocument" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "MedicalDocumentHistory_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
    )""")
    db.execute('CREATE INDEX IF NOT EXISTS "MedicalDocumentHistory_documentId_createdAt_idx" ON "MedicalDocumentHistory"("documentId","createdAt")')

    for dt_id, name, slug, req_bp, sort_order in INITIAL_DOC_TYPES:
        db.execute(
            """INSERT OR IGNORE INTO "MedicalDocumentType" ("id","name","slug","isActive","requiresBodyPart","sortOrder","createdAt","updatedAt")
               VALUES (?,?,?,1,?,?,?,?)""",
            (dt_id, name, slug, req_bp, sort_order, now_ms, now_ms),
        )
    for bp_id, name, sort_order in INITIAL_BODY_PARTS:
        db.execute(
            """INSERT OR IGNORE INTO "BodyPart" ("id","name","isActive","sortOrder","createdAt")
               VALUES (?,?,1,?,?)""",
            (bp_id, name, sort_order, now_ms),
        )


def _backfill_dvt_sessions(db: sqlite3.Connection):
    """Idempotently populate DvtSession from existing ActiveTimer, TimerEvent, TaskLog, VitalLog.
    Never guesses unknown historical leg sides and never double-counts sessions."""
    import json
    import time
    import uuid

    db.row_factory = sqlite3.Row
    cur = db.cursor()
    now_ms = int(time.time() * 1000)

    def valid_user(uid):
        if not uid:
            return None
        return uid if cur.execute('SELECT 1 FROM "User" WHERE id = ?', (uid,)).fetchone() else None

    def valid_schedule(sid):
        if not sid:
            return None
        return sid if cur.execute('SELECT 1 FROM "Schedule" WHERE id = ?', (sid,)).fetchone() else None

    def norm_leg(val):
        return val if val in ("right", "left") else "unknown"

    existing_timer_ids = {r[0] for r in cur.execute('SELECT timerId FROM "DvtSession" WHERE timerId IS NOT NULL').fetchall()}
    existing_task_ids = {r[0] for r in cur.execute('SELECT taskLogId FROM "DvtSession" WHERE taskLogId IS NOT NULL').fetchall()}
    existing_vital_ids = {r[0] for r in cur.execute('SELECT vitalLogId FROM "DvtSession" WHERE vitalLogId IS NOT NULL').fetchall()}
    existing_photo_ids = {r[0] for r in cur.execute('SELECT photoNoteId FROM "DvtSession" WHERE photoNoteId IS NOT NULL').fetchall()}

    # Index VitalLogs of type dvt_timer by timerId and taskLogId
    vitals_by_tid = {}
    vitals_by_tlid = {}
    legacy_vitals = []
    for v in cur.execute('SELECT * FROM "VitalLog" WHERE type = \'dvt_timer\' ORDER BY recordedAt ASC').fetchall():
        vd = dict(v)
        matched_key = False
        if vd.get("extraData"):
            try:
                ed = json.loads(vd["extraData"])
                if ed.get("timerId"):
                    vitals_by_tid[ed["timerId"]] = vd
                    matched_key = True
                if ed.get("taskLogId"):
                    vitals_by_tlid[ed["taskLogId"]] = vd
                    matched_key = True
            except Exception:
                pass
        if not matched_key:
            legacy_vitals.append(vd)

    # 1. Running ActiveTimers
    for t in cur.execute('SELECT * FROM "ActiveTimer" WHERE timerType IN (\'dvt_care\', \'dvt_timer\')').fetchall():
        td = dict(t)
        if td["id"] in existing_timer_ids:
            continue
        pid = td.get("photoNoteId")
        if pid in existing_photo_ids:
            pid = None
        cur.execute(
            """INSERT OR IGNORE INTO "DvtSession" (
                "id","timerId","status","legSide","taskTitle","scheduleId","templateId","occurrenceTime",
                "starterId","startedAt","photoNoteId","emergencyReason","isLegacy","createdAt","updatedAt"
            ) VALUES (?,?,'RUNNING',?,?,?,?,?,?,?,?,?,0,?,?)""",
            (
                f"dvts_{uuid.uuid4().hex[:20]}",
                td["id"],
                norm_leg(td.get("legSide")),
                td.get("taskTitle") or "مراقبت DVT",
                valid_schedule(td.get("scheduleId")),
                td.get("templateId"),
                td.get("occurrenceTime"),
                valid_user(td.get("nurseId")),
                td["startTime"],
                pid,
                td.get("emergencyReason"),
                td.get("createdAt") or now_ms,
                now_ms,
            ),
        )
        existing_timer_ids.add(td["id"])
        if pid:
            existing_photo_ids.add(pid)

    # 2. Group TimerEvents by timerId
    events_by_tid: dict[str, dict[str, dict]] = {}
    for ev in cur.execute('SELECT * FROM "TimerEvent" ORDER BY createdAt ASC').fetchall():
        ed = dict(ev)
        events_by_tid.setdefault(ed["timerId"], {})[ed["action"]] = ed

    for tid, acts in events_by_tid.items():
        if tid in existing_timer_ids:
            continue
        tl = cur.execute('SELECT * FROM "TaskLog" WHERE timerId = ?', (tid,)).fetchone()
        tl_d = dict(tl) if tl else None
        vl_d = vitals_by_tid.get(tid) or (vitals_by_tlid.get(tl_d["id"]) if tl_d else None)
        base = acts.get("RECOVER") or acts.get("STOP") or acts.get("UNDO") or acts.get("CANCEL") or acts.get("START")
        start_ev = acts.get("START") or base

        if "UNDO" in acts and not tl_d:
            status = "UNDONE"
        elif "RECOVER" in acts and tl_d:
            status = "RECOVERED"
        elif "STOP" in acts and tl_d:
            status = "COMPLETED"
        elif "CANCEL" in acts:
            status = "CANCELLED"
        else:
            status = "INCOMPLETE_REVIEW"

        started_at = (tl_d and tl_d.get("startedAt")) or start_ev["startedAt"]
        ended_at = (
            (tl_d and tl_d.get("completedAt"))
            or (acts.get("STOP") and acts["STOP"]["createdAt"])
            or (acts.get("CANCEL") and acts["CANCEL"]["createdAt"])
            or (acts.get("UNDO") and acts["UNDO"]["createdAt"])
            or base["createdAt"]
        )
        dur = (
            (tl_d and tl_d.get("durationSeconds"))
            or (vl_d and vl_d.get("valueNum") is not None and int(round(vl_d["valueNum"])))
            or base.get("durationSeconds")
        )
        orig_dur = (acts.get("STOP") or acts.get("RECOVER") or base).get("durationSeconds") or dur
        photo_id = base.get("photoNoteId") or start_ev.get("photoNoteId")
        if photo_id in existing_photo_ids:
            photo_id = None
        tl_id = tl_d["id"] if (tl_d and tl_d["id"] not in existing_task_ids) else None
        vl_id = vl_d["id"] if (vl_d and vl_d["id"] not in existing_vital_ids) else None

        leg = norm_leg((tl_d and tl_d.get("legSide")) or base.get("legSide") or start_ev.get("legSide"))
        starter = valid_user((tl_d and tl_d.get("startedById")) or base.get("starterId") or start_ev.get("actorId"))
        finisher = valid_user((tl_d and tl_d.get("nurseId")) or (acts.get("STOP") or acts.get("CANCEL") or base).get("actorId"))
        cancel_reason = acts.get("CANCEL", {}).get("cancelReason") if "CANCEL" in acts else None
        rec_ev = acts.get("RECOVER")

        cur.execute(
            """INSERT OR IGNORE INTO "DvtSession" (
                "id","timerId","status","legSide","taskTitle","scheduleId","templateId","occurrenceTime",
                "starterId","finisherId","startedAt","endedAt","durationSeconds","originalDurationSeconds",
                "photoNoteId","taskLogId","vitalLogId","emergencyReason","cancelReason",
                "recoveredAt","recoveredById","recoveryReason","isLegacy","needsReview","notes","createdAt","updatedAt"
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?)""",
            (
                f"dvts_{uuid.uuid4().hex[:20]}",
                tid,
                status,
                leg,
                (tl_d and tl_d.get("taskTitle")) or base.get("taskTitle") or "مراقبت DVT",
                valid_schedule((tl_d and tl_d.get("scheduleId")) or base.get("scheduleId")),
                (tl_d and tl_d.get("templateId")) or base.get("templateId"),
                (tl_d and tl_d.get("occurrenceTime")) or base.get("occurrenceTime"),
                starter,
                finisher,
                started_at,
                ended_at,
                dur,
                orig_dur,
                photo_id,
                tl_id,
                vl_id,
                (tl_d and tl_d.get("emergencyReason")) or base.get("emergencyReason"),
                cancel_reason,
                (tl_d and tl_d.get("recoveredAt")) or (rec_ev and rec_ev["createdAt"]),
                (tl_d and tl_d.get("recoveredById")) or (rec_ev and rec_ev["actorId"]),
                (tl_d and tl_d.get("recoveryReason")) or (rec_ev and rec_ev.get("notes")),
                1 if status == "INCOMPLETE_REVIEW" else 0,
                tl_d.get("notes") if tl_d else None,
                start_ev["createdAt"],
                now_ms,
            ),
        )
        existing_timer_ids.add(tid)
        if tl_id:
            existing_task_ids.add(tl_id)
        if vl_id:
            existing_vital_ids.add(vl_id)
        if photo_id:
            existing_photo_ids.add(photo_id)

    # 3. Legacy DVT TaskLogs (pre-V2 without TimerEvent) — match closest unmatched legacy VitalLog within 10s
    used_legacy_vitals = set(existing_vital_ids)
    for tl in cur.execute(
        'SELECT * FROM "TaskLog" WHERE status = \'DONE\' AND (legSide IS NOT NULL OR notes LIKE \'%مراقبت DVT%\') ORDER BY completedAt ASC'
    ).fetchall():
        tld = dict(tl)
        if tld["id"] in existing_task_ids:
            continue
        if tld.get("timerId") and tld["timerId"] in existing_timer_ids:
            continue
        # Match closest legacy VitalLog within 10 seconds
        best_v = None
        best_diff = 10_000
        tl_ms = tld["completedAt"] if isinstance(tld["completedAt"], (int, float)) else None
        if tl_ms is not None:
            for lv in legacy_vitals:
                if lv["id"] in used_legacy_vitals:
                    continue
                lv_ms = lv["recordedAt"] if isinstance(lv["recordedAt"], (int, float)) else None
                if lv_ms is not None and abs(lv_ms - tl_ms) <= best_diff:
                    best_diff = abs(lv_ms - tl_ms)
                    best_v = lv

        dur = tld.get("durationSeconds")
        if dur is None and best_v and best_v.get("valueNum") is not None:
            dur = int(round(best_v["valueNum"]))
        started_at = tld.get("startedAt")
        if started_at is None and tl_ms is not None and dur:
            started_at = tl_ms - dur * 1000
        if started_at is None:
            started_at = tld["completedAt"]

        leg = norm_leg(tld.get("legSide"))
        vl_id = best_v["id"] if best_v else None
        if vl_id:
            used_legacy_vitals.add(vl_id)
            existing_vital_ids.add(vl_id)

        cur.execute(
            """INSERT OR IGNORE INTO "DvtSession" (
                "id","timerId","status","legSide","taskTitle","scheduleId","templateId","occurrenceTime",
                "starterId","finisherId","startedAt","endedAt","durationSeconds","originalDurationSeconds",
                "taskLogId","vitalLogId","isLegacy","needsReview","notes","createdAt","updatedAt"
            ) VALUES (?,?,'COMPLETED',?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?)""",
            (
                f"dvts_{uuid.uuid4().hex[:20]}",
                tld.get("timerId"),
                leg,
                tld.get("taskTitle") or "مراقبت DVT",
                valid_schedule(tld.get("scheduleId")),
                tld.get("templateId"),
                tld.get("occurrenceTime"),
                valid_user(tld.get("startedById") or tld.get("nurseId")),
                valid_user(tld.get("nurseId")),
                started_at,
                tld["completedAt"],
                dur,
                dur,
                tld["id"],
                vl_id,
                1 if dur is None else 0,
                tld.get("notes"),
                tld.get("createdAt") or tld["completedAt"],
                now_ms,
            ),
        )
        existing_task_ids.add(tld["id"])

    # 4. Remaining unmatched legacy dvt_timer VitalLogs (preserve unknown legSide — NEVER guess!)
    for lv in legacy_vitals:
        if lv["id"] in used_legacy_vitals or lv["id"] in existing_vital_ids:
            continue
        dur = int(round(lv["valueNum"])) if lv.get("valueNum") is not None else None
        rec_ms = lv["recordedAt"] if isinstance(lv["recordedAt"], (int, float)) else None
        started_at = (rec_ms - dur * 1000) if (rec_ms is not None and dur) else lv["recordedAt"]
        cur.execute(
            """INSERT OR IGNORE INTO "DvtSession" (
                "id","status","legSide","taskTitle","starterId","finisherId",
                "startedAt","endedAt","durationSeconds","originalDurationSeconds",
                "vitalLogId","isLegacy","needsReview","notes","createdAt","updatedAt"
            ) VALUES (?,'COMPLETED','unknown','مراقبت DVT (سابقه)',?,?,?,?,?,?,?,1,?,?,?,?)""",
            (
                f"dvts_{uuid.uuid4().hex[:20]}",
                valid_user(lv.get("nurseId")),
                valid_user(lv.get("nurseId")),
                started_at,
                lv["recordedAt"],
                dur,
                dur,
                lv["id"],
                1 if dur is None else 0,
                lv.get("valueText"),
                lv.get("createdAt") or lv["recordedAt"],
                now_ms,
            ),
        )
        existing_vital_ids.add(lv["id"])
    db.row_factory = None


HR_ADDITIVE_COLUMNS = {
    "BankAccount": {
        "fingerprint": "TEXT",
        "created": "DATETIME",
    },
    "HrRequest": {
        "reviewedAt": "DATETIME",
        "overrideReason": "TEXT",
        "overrideActor": "TEXT",
    },
    "AdvanceRequest": {
        "approvedAmount": "BIGINT",
    },
    "LoanRequest": {
        "approvedAmount": "BIGINT",
        "repaymentStartMonth": "TEXT",
    },
    "SalaryConfig": {
        "legacyKind": "TEXT NOT NULL DEFAULT 'LEGACY_MONTHLY'",
    },
    "PayrollRecord": {
        "calculationMode": "TEXT NOT NULL DEFAULT 'LEGACY_MONTHLY'",
        "payableDays": "INTEGER NOT NULL DEFAULT 0",
        "leaveDays": "INTEGER NOT NULL DEFAULT 0",
        "deductions": "BIGINT NOT NULL DEFAULT 0",
        "carryForwardDebt": "BIGINT NOT NULL DEFAULT 0",
    },
}


def _verify_hr_structure(db, files):
    """IF NOT EXISTS can silently accept a partial table or wrong index.
    Compare the upgraded schema to a fresh install before committing any writes.
    """
    required = {f"2.5.{i}" for i in range(6)}
    if not required.issubset({p.stem for p in files}):
        raise RuntimeError("Missing HR migration files")

    def structure(conn, table):
        columns = {(r[1], r[2].upper(), r[3], r[5])
                   for r in conn.execute(f'PRAGMA table_info("{table}")')}
        foreign_keys = {r[2:] for r in conn.execute(f'PRAGMA foreign_key_list("{table}")')}
        indexes = {(r[1], r[2], r[4], tuple(c[2] for c in conn.execute(
            "SELECT * FROM pragma_index_info(?) ORDER BY seqno", (r[1],))))
            for r in conn.execute(f'PRAGMA index_list("{table}")') if r[3] == "c"}
        return columns, foreign_keys, indexes

    reference = sqlite3.connect(":memory:")
    try:
        for path in files:
            if path.stem == "2.5.3":
                _migrate_hr_additive_columns(reference)
            reference.executescript(path.read_text())
        for table, in reference.execute("SELECT name FROM sqlite_master WHERE type='table'"):
            expected = structure(reference, table)
            actual = structure(db, table)
            for kind, wanted, found in zip(("columns", "foreign keys", "indexes"), expected, actual):
                if not wanted.issubset(found):
                    raise RuntimeError(f"Incompatible HR {kind} in {table}")
        for name, sql in reference.execute("SELECT name,sql FROM sqlite_master WHERE type='trigger'"):
            row = db.execute("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?", (name,)).fetchone()
            if not row or row[0].split() != sql.split():
                raise RuntimeError(f"Incompatible HR trigger {name}")
    finally:
        reference.close()


def _migrate_hr_additive_columns(db: sqlite3.Connection):
    """Idempotently add v2.5.3+ columns on existing HR tables and relax PayrollRecord.configId."""
    pr_info = db.execute('PRAGMA table_info("PayrollRecord")').fetchall()
    config_col = next((row for row in pr_info if row[1] == "configId"), None)
    if config_col is not None and config_col[3] == 1:
        # Legacy v2.5.2 DB had PayrollRecord.configId NOT NULL. Rebuild preserving exact rowids and data.
        existing_cols = [row[1] for row in pr_info]
        db.execute("DROP TRIGGER IF EXISTS payroll_lock")
        db.execute("DROP TRIGGER IF EXISTS payroll_no_delete_locked")
        db.execute("""CREATE TABLE "PayrollRecord__new" (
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
            "calculationMode" TEXT NOT NULL DEFAULT 'LEGACY_MONTHLY',
            "payableDays" INTEGER NOT NULL DEFAULT 0,
            "leaveDays" INTEGER NOT NULL DEFAULT 0,
            "deductions" BIGINT NOT NULL DEFAULT 0,
            "carryForwardDebt" BIGINT NOT NULL DEFAULT 0,
            CONSTRAINT "PayrollRecord_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Personnel" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
            CONSTRAINT "PayrollRecord_month_fkey" FOREIGN KEY ("month") REFERENCES "PayrollPeriod" ("month") ON DELETE RESTRICT ON UPDATE CASCADE,
            CONSTRAINT "PayrollRecord_configId_fkey" FOREIGN KEY ("configId") REFERENCES "SalaryConfig" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
        )""")
        copy_cols = ", ".join(f'"{c}"' for c in existing_cols)
        db.execute(
            f'INSERT INTO "PayrollRecord__new" (rowid, {copy_cols}) '
            f'SELECT rowid, {copy_cols} FROM "PayrollRecord" ORDER BY rowid'
        )
        db.execute('DROP TABLE "PayrollRecord"')
        db.execute('ALTER TABLE "PayrollRecord__new" RENAME TO "PayrollRecord"')
        db.execute('CREATE INDEX IF NOT EXISTS "PayrollRecord_configId_idx" ON "PayrollRecord"("configId")')
        db.execute('CREATE UNIQUE INDEX IF NOT EXISTS "PayrollRecord_personId_month_key" ON "PayrollRecord"("personId", "month")')

    for table, cols in HR_ADDITIVE_COLUMNS.items():
        existing = {row[1] for row in db.execute(f'PRAGMA table_info("{table}")')}
        if not existing:
            continue
        for name, sql_type in cols.items():
            if name not in existing:
                db.execute(f'ALTER TABLE "{table}" ADD COLUMN "{name}" {sql_type}')


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("--backup-dir", type=Path, default=None)
    args = parser.parse_args()
    migrate(args.database, backup_dir=args.backup_dir)
