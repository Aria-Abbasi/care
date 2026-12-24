"""Exercise Care's actual migration, triggers, partial-upgrade compatibility, and encrypted portable backup."""
import base64
import json
import os
import shutil
import sqlite3
import subprocess
import sys
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

db = Path(sys.argv[1])
assert str(db).startswith('/tmp/care-tests.') and db.name == 'hr252.ts.db'
root = db.parent

# A broken partial schema must fail before commit, including earlier changes.
partial = root / "broken-hr.db"
shutil.copy2(root / "clinical.db", partial)
with sqlite3.connect(partial) as conn:
    conn.executescript("""
        DROP TABLE BankAccount;
        CREATE TABLE BankAccount(id TEXT);
        INSERT INTO BankAccount VALUES('synthetic');
        DROP TRIGGER snapshot_no_update;
    """)
    before = list(conn.iterdump())
failed = subprocess.run([sys.executable, "-B", "scripts/migrate_v2.py", partial],
                        capture_output=True, text=True)
assert failed.returncode and "Incompatible HR columns in BankAccount" in failed.stderr, failed.stderr
with sqlite3.connect(partial) as conn:
    assert list(conn.iterdump()) == before
    assert conn.execute("PRAGMA integrity_check").fetchall() == [("ok",)]

# 1. Verify idempotent re-run of migrate_v2.py
for _ in range(2):
    subprocess.run([sys.executable, '-B', 'scripts/migrate_v2.py', db], check=True)

# 2. Verify foreign keys & all append-only/lock triggers
with sqlite3.connect(db) as conn:
    assert not conn.execute('pragma foreign_key_check').fetchall()
    # Ensure FinalSettlement trigger is registered and actively blocks updates/deletes
    triggers = {
        r[0]
        for r in conn.execute("SELECT name FROM sqlite_master WHERE type='trigger'")
    }
    assert 'FinalSettlement_no_update' in triggers
    assert 'FinalSettlement_no_delete' in triggers
    for sql in [
        "DELETE FROM Payment",
        "UPDATE Payment SET amount=0",
        "UPDATE PayslipSnapshot SET content='{}'",
        "DELETE FROM PayslipSnapshot",
        "UPDATE Recovery SET amount=0",
        "DELETE FROM Recovery",
        "UPDATE DailySalaryRate SET dailyRate=0",
        "DELETE FROM DailySalaryRate",
        "UPDATE HrAdjustment SET amount=0",
        "DELETE FROM HrAdjustment",
        "UPDATE HrAudit SET action='tampered'",
        "DELETE FROM HrAudit",
        "DELETE FROM PayrollRecord WHERE status IN ('FINALIZED', 'PAID')",
        "UPDATE PayrollRecord SET net=0 WHERE status IN ('FINALIZED', 'PAID')",
    ]:
        try:
            conn.execute(sql)
        except sqlite3.IntegrityError:
            continue
        raise AssertionError(f"Expected trigger abort for: {sql}")

