#!/usr/bin/env python3
"""Comprehensive mandatory tests for CARE v2.5.7 Self-Contained Encrypted Backup & Disaster Recovery.

Covers Test Groups A, B, C, D, E, and F with 100% synthetic data:
  A: Complete disaster recovery on empty replacement server + chained backup & recovery.
  B: Password edge cases, corruption, truncation, tampering, AAD swap, version rejection,
     wrong/missing bank key, interrupted runs, and temp cleanup.
  C: Legacy v1 backward compatibility (with/without HR & key), v2 empty bank accounts,
     database-only vs full, and restore_server.py Cases A/B/C/D/E + dry-run.
  D: Zero plaintext bank/key leakage in archives, manifests, stdout/stderr, and permissions.
  E & F: Exact preservation of every HR/financial and clinical table & uploaded attachment.
"""
import base64
import hashlib
import json
import os
import secrets
import shutil
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time
import zipfile
from contextlib import closing
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

REPO = Path(__file__).resolve().parents[1]
PORTABLE = REPO / "scripts" / "portable_backup.py"
RESTORE_SERVER = REPO / "scripts" / "restore_server.py"
RESTORE_ADMIN = REPO / "scripts" / "restore_admin.py"
MIGRATE = REPO / "scripts" / "migrate_v2.py"

sys.path.insert(0, str(REPO / "scripts"))
import portable_backup as pb  # noqa: E402


def seal_bank(bank_key_hex: str, person_id: str, acc_id: str, iban: str, card: str, number: str) -> str:
    aes = AESGCM(bytes.fromhex(bank_key_hex))
    iv = os.urandom(12)
    payload = json.dumps({"iban": iban, "card": card, "number": number}, separators=(",", ":")).encode("utf-8")
    ct_tag = aes.encrypt(iv, payload, f"{person_id}/{acc_id}".encode("utf-8"))
    ct, tag = ct_tag[:-16], ct_tag[-16:]
    return base64.b64encode(iv + tag + ct).decode("ascii")


def unseal_bank(bank_key_hex: str, person_id: str, acc_id: str, sealed: str) -> dict:
    aes = AESGCM(bytes.fromhex(bank_key_hex))
    raw = base64.b64decode(sealed)
    iv, tag, ct = raw[:12], raw[12:28], raw[28:]
    plain = aes.decrypt(iv, ct + tag, f"{person_id}/{acc_id}".encode("utf-8"))
    return json.loads(plain.decode("utf-8"))


def parse_env(path: Path) -> dict[str, str]:
    out = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        out[k.strip()] = v.strip().strip('"').strip("'")
    return out


def run_create_with_fd(
    db: Path,
    uploads: Path,
    docs: Path,
    output: Path,
    kind: str,
    passphrase: str,
    bank_key_hex: str | None,
    meta_out: Path | None = None,
    format_version: int = 2,
    extra_env: dict | None = None,
) -> subprocess.CompletedProcess:
    cmd = [
        sys.executable,
        "-B",
        str(PORTABLE),
        "create",
        "--db",
        str(db),
        "--uploads",
        str(uploads),
        "--kind",
        kind,
        "--output",
        str(output),
        "--format-version",
        str(format_version),
    ]
    if meta_out is not None:
        cmd += ["--meta-out", str(meta_out)]

    env = {
        "PATH": os.environ.get("PATH", ""),
        "CARE_MEDICAL_DOCS_DIR": str(docs),
        "CARE_APP_VERSION": "2.5.7",
        "PYTHONUTF8": "1",
    }
    if extra_env:
        env.update(extra_env)

    pass_fds = ()
    r_fd = w_fd = None
    if bank_key_hex is not None:
        r_fd, w_fd = os.pipe()
        os.set_inheritable(r_fd, True)
        os.write(w_fd, (bank_key_hex + "\n").encode("utf-8"))
        os.close(w_fd)
        w_fd = None
        cmd += ["--bank-key-fd", str(r_fd)]
        pass_fds = (r_fd,)

    try:
        return subprocess.run(
            cmd,
            input=passphrase + "\n",
            text=True,
            capture_output=True,
            env=env,
            pass_fds=pass_fds,
            timeout=60,
        )
    finally:
        if r_fd is not None:
            os.close(r_fd)
        if w_fd is not None:
            os.close(w_fd)


def build_synthetic_installation(base_db_template: Path, root: Path, bank_key_hex: str):
    """Populate a full synthetic Care installation with clinical, uploads, medical docs, and HR/banking data."""
    db_path = root / "data" / "care.db"
    uploads = root / "uploads"
    docs = uploads / "medical-documents"
    thumbs = docs / "thumbs"
    db_path.parent.mkdir(parents=True, exist_ok=True)
    thumbs.mkdir(parents=True, exist_ok=True)
    shutil.copy2(base_db_template, db_path)

    # Synthetic attachments
    photo_name = "dvt_synthetic_leg_01.jpg"
    photo_bytes = b"\xff\xd8\xff\xe0SYNTHETIC_DVT_PHOTO_BYTES_257" + os.urandom(2048)
    (uploads / photo_name).write_bytes(photo_bytes)

    doc_key = "11111111-2222-3333-4444-555555555555.pdf"
    doc_bytes = b"%PDF-1.4\n%SYNTHETIC_MEDICAL_REPORT_257\n" + os.urandom(4096)
    doc_sha = hashlib.sha256(doc_bytes).hexdigest()
    (docs / doc_key).write_bytes(doc_bytes)

    thumb_key = "11111111-2222-3333-4444-555555555555.thumb.webp"
    thumb_bytes = b"RIFFSYNTHETIC_THUMB_WEBP" + os.urandom(512)
    (thumbs / thumb_key).write_bytes(thumb_bytes)

    # Synthetic bank values (valid test formats, strictly synthetic)
    bank_specs = [
        ("ba_1", "per_1", "بانک ملی آزمایشی", 1, "IR062960000000100324200001", "6037991122334452", "0102030405001"),
        ("ba_2", "per_1", "بانک ملت آزمایشی", 2, "IR820540102680020817909002", "6104331122334459", "0203040506002"),
        ("ba_3", "per_2", "بانک سامان آزمایشی", 1, "IR410120020000008940254994", "6219861122334450", "0304050607003"),
        ("ba_4", "per_2", "بانک پاسارگاد آزمایشی", 2, "IR270190000000110123456001", "5022291122334457", "0405060708004"),
    ]

    now_ms = int(time.time() * 1000)
    with closing(sqlite3.connect(db_path)) as conn:
        conn.execute("PRAGMA foreign_keys=ON")
        # Users
        conn.executemany(
            'INSERT INTO "User" (id, username, passwordHash, fullName, role, isActive, createdAt, updatedAt) VALUES (?,?,?,?,?,1,?,?)',
            [
                ("u_admin", "admin_syn", "$2b$10$synthetic_secret_hash_admin", "مدیر آزمایشی", "ADMIN", now_ms, now_ms),
                ("u_nurse1", "nurse1_syn", "$2b$10$synthetic_secret_hash_n1", "پرستار یکم", "NURSE", now_ms, now_ms),
                ("u_nurse2", "nurse2_syn", "$2b$10$synthetic_secret_hash_n2", "پرستار دوم", "NURSE", now_ms, now_ms),
                ("u_viewer", "viewer_syn", "$2b$10$synthetic_secret_hash_v", "بازدیدکننده", "VIEWER", now_ms, now_ms),
            ],
        )
        # PatientProfile & clinical records
        conn.execute(
            'INSERT INTO "PatientProfile" (id, fullName, age, bloodType, notes, emergencyContact, updatedAt) VALUES (?,?,?,?,?,?,?)',
            ("pat_1", "بیمار آزمایشی", 78, "A+", "یادداشت بالینی آزمایشی", "09120000000", now_ms),
        )
        conn.execute(
            'INSERT INTO "Medication" (id, nameFa, nameEn, dosage, unit, boxNumber, stockCount, lowStockThreshold, isActive, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?,10,1,?,?)',
            ("med_1", "داروی آزمایشی", "TestMed", "5mg", "قرص", "B01", 42, now_ms, now_ms),
        )
        conn.execute(
            'INSERT INTO "Prescription" (id, medicationId, doctorName, prescribedAt, notes, isActive, createdBy, createdAt, updatedAt) VALUES (?,?,?,?,?,1,?,?,?)',
            ("rx_1", "med_1", "دکتر آزمایشی", now_ms, "روزی دو بار", "u_admin", now_ms, now_ms),
        )
        conn.execute('UPDATE "Medication" SET currentPrescriptionId=? WHERE id=?', ("rx_1", "med_1"))
        conn.execute(
            'INSERT INTO "MedicationHistory" (id, medicationId, medicationName, actionType, description, performedBy, createdAt) VALUES (?,?,?,?,?,?,?)',
            ("mh_1", "med_1", "داروی آزمایشی", "CREATED", "ثبت داروی آزمایشی", "u_admin", now_ms),
        )
        conn.execute(
            'INSERT INTO "Schedule" (id, itemType, title, targetTime, category, medicationId, prescriptionId, isActive, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?,1,?,?)',
            ("sch_1", "medication", "مصرف داروی آزمایشی", "08:00", "medication", "med_1", "rx_1", now_ms, now_ms),
        )
        conn.execute(
            'INSERT INTO "TaskLog" (id, scheduleId, taskTitle, nurseId, completedAt, status, notes, medicationId, stockDeducted, createdAt) VALUES (?,?,?,?,?,?,?,?,1,?)',
            ("tl_1", "sch_1", "مصرف داروی آزمایشی", "u_nurse1", now_ms, "DONE", "انجام شد", "med_1", now_ms),
        )
        conn.execute(
            'INSERT INTO "VitalLog" (id, nurseId, recordedAt, type, systolic, diastolic, createdAt) VALUES (?,?,?,?,?,?,?)',
            ("vl_1", "u_nurse1", now_ms, "blood_pressure", 120, 80, now_ms),
        )
        conn.execute(
            'INSERT INTO "ClinicalNote" (id, nurseId, createdAt, category, noteText, photoUrl) VALUES (?,?,?,?,?,?)',
            ("cn_1", "u_nurse1", now_ms, "dvt_leg", "تصویر آزمایشی مراقبت DVT", f"/api/photos/{photo_name}"),
        )
        conn.execute(
            'INSERT INTO "DvtSession" (id, timerId, status, legSide, taskTitle, starterId, finisherId, startedAt, endedAt, durationSeconds, photoNoteId, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
            ("dvts_1", "tmr_1", "COMPLETED", "right", "مراقبت DVT", "u_nurse1", "u_nurse1", now_ms - 1800_000, now_ms, 1800, "cn_1", now_ms, now_ms),
        )
        conn.execute(
            'INSERT INTO "DietRecipe" (id, mealType, title, description, isActive, createdAt, updatedAt) VALUES (?,?,?,?,1,?,?)',
            ("diet_1", "LUNCH", "سوپ آزمایشی", "کم‌نمک", now_ms, now_ms),
        )
        conn.execute(
            'INSERT INTO "MealTimeSlot" (id, name, labelFa, defaultTime, isActive, "order", createdAt, updatedAt) VALUES (?,?,?,?,1,1,?,?)',
            ("meal_1", "lunch", "ناهار", "13:00", now_ms, now_ms),
        )
        conn.execute(
            'INSERT OR IGNORE INTO "MedicalDocumentType" (id, name, slug, isActive, requiresBodyPart, sortOrder, createdAt, updatedAt) VALUES (?,?,?,1,1,1,?,?)',
            ("mdt_ultrasound", "سونوگرافی", "ultrasound", now_ms, now_ms),
        )
        conn.execute(
            'INSERT INTO "MedicalDocument" (id, registrationNumber, documentDate, status, documentTypeId, description, createdById, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?,?,?)',
            ("mdoc_1", "1405-0001", now_ms, "CURRENT", "mdt_ultrasound", "سونوگرافی آزمایشی", "u_admin", now_ms, now_ms),
        )
        conn.execute(
            'INSERT INTO "MedicalDocumentAttachment" (id, documentId, storageKey, thumbKey, originalName, mimeType, sizeBytes, sha256, uploadedById, createdAt) VALUES (?,?,?,?,?,?,?,?,?,?)',
            ("att_1", "mdoc_1", doc_key, thumb_key, "report.pdf", "application/pdf", len(doc_bytes), doc_sha, "u_admin", now_ms),
        )

        # HR & Financial records
        conn.executemany(
            'INSERT INTO "Personnel" (id, userId, firstName, lastName, birth, start) VALUES (?,?,?,?,?,?)',
            [
                ("per_1", "u_nurse1", "سارا", "آزمایشی", "1992-04-10", "2024-03-20"),
                ("per_2", "u_nurse2", "مینا", "نمونه", "1994-08-15", "2024-06-01"),
            ],
        )
        for acc_id, pid, bank, prio, iban, card, num in bank_specs:
            sealed = seal_bank(bank_key_hex, pid, acc_id, iban, card, num)
            fp = hashlib.sha256(f"{pid}:{iban}:{card}:{num}".encode()).hexdigest()
            conn.execute(
                'INSERT INTO "BankAccount" (id, personId, bank, sealed, priority, fingerprint, created) VALUES (?,?,?,?,?,?,?)',
                (acc_id, pid, bank, sealed, prio, fp, now_ms),
            )
        conn.execute(
            'INSERT INTO "EmploymentHistory" (id, personId, action, effective, explanation, actor, submitted) VALUES (?,?,?,?,?,?,?)',
            ("eh_1", "per_1", "HIRE", "2024-03-20", "شروع همکاری", "u_admin", now_ms),
        )
        conn.execute(
            'INSERT INTO "DailySalaryRate" (id, personId, effective, dailyRate, monthlyAllowance, monthlyDeduction, explanation, actor, created) VALUES (?,?,?,?,?,?,?,?,?)',
            ("dsr_1", "per_1", "2025-03-21", 1200000, 2000000, 0, "نرخ روزانه ۱۴۰۴", "u_admin", now_ms),
        )
        conn.execute(
            'INSERT INTO "SalaryConfig" (id, personId, effective, base, allowances, bonus, other, deductions, legacyKind, actor) VALUES (?,?,?,?,?,?,?,?,?,?)',
            ("sc_1", "per_2", "2025-03-21", 30000000, 1000000, 0, 0, 0, "LEGACY_MONTHLY", "u_admin"),
        )
        # Requests: Leave, Advance, Loan + Installments
        conn.executemany(
            'INSERT INTO "HrRequest" (id, personId, submitted, explanation, status, note, reviewer, paid) VALUES (?,?,?,?,?,?,?,?)',
            [
                ("req_leave", "per_1", now_ms, "مرخصی", "APPROVED", "تأیید شد", "u_admin", 0),
                ("req_adv", "per_1", now_ms, "مساعده", "APPROVED", "تأیید شد", "u_admin", 5000000),
                ("req_loan", "per_1", now_ms, "وام ضروری", "APPROVED", "تأیید شد", "u_admin", 12000000),
            ],
        )
        conn.execute('INSERT INTO "LeaveRequest" (id, start, end) VALUES (?,?,?)', ("req_leave", "2025-05-01", "2025-05-02"))
        conn.execute('INSERT INTO "AdvanceRequest" (id, amount, approvedAmount) VALUES (?,?,?)', ("req_adv", 5000000, 5000000))
        conn.execute('INSERT INTO "LoanRequest" (id, amount, approvedAmount, installment, repaymentStartMonth) VALUES (?,?,?,?,?)', ("req_loan", 12000000, 12000000, 4000000, "2025-05"))
        conn.executemany(
            'INSERT INTO "LoanInstallment" (id, loanId, seq, dueMonth, amount) VALUES (?,?,?,?,?)',
            [
                ("li_1", "req_loan", 1, "2025-05", 4000000),
                ("li_2", "req_loan", 2, "2025-06", 4000000),
                ("li_3", "req_loan", 3, "2025-07", 4000000),
            ],
        )
        # Payments + reversal
        conn.execute(
            'INSERT INTO "Payment" (id, personId, requestId, kind, amount, title, location, date, actor, created, reference) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
            ("pay_1", "per_1", "req_adv", "ADVANCE", 5000000, "پرداخت مساعده", "کارت به کارت", "2025-05-05", "u_admin", now_ms, "REF-ADV-1"),
        )
        conn.execute(
            'INSERT INTO "Payment" (id, personId, requestId, kind, amount, title, location, date, actor, created, reference) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
            ("pay_2", "per_1", "req_loan", "LOAN", 12000000, "پرداخت وام", "پایا", "2025-05-06", "u_admin", now_ms, "REF-LOAN-1"),
        )
        conn.execute(
            'INSERT INTO "Payment" (id, personId, requestId, kind, amount, title, location, date, actor, created, reference, reversalOf) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
            ("pay_rev", "per_1", "req_adv", "REVERSAL", -1000000, "اصلاحیه آزمایشی", "سیستمی", "2025-05-07", "u_admin", now_ms, "REF-REV-1", "pay_1"),
        )
        # Payroll + Snapshot + Recovery + Adjustment + Audit
        conn.execute('INSERT INTO "PayrollPeriod" (month) VALUES (?)', ("2025-05",))
        conn.execute(
            'INSERT INTO "PayrollRecord" (id, personId, month, calculationMode, payableDays, leaveDays, gross, advances, loans, deductions, net, carryForwardDebt, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
            ("pr_1", "per_1", "2025-05", "DAILY_RATE", 28, 2, 35600000, 4000000, 4000000, 0, 27600000, 0, "FINALIZED"),
        )
        conn.execute(
            'INSERT INTO "PayslipSnapshot" (id, content, finalized) VALUES (?,?,?)',
            ("pr_1", json.dumps({"month": "2025-05", "net": "27600000", "bankMasked": "••••0001"}), now_ms),
        )
        conn.execute(
            'INSERT INTO "Recovery" (payrollId, requestId, amount) VALUES (?,?,?)',
            ("pr_1", "req_loan", 4000000),
        )
        conn.execute(
            'INSERT INTO "HrAdjustment" (id, personId, month, kind, amount, explanation, actor, created) VALUES (?,?,?,?,?,?,?,?)',
            ("adj_1", "per_1", "2025-05", "BONUS_PAYABLE", 500000, "پاداش آزمایشی", "u_admin", now_ms),
        )
        conn.execute(
            'INSERT INTO "HrAudit" (id, personId, actor, action, target, created) VALUES (?,?,?,?,?,?)',
            ("aud_1", "per_1", "u_admin", "BANK_ADD", "ba_1", now_ms),
        )
        # BackupJob & BackupAudit (must be scrubbed from exported archive!)
        conn.execute(
            'INSERT INTO "BackupJob" (id, ownerId, actor, kind, status, progress, bytes, createdAt, expiresAt) VALUES (?,?,?,?,?,?,?,?,?)',
            ("bj_private", "u_admin", "مدیر", "full", "ready", 100, 1234, now_ms, now_ms + 3600_000),
        )
        conn.execute(
            'INSERT INTO "BackupAudit" (id, jobId, ownerId, actor, action, outcome, detail, createdAt) VALUES (?,?,?,?,?,?,?,?)',
            ("ba_private", "bj_private", "u_admin", "مدیر", "backup_succeeded", "ok", "private_audit_marker", now_ms),
        )
        conn.commit()

    return {
        "db": db_path,
        "uploads": uploads,
        "docs": docs,
        "photo_name": photo_name,
        "photo_bytes": photo_bytes,
        "doc_key": doc_key,
        "doc_bytes": doc_bytes,
        "thumb_key": thumb_key,
        "thumb_bytes": thumb_bytes,
        "bank_specs": bank_specs,
    }