# 3. Simulate a legacy v2.5.2 database (PayrollRecord.configId NOT NULL, missing v2.5.3 tables/columns)
# and verify migrate_v2.py upgrades it cleanly and idempotently while preserving rows!
legacy_db = root / 'legacy-252.db'
shutil.copy2(root / 'clinical.db', legacy_db)
with sqlite3.connect(legacy_db) as lconn:
    lconn.executescript("""
        DROP TRIGGER IF EXISTS payroll_lock;
        DROP TRIGGER IF EXISTS payroll_no_delete_locked;
        DROP TRIGGER IF EXISTS DailySalaryRate_no_update;
        DROP TRIGGER IF EXISTS DailySalaryRate_no_delete;
        DROP TRIGGER IF EXISTS HrAdjustment_no_update;
        DROP TRIGGER IF EXISTS HrAdjustment_no_delete;
        DROP TRIGGER IF EXISTS HrAudit_no_update;
        DROP TRIGGER IF EXISTS HrAudit_no_delete;
        DROP TABLE IF EXISTS DailySalaryRate;
        DROP TABLE IF EXISTS HrAdjustment;
        DROP TABLE IF EXISTS HrIdempotency;
        DROP TABLE IF EXISTS PayslipSnapshot;
        DROP TABLE IF EXISTS Recovery;
        DROP TABLE IF EXISTS PayrollRecord;
        CREATE TABLE "PayrollRecord" (
            "id" TEXT NOT NULL PRIMARY KEY,
            "personId" TEXT NOT NULL,
            "month" TEXT NOT NULL,
            "configId" TEXT NOT NULL,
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
        INSERT INTO "User" ("id","username","passwordHash","fullName","role","isActive","createdAt","updatedAt")
          VALUES ('u_leg','legacy_nurse','!','پرستار قدیمی','NURSE',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
        INSERT INTO "Personnel" ("id","userId","firstName","lastName","birth","start")
          VALUES ('p_leg','u_leg','نام','قدیمی','1990-01-01','2020-01-01');
        INSERT INTO "SalaryConfig" ("id","personId","effective","base","allowances","bonus","other","deductions","actor")
          VALUES ('sc_leg','p_leg','2024-01-01',50000000,0,0,0,0,'u_leg');
        INSERT INTO "PayrollPeriod" ("month") VALUES ('2024-01');
        INSERT INTO "PayrollRecord" ("id","personId","month","configId","gross","advances","loans","net","status")
          VALUES ('pr_leg','p_leg','2024-01','sc_leg',50000000,0,0,50000000,'FINALIZED');
    """)
subprocess.run([sys.executable, '-B', 'scripts/verify_migration.py', legacy_db], check=True)
subprocess.run([sys.executable, '-B', 'scripts/migrate_v2.py', legacy_db], check=True)
with sqlite3.connect(legacy_db) as lconn:
    cols = {r[1]: r for r in lconn.execute('PRAGMA table_info("PayrollRecord")')}
    assert cols['configId'][3] == 0, "PayrollRecord.configId must become nullable after migration"
    row = lconn.execute('SELECT id, configId, gross, calculationMode FROM PayrollRecord WHERE id="pr_leg"').fetchone()
    assert row == ('pr_leg', 'sc_leg', 50000000, 'LEGACY_MONTHLY'), f"Unexpected legacy row: {row}"

# 4. Full encrypted portable backup + restore + verify actual BankAccount decryption with CARE_BANK_KEY
uploads = root / 'hr-uploads'
uploads.mkdir()
archive = root / 'hr.enc'
dest = root / 'hr-restored'
for args in [
    ['create', '--db', db, '--uploads', uploads, '--output', archive, '--kind', 'full'],
    ['restore', '--input', archive, '--destination', dest],
]:
    subprocess.run(
        [sys.executable, 'scripts/portable_backup.py', *args],
        check=True,
        input='synthetic-only-passphrase\n',
        text=True,
        env={**os.environ, 'CARE_MEDICAL_DOCS_DIR': str(uploads / 'medical-documents')},
    )

bank_key_hex = os.environ['CARE_BANK_KEY']
aes = AESGCM(bytes.fromhex(bank_key_hex))

with sqlite3.connect(db) as source, sqlite3.connect(dest / 'care.db') as restored:
    for table in [
        'Personnel',
        'BankAccount',
        'DailySalaryRate',
        'HrAdjustment',
        'Payment',
        'PayrollRecord',
        'PayslipSnapshot',
        'HrAudit',
    ]:
        rows = source.execute('SELECT * FROM ' + table).fetchall()
        assert rows and rows == restored.execute('SELECT * FROM ' + table).fetchall(), f"Mismatch in {table}"
    # Verify actual AES-GCM decryption of restored BankAccount rows
    bank_rows = restored.execute('SELECT id, personId, sealed FROM BankAccount').fetchall()
    assert bank_rows, "Expected restored BankAccount rows"
    for acc_id, person_id, sealed in bank_rows:
        raw = base64.b64decode(sealed)
        iv, tag, ct = raw[:12], raw[12:28], raw[28:]
        plain = json.loads(aes.decrypt(iv, ct + tag, f"{person_id}/{acc_id}".encode()).decode())
        assert plain['iban'].startswith('IR') and len(plain['card']) == 16
    assert not restored.execute('pragma foreign_key_check').fetchall()

print('HR migration, triggers, legacy upgrade and encrypted restore passed')