def assert_tables_equal(src_db: Path, dst_db: Path):
    tables = [
        "PatientProfile",
        "Medication",
        "Prescription",
        "MedicationHistory",
        "Schedule",
        "TaskLog",
        "VitalLog",
        "ClinicalNote",
        "DvtSession",
        "DietRecipe",
        "MealTimeSlot",
        "MedicalDocument",
        "MedicalDocumentAttachment",
        "Personnel",
        "BankAccount",
        "EmploymentHistory",
        "DailySalaryRate",
        "SalaryConfig",
        "HrRequest",
        "LeaveRequest",
        "AdvanceRequest",
        "LoanRequest",
        "LoanInstallment",
        "Payment",
        "PayrollPeriod",
        "PayrollRecord",
        "PayslipSnapshot",
        "Recovery",
        "HrAdjustment",
        "HrAudit",
    ]
    with closing(sqlite3.connect(src_db)) as s, closing(sqlite3.connect(dst_db)) as d:
        for tbl in tables:
            s_rows = s.execute(f'SELECT * FROM "{tbl}"').fetchall()
            d_rows = d.execute(f'SELECT * FROM "{tbl}"').fetchall()
            assert s_rows and s_rows == d_rows, f"Table {tbl} mismatch after recovery"
        # Users preserved except passwordHash scrubbed to '!'
        s_users = s.execute('SELECT id, username, fullName, role, isActive FROM "User" ORDER BY id').fetchall()
        d_users = d.execute('SELECT id, username, fullName, role, isActive FROM "User" ORDER BY id').fetchall()
        assert s_users == d_users
        assert all(r[0] == "!" for r in d.execute('SELECT passwordHash FROM "User"').fetchall())
        # Excluded operational backup tables scrubbed
        for excl in ("BackupJob", "BackupPreference", "BackupDownload", "BackupAudit"):
            assert d.execute(f'SELECT COUNT(*) FROM "{excl}"').fetchone()[0] == 0
        assert d.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
        assert d.execute("PRAGMA foreign_key_check").fetchone() is None


def craft_v2_archive(
    out_path: Path,
    passphrase: str,
    mutate_fn,
    base_archive: Path,
):
    """Decrypt a valid v2 archive, apply mutate_fn(zip_entries_dict, archive_id_hex, bank_wrap_aes), re-encrypt."""
    with tempfile.TemporaryDirectory() as tmp:
        raw_zip = Path(tmp) / "orig.zip"
        with base_archive.open("rb") as src, raw_zip.open("wb") as dst:
            pb.decrypt(src, passphrase.encode("utf-8"), dst)
        entries: dict[str, bytes] = {}
        with zipfile.ZipFile(raw_zip, "r") as zf:
            for info in zf.infolist():
                entries[info.filename] = zf.read(info.filename)

        with out_path.open("wb") as sink:
            writer = pb.EncryptedWriter(sink, passphrase.encode("utf-8"), format_version=2)
            archive_id_hex = writer.archive_id.hex()
            if "manifest.json" in entries:
                m = json.loads(entries["manifest.json"])
                m["archiveId"] = archive_id_hex
                entries["manifest.json"] = json.dumps(m).encode("utf-8")
            mutate_fn(entries, archive_id_hex, writer.bank_wrap_aes)
            with zipfile.ZipFile(writer, "w", compression=zipfile.ZIP_STORED) as zout:
                for name, data in entries.items():
                    zi = zipfile.ZipInfo(name)
                    if name == "care.db":
                        zi.compress_type = zipfile.ZIP_DEFLATED
                    zout.writestr(zi, data)
            writer.finish()


def main():
    base_db_arg = Path(sys.argv[1]) if len(sys.argv) > 1 else None
    with tempfile.TemporaryDirectory(prefix="care-v257-tests-") as tmp:
        work = Path(tmp)
        if base_db_arg and base_db_arg.exists():
            template_db = base_db_arg
        else:
            # Build clean schema via prisma db push in temp dir
            template_db = work / "template.db"
            subprocess.run(
                ["npx", "prisma", "db", "push", "--skip-generate"],
                cwd=REPO,
                env={**os.environ, "DATABASE_URL": f"file:{template_db}"},
                check=True,
                capture_output=True,
            )
            subprocess.run([sys.executable, "-B", str(MIGRATE), str(template_db)], check=True, capture_output=True)

        source_key = secrets.token_hex(32)
        source_root = work / "source_server"
        inst = build_synthetic_installation(template_db, source_root, source_key)
        passphrase = "رمز-پشتیبان-آزمایشی-خیلی-قوی-257-🔒!"

        # =====================================================================
        # TEST GROUP A — COMPLETE DISASTER RECOVERY + CHAINED RECOVERY
        # =====================================================================
        bak1 = work / "care-full-v2.carebak"
        meta1 = work / "meta1.json"
        res = run_create_with_fd(
            inst["db"], inst["uploads"], inst["docs"], bak1, "full", passphrase, source_key, meta_out=meta1
        )
        assert res.returncode == 0, f"Create failed: {res.stdout}\n{res.stderr}"
        assert bak1.stat().st_mode & 0o077 == 0
        m1 = json.loads(meta1.read_text(encoding="utf-8"))
        assert m1["formatVersion"] == 2
        assert m1["selfContained"] is True
        assert m1["includesBankRecovery"] is True
        assert m1["bankRecoveryVerified"] is True
        assert m1["verificationStatus"] == "full_verified"
        assert "recoveredBankKeyHex" not in m1
        assert source_key not in meta1.read_text(encoding="utf-8")
        assert source_key not in res.stdout and source_key not in res.stderr

        # Group D privacy check: ZERO plaintext bank details or plaintext bank key in .carebak OR decrypted ZIP!
        raw_bak = bak1.read_bytes()
        assert source_key.encode() not in raw_bak
        assert b"IR062960000000100324200001" not in raw_bak
        assert b"6037991122334452" not in raw_bak
        assert b"synthetic_secret_hash" not in raw_bak
        assert b"private_audit_marker" not in raw_bak
        dec_zip = work / "dec_inspect.zip"
        with bak1.open("rb") as s, dec_zip.open("wb") as d:
            pb.decrypt(s, passphrase.encode("utf-8"), d)
        zip_raw = dec_zip.read_bytes()
        assert source_key.encode() not in zip_raw, "Plaintext CARE_BANK_KEY leaked into decrypted ZIP!"
        assert bytes.fromhex(source_key) not in zip_raw, "Raw CARE_BANK_KEY bytes leaked into decrypted ZIP!"
        assert b"IR062960000000100324200001" not in zip_raw, "Plaintext IBAN leaked into decrypted ZIP!"
        assert b"6037991122334452" not in zip_raw, "Plaintext card leaked into decrypted ZIP!"
        dec_zip.unlink()

        # Copy ONLY bak1 to completely independent empty replacement server (NO .env, NO key, NO DB, NO uploads)
        isolated_bak = work / "only-transfer" / "weekly.carebak"
        isolated_bak.parent.mkdir()
        shutil.copy2(bak1, isolated_bak)
        target1 = work / "empty_replacement_server_1"
        clean_env = {"PATH": os.environ.get("PATH", ""), "PYTHONUTF8": "1"}  # ZERO CARE_BANK_KEY, ZERO JWT_SECRET!

        r_serv1 = subprocess.run(
            [
                sys.executable,
                "-B",
                str(RESTORE_SERVER),
                "--input",
                str(isolated_bak),
                "--app-dir",
                str(target1),
                "--public-origin",
                "https://care1.shop",
                "--json",
            ],
            input=passphrase + "\n",
            text=True,
            capture_output=True,
            env=clean_env,
            timeout=60,
        )
        assert r_serv1.returncode == 0, f"Case B restore failed:\n{r_serv1.stdout}\n{r_serv1.stderr}"
        assert source_key not in r_serv1.stdout and source_key not in r_serv1.stderr
        r1_info = json.loads(r_serv1.stdout)
        assert r1_info["scenario"] == "CASE_B_NEW_SERVER"
        assert r1_info["restored"] is True
        assert r1_info["requiresAdminPasswordReset"] is True
        assert r1_info["bankAccountCount"] == 4
        assert r1_info["bankRecoveryVerified"] is True

        # Verify restored .env permissions & keys
        env1_path = target1 / ".env"
        assert env1_path.stat().st_mode & 0o077 == 0
        env1 = parse_env(env1_path)
        assert env1["CARE_BANK_KEY"] == source_key
        assert len(env1["JWT_SECRET"]) == 64 and env1["JWT_SECRET"] != source_key
        assert env1["CARE_PUBLIC_ORIGIN"] == "https://care1.shop"

        # Verify ALL clinical & HR/financial tables + ALL 4 encrypted bank accounts decrypt to exact originals
        assert_tables_equal(inst["db"], target1 / "data" / "care.db")
        with closing(sqlite3.connect(target1 / "data" / "care.db")) as conn:
            rows = {r[0]: r for r in conn.execute("SELECT id, personId, bank, sealed, priority FROM BankAccount").fetchall()}
            assert len(rows) == 4
            for acc_id, pid, bank, prio, iban, card, num in inst["bank_specs"]:
                row = rows[acc_id]
                assert row[1] == pid and row[2] == bank and row[4] == prio
                plain = unseal_bank(env1["CARE_BANK_KEY"], pid, acc_id, row[3])
                assert plain == {"iban": iban, "card": card, "number": num}

        # Verify ALL uploaded files
        assert (target1 / "uploads" / inst["photo_name"]).read_bytes() == inst["photo_bytes"]
        assert (target1 / "uploads" / "medical-documents" / inst["doc_key"]).read_bytes() == inst["doc_bytes"]
        assert (target1 / "uploads" / "medical-documents" / "thumbs" / inst["thumb_key"]).read_bytes() == inst["thumb_bytes"]

        # Verify restore_admin.py works cleanly on target1/data (which has .restore-manifest.json)
        import restore_admin  # noqa: E402
        restore_admin.initialize(target1 / "data", "admin_syn", "Fresh-Admin-Reset-2026!")
        with closing(sqlite3.connect(target1 / "data" / "care.db")) as conn:
            pw_hash = conn.execute("SELECT passwordHash FROM User WHERE username='admin_syn'").fetchone()[0]
            assert pw_hash.startswith("$2") and len(pw_hash) >= 59

        # Chained Recovery (Steps 21-22): Create a NEW backup from recovered target1 -> restore to empty target2!
        bak2 = work / "chained-v2.carebak"
        pass2 = "Long-Chained-Recovery-Passphrase-2026-" + ("x" * 60)  # 98-char long passphrase
        res2 = run_create_with_fd(
            target1 / "data" / "care.db",
            target1 / "uploads",
            target1 / "uploads" / "medical-documents",
            bak2,
            "full",
            pass2,
            env1["CARE_BANK_KEY"],
        )
        assert res2.returncode == 0, f"Chained backup create failed: {res2.stderr}"
        target2 = work / "empty_replacement_server_2"
        r_serv2 = subprocess.run(
            [sys.executable, "-B", str(RESTORE_SERVER), "--input", str(bak2), "--app-dir", str(target2), "--json"],
            input=pass2 + "\n",
            text=True,
            capture_output=True,
            env=clean_env,
            timeout=60,
        )
        assert r_serv2.returncode == 0, r_serv2.stderr
        env2 = parse_env(target2 / ".env")
        assert env2["CARE_BANK_KEY"] == source_key
        assert env2["JWT_SECRET"] != env1["JWT_SECRET"]
        assert_tables_equal(inst["db"], target2 / "data" / "care.db")
        print("  [PASS] Group A + E + F: Full disaster recovery, bank decryption, admin recovery & chained recovery")

        # =====================================================================
        # TEST GROUP B — PASSWORD, TAMPERING, CORRUPTION & KEY SAFEGUARDS
        # =====================================================================
        # Wrong, empty, short passwords
        for bad_pw in ("wrong-passphrase-1234", "", "short123"):
            vr = subprocess.run(
                [sys.executable, "-B", str(PORTABLE), "verify", "--input", str(bak1)],
                input=bad_pw + "\n",
                text=True,
                capture_output=True,
            )
            assert vr.returncode != 0

        # Corrupted / truncated / trailing archive
        for idx, mutated in enumerate([raw_bak[:-15], raw_bak + b"\x00", raw_bak[:80] + bytes([raw_bak[80] ^ 0xFF]) + raw_bak[81:]]):
            bad_file = work / f"corrupt_{idx}.carebak"
            bad_file.write_bytes(mutated)
            vr = subprocess.run(
                [sys.executable, "-B", str(PORTABLE), "verify", "--input", str(bad_file)],
                input=passphrase + "\n",
                text=True,
                capture_output=True,
            )
            assert vr.returncode != 0

        # Future unsupported version CAREPORT3
        future = work / "future.carebak"
        future.write_bytes(b"CAREPORT3" + raw_bak[9:])
        vr = subprocess.run(
            [sys.executable, "-B", str(PORTABLE), "verify", "--input", str(future)],
            input=passphrase + "\n",
            text=True,
            capture_output=True,
        )
        assert vr.returncode != 0 and "UNSUPPORTED_VERSION" in vr.stderr

        # Crafted structural tamper tests: missing manifest, missing DB, missing bank-recovery,
        # modified bank-recovery, swapped bank-recovery (AAD mismatch), invalid metadata
        def check_tamper(name: str, mutator):
            t_path = work / f"tamper_{name}.carebak"
            craft_v2_archive(t_path, passphrase, mutator, bak1)
            vr = subprocess.run(
                [sys.executable, "-B", str(PORTABLE), "verify", "--input", str(t_path)],
                input=passphrase + "\n",
                text=True,
                capture_output=True,
            )
            assert vr.returncode != 0, f"Expected tamper '{name}' to fail verification!"

        check_tamper("no_manifest", lambda e, _aid, _aes: e.pop("manifest.json"))
        check_tamper("no_db", lambda e, _aid, _aes: e.pop("care.db"))
        check_tamper("missing_bank_entry", lambda e, _aid, _aes: e.pop("bank-recovery.json"))

        def strip_bank_and_flag(e, _aid, _aes):
            e.pop("bank-recovery.json")
            m = json.loads(e["manifest.json"])
            m["includesBankRecovery"] = False
            m["selfContained"] = False
            m.pop("bankRecoverySha256", None)
            e["manifest.json"] = json.dumps(m).encode("utf-8")

        check_tamper("v2_bank_rows_without_recovery", strip_bank_and_flag)

        def modify_bank_ct(e, _aid, _aes):
            env_obj = json.loads(e["bank-recovery.json"])
            ct = bytearray(base64.b64decode(env_obj["ciphertext"]))
            ct[0] ^= 0x01
            env_obj["ciphertext"] = base64.b64encode(bytes(ct)).decode("ascii")
            new_bytes = json.dumps(env_obj).encode("utf-8")
            e["bank-recovery.json"] = new_bytes
            m = json.loads(e["manifest.json"])
            m["bankRecoverySha256"] = hashlib.sha256(new_bytes).hexdigest()
            e["manifest.json"] = json.dumps(m).encode("utf-8")

        check_tamper("modified_bank_recovery", modify_bank_ct)

        # Swapped bank-recovery.json from bak1 into a new archive_id -> AAD binding must reject!
        def swap_bank_recovery(e, aid, _aes):
            # Keep original bank-recovery.json (which was bound to bak1's archiveId), even if sha matches!
            env_obj = json.loads(e["bank-recovery.json"])
            env_obj["archiveId"] = aid  # spoof outer field, AAD still mismatches!
            new_bytes = json.dumps(env_obj).encode("utf-8")
            e["bank-recovery.json"] = new_bytes
            m = json.loads(e["manifest.json"])
            m["bankRecoverySha256"] = hashlib.sha256(new_bytes).hexdigest()
            e["manifest.json"] = json.dumps(m).encode("utf-8")

        check_tamper("swapped_bank_recovery_aad", swap_bank_recovery)

        def bad_metadata(e, _aid, _aes):
            m = json.loads(e["manifest.json"])
            m["selfContained"] = False
            e["manifest.json"] = json.dumps(m).encode("utf-8")

        check_tamper("invalid_metadata", bad_metadata)

        # Wrong / missing / JWT-conflicting CARE_BANK_KEY during creation when BankAccount rows exist
        wrong_key = secrets.token_hex(32)
        for label, bkey, xenv in [
            ("wrong_key", wrong_key, None),
            ("missing_key", None, None),
            ("jwt_conflict", source_key, {"JWT_SECRET": source_key}),
        ]:
            out_fail = work / f"fail_{label}.carebak"
            rf = run_create_with_fd(
                inst["db"], inst["uploads"], inst["docs"], out_fail, "full", passphrase, bkey, extra_env=xenv
            )
            assert rf.returncode != 0, f"Expected creation to fail for {label}"
            assert not out_fail.exists(), f"Partial archive left behind for {label}"

        print("  [PASS] Group B: Passwords, corruption, tampering, AAD binding, version & key safeguards")

        # =====================================================================
        # TEST GROUP C — COMPATIBILITY (LEGACY v1, 0 BANK ROWS, DB-ONLY, CASES A-E)
        # =====================================================================
        # 1. Legacy v1 archive WITH HR bank accounts
        legacy_v1 = work / "legacy-v1-hr.carebak"
        lv1_res = run_create_with_fd(
            inst["db"], inst["uploads"], inst["docs"], legacy_v1, "full", passphrase, source_key, format_version=1
        )
        assert lv1_res.returncode == 0, lv1_res.stderr

        # Verify legacy v1 WITHOUT key -> clearly reports legacy_bank_key_required & selfContained=False
        v_no_key = subprocess.run(
            [sys.executable, "-B", str(PORTABLE), "verify", "--input", str(legacy_v1), "--json"],
            input=passphrase + "\n",
            text=True,
            capture_output=True,
            check=True,
        )
        v_no_key_json = json.loads(v_no_key.stdout)
        assert v_no_key_json["formatVersion"] == 1
        assert v_no_key_json["legacy"] is True
        assert v_no_key_json["selfContained"] is False
        assert v_no_key_json["verificationStatus"] == "legacy_bank_key_required"

        # Restore legacy v1 on new server WITHOUT key -> MUST refuse cleanly!
        leg_target_fail = work / "legacy_fail_target"
        r_leg_fail = subprocess.run(
            [sys.executable, "-B", str(RESTORE_SERVER), "--input", str(legacy_v1), "--app-dir", str(leg_target_fail)],
            input=passphrase + "\n",
            text=True,
            capture_output=True,
            env=clean_env,
        )
        assert r_leg_fail.returncode != 0 and not (leg_target_fail / "data" / "care.db").exists()

        # Restore legacy v1 WITH retained matching CARE_BANK_KEY file -> succeeds!
        key_file = work / "retained.key"
        key_file.write_text(source_key + "\n", encoding="utf-8")
        os.chmod(key_file, 0o600)
        leg_target_ok = work / "legacy_ok_target"
        r_leg_ok = subprocess.run(
            [
                sys.executable,
                "-B",
                str(RESTORE_SERVER),
                "--input",
                str(legacy_v1),
                "--app-dir",
                str(leg_target_ok),
                "--legacy-bank-key-file",
                str(key_file),
                "--json",
            ],
            input=passphrase + "\n",
            text=True,
            capture_output=True,
            env=clean_env,
        )
        assert r_leg_ok.returncode == 0, r_leg_ok.stderr
        assert parse_env(leg_target_ok / ".env")["CARE_BANK_KEY"] == source_key

        # 2. Database-only v2 backup -> includes bank recovery, selfContained=False, bank_verified
        db_only_bak = work / "db-only-v2.carebak"
        db_only_meta = work / "db-only-meta.json"
        dbo_res = run_create_with_fd(
            inst["db"], inst["uploads"], inst["docs"], db_only_bak, "database", passphrase, source_key, meta_out=db_only_meta
        )
        assert dbo_res.returncode == 0, dbo_res.stderr
        dbo_m = json.loads(db_only_meta.read_text(encoding="utf-8"))
        assert dbo_m["includesBankRecovery"] is True
        assert dbo_m["selfContained"] is False
        assert dbo_m["verificationStatus"] == "bank_verified"

        # 3. Format v2 with 0 bank accounts -> still embeds bank key & selfContained=True!
        zero_bank_db = work / "zero_bank.db"
        shutil.copy2(template_db, zero_bank_db)
        with closing(sqlite3.connect(zero_bank_db)) as conn:
            conn.execute(
                'INSERT INTO "User" (id, username, passwordHash, fullName, role, isActive, createdAt, updatedAt) VALUES (?,?,?,?,?,1,0,0)',
                ("u_z", "zadmin", "hash", "مدیر", "ADMIN"),
            )
            conn.commit()
        zero_bak = work / "zero-bank-v2.carebak"
        zero_meta = work / "zero-bank-meta.json"
        z_res = run_create_with_fd(
            zero_bank_db, inst["uploads"], inst["docs"], zero_bak, "full", passphrase, source_key, meta_out=zero_meta
        )
        assert z_res.returncode == 0, z_res.stderr
        zm = json.loads(zero_meta.read_text(encoding="utf-8"))
        assert zm["selfContained"] is True and zm["includesBankRecovery"] is True and zm["bankAccountCount"] == 0

        # 4. Existing server Cases A, C, D, E + dry-run on restore_server.py
        # Case A: target1 already has matching CARE_BANK_KEY & existing DB
        # Dry-run must NOT modify target1
        before_mtime = (target1 / "data" / "care.db").stat().st_mtime_ns
        dry = subprocess.run(
            [sys.executable, "-B", str(RESTORE_SERVER), "--input", str(bak1), "--app-dir", str(target1), "--dry-run", "--json"],
            input=passphrase + "\n",
            text=True,
            capture_output=True,
            env=clean_env,
        )
        assert dry.returncode == 0, dry.stderr
        assert json.loads(dry.stdout)["scenario"] == "CASE_A_MATCHING_KEY"
        assert (target1 / "data" / "care.db").stat().st_mtime_ns == before_mtime

        # Without --confirm-replace, Case A must refuse to overwrite existing live DB
        refuse_a = subprocess.run(
            [sys.executable, "-B", str(RESTORE_SERVER), "--input", str(bak1), "--app-dir", str(target1)],
            input=passphrase + "\n",
            text=True,
            capture_output=True,
            env=clean_env,
        )
        assert refuse_a.returncode != 0

        # With --confirm-replace, Case A succeeds and creates a pre-restore backup!
        pre_bak_a = work / "pre_bak_a"
        ok_a = subprocess.run(
            [sys.executable, "-B", str(RESTORE_SERVER), "--input", str(bak1), "--app-dir", str(target1), "--pre-restore-backup-dir", str(pre_bak_a), "--confirm-replace", "--json"],
            input=passphrase + "\n",
            text=True,
            capture_output=True,
            env=clean_env,
        )
        assert ok_a.returncode == 0, ok_a.stderr
        ok_a_json = json.loads(ok_a.stdout)
        assert ok_a_json["preRestoreBackupCreated"] is True
        assert list(pre_bak_a.glob("pre-restore-*"))

        # Case C: existing server, different bank key, 0 bank rows -> needs --confirm-key-replace
        case_c_dir = work / "case_c"
        (case_c_dir / "data").mkdir(parents=True)
        shutil.copy2(zero_bank_db, case_c_dir / "data" / "care.db")
        other_key = secrets.token_hex(32)
        (case_c_dir / ".env").write_text(f"CARE_BANK_KEY={other_key}\nJWT_SECRET={secrets.token_hex(32)}\n", encoding="utf-8")
        refuse_c = subprocess.run(
            [sys.executable, "-B", str(RESTORE_SERVER), "--input", str(bak1), "--app-dir", str(case_c_dir), "--confirm-replace"],
            input=passphrase + "\n",
            text=True,
            capture_output=True,
            env=clean_env,
        )
        assert refuse_c.returncode != 0 and "--confirm-key-replace" in refuse_c.stderr
        ok_c = subprocess.run(
            [
                sys.executable,
                "-B",
                str(RESTORE_SERVER),
                "--input",
                str(bak1),
                "--app-dir",
                str(case_c_dir),
                "--pre-restore-backup-dir",
                str(work / "pre_bak_c"),
                "--confirm-replace",
                "--confirm-key-replace",
                "--json",
            ],
            input=passphrase + "\n",
            text=True,
            capture_output=True,
            env=clean_env,
        )
        assert ok_c.returncode == 0, ok_c.stderr
        assert json.loads(ok_c.stdout)["scenario"] == "CASE_C_DIFF_KEY_NO_BANK_DATA"
        assert parse_env(case_c_dir / ".env")["CARE_BANK_KEY"] == source_key

        # Case D: existing server, different bank key, EXISTING bank rows -> refuses even with --confirm-key-replace!
        case_d_dir = work / "case_d"
        build_synthetic_installation(template_db, case_d_dir, other_key)
        (case_d_dir / ".env").write_text(f"CARE_BANK_KEY={other_key}\nJWT_SECRET={secrets.token_hex(32)}\n", encoding="utf-8")
        refuse_d = subprocess.run(
            [
                sys.executable,
                "-B",
                str(RESTORE_SERVER),
                "--input",
                str(bak1),
                "--app-dir",
                str(case_d_dir),
                "--confirm-replace",
                "--confirm-key-replace",
            ],
            input=passphrase + "\n",
            text=True,
            capture_output=True,
            env=clean_env,
        )
        assert refuse_d.returncode != 0 and "--confirm-full-replacement" in refuse_d.stderr
        # Destination bank key & DB untouched after refusal!
        assert parse_env(case_d_dir / ".env")["CARE_BANK_KEY"] == other_key

        # Controlled full replacement with explicit --confirm-full-replacement creates safety backup & restores!
        pre_bak_d = work / "pre_bak_d"
        ok_d = subprocess.run(
            [
                sys.executable,
                "-B",
                str(RESTORE_SERVER),
                "--input",
                str(bak1),
                "--app-dir",
                str(case_d_dir),
                "--pre-restore-backup-dir",
                str(pre_bak_d),
                "--confirm-replace",
                "--confirm-full-replacement",
                "--json",
            ],
            input=passphrase + "\n",
            text=True,
            capture_output=True,
            env=clean_env,
        )
        assert ok_d.returncode == 0, ok_d.stderr
        ok_d_json = json.loads(ok_d.stdout)
        assert ok_d_json["scenario"] == "CASE_D_DIFF_KEY_EXISTING_BANK_DATA"
        assert ok_d_json["preRestoreBackupCreated"] is True
        saved_d = list(pre_bak_d.glob("pre-restore-*"))
        assert saved_d and (saved_d[0] / ".env").exists()
        assert parse_env(case_d_dir / ".env")["CARE_BANK_KEY"] == source_key

        # Case E: newer existing records detected -> --confirm-replace ALONE must be rejected!
        future_ts = int(time.time() * 1000) + 3_600_000
        with closing(sqlite3.connect(target1 / "data" / "care.db")) as conn:
            conn.execute('UPDATE "TaskLog" SET createdAt=?', (future_ts,))
            conn.commit()
        dry_e = subprocess.run(
            [sys.executable, "-B", str(RESTORE_SERVER), "--input", str(bak1), "--app-dir", str(target1), "--dry-run", "--json"],
            input=passphrase + "\n",
            text=True,
            capture_output=True,
            env=clean_env,
        )
        assert dry_e.returncode == 0 and json.loads(dry_e.stdout)["newerLiveRecordsDetected"] is True
        refuse_e = subprocess.run(
            [sys.executable, "-B", str(RESTORE_SERVER), "--input", str(bak1), "--app-dir", str(target1), "--confirm-replace"],
            input=passphrase + "\n",
            text=True,
            capture_output=True,
            env=clean_env,
        )
        assert refuse_e.returncode != 0 and "NEWER_RECORDS_CONFLICT" in refuse_e.stderr
        ok_e = subprocess.run(
            [
                sys.executable,
                "-B",
                str(RESTORE_SERVER),
                "--input",
                str(bak1),
                "--app-dir",
                str(target1),
                "--pre-restore-backup-dir",
                str(work / "pre_bak_e"),
                "--confirm-replace",
                "--confirm-overwrite-newer",
                "--json",
            ],
            input=passphrase + "\n",
            text=True,
            capture_output=True,
            env=clean_env,
        )
        assert ok_e.returncode == 0, ok_e.stderr

        # Missing .env with existing BankAccount rows encrypted under a different key -> must classify as Case D!
        missing_env_dir = work / "missing_env_bank"
        build_synthetic_installation(template_db, missing_env_dir, other_key)
        dry_me = subprocess.run(
            [sys.executable, "-B", str(RESTORE_SERVER), "--input", str(bak1), "--app-dir", str(missing_env_dir), "--dry-run", "--json"],
            input=passphrase + "\n",
            text=True,
            capture_output=True,
            env=clean_env,
        )
        assert dry_me.returncode == 0 and json.loads(dry_me.stdout)["scenario"] == "CASE_D_DIFF_KEY_EXISTING_BANK_DATA"
        refuse_me = subprocess.run(
            [sys.executable, "-B", str(RESTORE_SERVER), "--input", str(bak1), "--app-dir", str(missing_env_dir), "--confirm-replace"],
            input=passphrase + "\n",
            text=True,
            capture_output=True,
            env=clean_env,
        )
        assert refuse_me.returncode != 0 and "BANK_KEY_CONFLICT" in refuse_me.stderr

        # Mid-cutover failure rollback test (invalid --owner triggers failure after DB/uploads swap -> full rollback!)
        rb_dir = work / "rollback_mid_cutover"
        build_synthetic_installation(template_db, rb_dir, source_key)
        (rb_dir / ".env").write_text(f"CARE_BANK_KEY={source_key}\nJWT_SECRET=orig_jwt_secret\n", encoding="utf-8")
        sentinel_photo = rb_dir / "uploads" / "sentinel_live_photo.jpg"
        sentinel_photo.write_bytes(b"LIVE_UPLOAD_MUST_SURVIVE_ROLLBACK")
        fail_cut = subprocess.run(
            [
                sys.executable,
                "-B",
                str(RESTORE_SERVER),
                "--input",
                str(bak1),
                "--app-dir",
                str(rb_dir),
                "--pre-restore-backup-dir",
                str(work / "pre_bak_rb"),
                "--owner",
                "not-a-valid-uid:bad",
                "--confirm-replace",
                "--confirm-overwrite-newer",
            ],
            input=passphrase + "\n",
            text=True,
            capture_output=True,
            env=clean_env,
        )
        assert fail_cut.returncode != 0
        assert sentinel_photo.read_bytes() == b"LIVE_UPLOAD_MUST_SURVIVE_ROLLBACK", "Uploads not rolled back after mid-cutover failure!"
        assert parse_env(rb_dir / ".env")["JWT_SECRET"] == "orig_jwt_secret", ".env not rolled back after mid-cutover failure!"
        assert not (rb_dir / "data" / ".restore-manifest.json").exists(), "Stale .restore-manifest.json left after rollback!"

        print("  [PASS] Group C: Legacy v1, 0-bank v2, database-only v2, and server restore Cases A/B/C/D/E + rollback")
    print("PASS: selfContainedBackup257 (all mandatory recovery, crypto, tamper, and compatibility checks)")


if __name__ == "__main__":
    main()
