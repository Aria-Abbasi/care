#!/usr/bin/env python3
"""Care Server Disaster Recovery CLI (v2.5.7).

Restores a self-contained .carebak archive (Format v2) or legacy Format v1 archive
onto a completely new server or an existing Care installation, handling banking key
recovery and all five conflict scenarios safely:

  CASE A: Existing server with matching CARE_BANK_KEY
  CASE B: New empty server with no previous CARE_BANK_KEY (self-contained recovery)
  CASE C: Existing server with different CARE_BANK_KEY and 0 existing BankAccount rows
          (requires explicit --confirm-key-replace)
  CASE D: Existing server with different CARE_BANK_KEY and existing BankAccount rows
          (refuses blind overwrite; defaults to isolated conflict report; requires
          explicit --confirm-full-replacement + pre-restore backup)
  CASE E: Existing server with newer clinical/HR records than the backup
          (refuses blind overwrite; requires explicit --confirm-overwrite-newer + pre-restore backup)

Never prints CARE_BANK_KEY, JWT_SECRET, backup passphrase, or plaintext banking values.
"""
from __future__ import annotations

import argparse
import getpass
import json
import os
import re
import secrets
import shutil
import sqlite3
import stat
import subprocess
import sys
import tempfile
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import portable_backup as pb  # noqa: E402

BANK_KEY_RE = re.compile(r"^[0-9a-fA-F]{64}$")


def parse_env_file(env_path: Path) -> dict[str, str]:
    result: dict[str, str] = {}
    if not env_path.is_file():
        return result
    for line in env_path.read_text(encoding="utf-8", errors="replace").splitlines():
        s = line.strip()
        if not s or s.startswith("#") or "=" not in s:
            continue
        k, v = s.split("=", 1)
        result[k.strip()] = v.strip().strip('"').strip("'")
    return result


def write_env_atomic(env_path: Path, values: dict[str, str]) -> None:
    env_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = env_path.parent / f".env.restore.{os.getpid()}"
    lines = [f"{k}={v}" for k, v in values.items()]
    payload = ("\n".join(lines) + "\n").encode("utf-8")
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(payload)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(str(tmp), 0o600)
        os.replace(str(tmp), str(env_path))
    except Exception:
        tmp.unlink(missing_ok=True)
        raise


def _parse_timestamp_val(val) -> float:
    if val is None:
        return 0.0
    if isinstance(val, (int, float)):
        return val / 1000.0 if val > 1e11 else float(val)
    if isinstance(val, str):
        try:
            norm = val.replace("Z", "+00:00")
            dt = datetime.fromisoformat(norm)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt.timestamp()
        except ValueError:
            return 0.0
    return 0.0


def latest_db_activity_epoch(db_path: Path) -> float:
    """Return latest timestamp across key clinical & HR tables to detect newer live records.
    Queries numeric and text affinities separately so SQLite type ordering never hides a newer epoch.
    """
    if not db_path.is_file():
        return 0.0
    columns = [
        ("TaskLog", "completedAt"),
        ("TaskLog", "createdAt"),
        ("VitalLog", "recordedAt"),
        ("ClinicalNote", "createdAt"),
        ("DvtSession", "updatedAt"),
        ("MedicalDocument", "updatedAt"),
        ("MedicationHistory", "createdAt"),
        ("HrAudit", "created"),
        ("Payment", "created"),
        ("HrRequest", "submitted"),
        ("PayslipSnapshot", "finalized"),
        ("BankAccount", "created"),
    ]
    latest = 0.0
    try:
        with closing(sqlite3.connect(db_path.resolve().as_uri() + "?mode=ro", uri=True)) as con:
            tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            for tbl, col in columns:
                if tbl not in tables:
                    continue
                try:
                    row = con.execute(
                        f'SELECT MAX(CASE WHEN typeof("{col}") IN (\'integer\',\'real\') THEN "{col}" END), '
                        f'MAX(CASE WHEN typeof("{col}") = \'text\' THEN "{col}" END) FROM "{tbl}"'
                    ).fetchone()
                except sqlite3.OperationalError:
                    continue
                if row:
                    latest = max(latest, _parse_timestamp_val(row[0]), _parse_timestamp_val(row[1]))
    except Exception:
        return 0.0
    return latest


def take_pre_restore_backup(app_dir: Path, pre_backup_root: Path) -> Path:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    dest = pre_backup_root / f"pre-restore-{stamp}-{secrets.token_hex(4)}"
    dest.mkdir(parents=True, mode=0o700)
    live_db = app_dir / "data" / "care.db"
    if live_db.is_file():
        (dest / "data").mkdir(mode=0o700)
        with closing(sqlite3.connect(live_db.resolve().as_uri() + "?mode=ro", uri=True)) as src, \
                closing(sqlite3.connect(dest / "data" / "care.db")) as dst:
            src.backup(dst)
            pb.require(
                dst.execute("PRAGMA integrity_check").fetchall() == [("ok",)],
                "Pre-restore database backup failed integrity check",
                "PRE_BACKUP_INTEGRITY",
            )
    uploads = app_dir / "uploads"
    if uploads.is_dir():
        shutil.copytree(uploads, dest / "uploads", symlinks=False)
    env_file = app_dir / ".env"
    if env_file.is_file():
        shutil.copy2(env_file, dest / ".env")
        os.chmod(dest / ".env", 0o600)
    return dest


def validate_hr_schema_and_triggers(db_path: Path) -> dict:
    with closing(sqlite3.connect(db_path.resolve().as_uri() + "?mode=ro", uri=True)) as con:
        pb.require(
            con.execute("PRAGMA integrity_check").fetchall() == [("ok",)],
            "Restored database failed SQLite integrity check",
            "DB_INTEGRITY",
        )
        pb.require(
            con.execute("PRAGMA foreign_key_check").fetchall() == [],
            "Restored database failed SQLite foreign key check",
            "DB_FK",
        )
        tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
        triggers = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='trigger'")}
    return {
        "tableCount": len(tables),
        "triggerCount": len(triggers),
        "hasHrTables": "Personnel" in tables and "BankAccount" in tables,
    }


def apply_permissions(root: Path, owner: str | None) -> None:
    uid = gid = -1
    if owner:
        parts = owner.split(":")
        uid = int(parts[0])
        gid = int(parts[1]) if len(parts) > 1 else uid
    for dirpath, dirnames, filenames in os.walk(root):
        dp = Path(dirpath)
        os.chmod(dp, 0o700)
        if owner:
            os.chown(dp, uid, gid)
        for fn in filenames:
            fp = dp / fn
            if fp.is_symlink():
                continue
            os.chmod(fp, 0o600)
            if owner:
                os.chown(fp, uid, gid)


def restore_server(args, passphrase: bytes) -> dict:
    app_dir = args.app_dir.resolve()
    archive_path = args.input.resolve(strict=True)
    legacy_key = None
    if args.legacy_bank_key_file:
        kp = args.legacy_bank_key_file
        st = kp.lstat()
        pb.require(stat.S_ISREG(st.st_mode), "Legacy bank key path must be a regular file", "BANK_KEY_FILE")
        legacy_key = kp.read_text(encoding="utf-8").strip()
        if not BANK_KEY_RE.fullmatch(legacy_key):
            raise pb.BackupError("Invalid legacy bank key file format", "BANK_KEY_INVALID")
        legacy_key = legacy_key.lower()

    # Check existing destination state BEFORE any mutation
    live_db = app_dir / "data" / "care.db"
    live_env_path = app_dir / ".env"
    existing_env = parse_env_file(live_env_path)
    existing_key = existing_env.get("CARE_BANK_KEY", "").strip().lower()
    if existing_key and not BANK_KEY_RE.fullmatch(existing_key):
        existing_key = ""

    # If legacy archive has no explicit --legacy-bank-key-file, try matching existing destination key
    effective_legacy_key = legacy_key or (existing_key or None)

    stage_parent = None
    if getattr(args, "temp_dir", None):
        stage_parent = Path(args.temp_dir).resolve()
        stage_parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    elif app_dir.parent.is_dir() and os.access(app_dir.parent, os.W_OK):
        stage_parent = app_dir.parent

    with tempfile.TemporaryDirectory(prefix="care-restore-stage-", dir=stage_parent) as stage_root:
        os.chmod(stage_root, 0o700)
        stage = Path(stage_root) / "extracted"
        stage.mkdir(mode=0o700)

        with archive_path.open("rb") as src:
            info = pb.unpack(src, passphrase, stage, restore=True, legacy_bank_key_hex=effective_legacy_key)

        staged_db = stage / "care.db"
        schema_stats = validate_hr_schema_and_triggers(staged_db)

        # Determine recovered/target banking key
        recovered_key = info.get("recoveredBankKeyHex")
        target_bank_key = recovered_key or effective_legacy_key
        bank_count_in_backup = info["bankAccountCount"]

        if bank_count_in_backup > 0 and not target_bank_key:
            raise pb.BackupError(
                "Legacy backup contains encrypted BankAccount rows but no embedded recovery material. "
                "Supply the original CARE_BANK_KEY via --legacy-bank-key-file.",
                "LEGACY_BANK_KEY_REQUIRED",
            )
        if target_bank_key:
            pb.verify_bank_accounts_with_key(staged_db, target_bank_key)
        else:
            # New empty server restoring an archive with 0 bank rows and no embedded key
            target_bank_key = secrets.token_hex(32)

        # Evaluate destination cases A/B/C/D/E
        has_existing_db = live_db.is_file()
        existing_bank_rows = pb.count_bank_accounts(live_db) if has_existing_db else 0
        key_differs = bool(existing_key and target_bank_key and existing_key != target_bank_key)
        # If destination has encrypted BankAccount rows but .env/CARE_BANK_KEY is missing,
        # probe whether target_bank_key can decrypt them; if not, treat as key conflict (Case D).
        if has_existing_db and existing_bank_rows > 0 and not existing_key:
            try:
                pb.verify_bank_accounts_with_key(live_db, target_bank_key)
            except pb.BackupError:
                key_differs = True

        if not has_existing_db and not existing_key:
            scenario = "CASE_B_NEW_SERVER"
        elif not key_differs:
            scenario = "CASE_A_MATCHING_KEY"
        elif existing_bank_rows == 0:
            scenario = "CASE_C_DIFF_KEY_NO_BANK_DATA"
        else:
            scenario = "CASE_D_DIFF_KEY_EXISTING_BANK_DATA"

        newer_live_records = False
        if has_existing_db:
            live_latest = latest_db_activity_epoch(live_db)
            backup_latest = latest_db_activity_epoch(staged_db)
            if live_latest > backup_latest + 1.0:
                newer_live_records = True

        plan = {
            "scenario": scenario,
            "newerLiveRecordsDetected": newer_live_records,
            "formatVersion": info["formatVersion"],
            "kind": info["kind"],
            "selfContained": info["selfContained"],
            "includesBankRecovery": info["includesBankRecovery"],
            "bankAccountCount": bank_count_in_backup,
            "bankRecoveryVerified": bool(info["bankRecoveryVerified"]),
            "bankKeyProvisioned": bool(target_bank_key),
            "fileCount": info["fileCount"],
            "schema": schema_stats,
            "dryRun": bool(args.dry_run),
        }

        if args.dry_run:
            return plan

        # Enforce explicit safety confirmations before mutating any existing destination
        if scenario == "CASE_D_DIFF_KEY_EXISTING_BANK_DATA" and not args.confirm_full_replacement:
            raise pb.BackupError(
                "Destination has a different CARE_BANK_KEY and existing encrypted BankAccount rows. "
                "Refusing blind overwrite; re-run with --confirm-full-replacement after verifying pre-restore backups.",
                "BANK_KEY_CONFLICT",
            )
        if scenario == "CASE_C_DIFF_KEY_NO_BANK_DATA" and not (args.confirm_key_replace or args.confirm_full_replacement):
            raise pb.BackupError(
                "Destination has a different configured CARE_BANK_KEY (0 bank rows). "
                "Re-run with --confirm-key-replace to confirm replacing the configured key.",
                "KEY_REPLACE_CONFIRM_REQUIRED",
            )
        if newer_live_records and not (args.confirm_overwrite_newer or args.confirm_full_replacement):
            raise pb.BackupError(
                "Destination database contains newer clinical or HR records than this backup. "
                "Re-run with --confirm-overwrite-newer (or --confirm-full-replacement) after verifying pre-restore backups.",
                "NEWER_RECORDS_CONFLICT",
            )
        if has_existing_db and not (args.confirm_replace or args.confirm_full_replacement):
            raise pb.BackupError(
                "Destination already contains a Care database. Re-run with --confirm-replace after stopping Care.",
                "EXISTING_DATA_CONFIRM_REQUIRED",
            )

        # Pre-restore backup if existing destination has data or .env
        pre_backup_path = None
        if has_existing_db or live_env_path.is_file():
            pre_root = args.pre_restore_backup_dir or (app_dir.parent / "care-backups")
            pre_backup_path = take_pre_restore_backup(app_dir, pre_root)
            plan["preRestoreBackupCreated"] = True

        # Run compatible additive migrations on staged DB BEFORE cutover!
        migrate_script = Path(__file__).resolve().parent / "migrate_v2.py"
        if migrate_script.is_file() and not args.skip_migrate:
            mig_res = subprocess.run(
                [sys.executable, "-B", str(migrate_script), str(staged_db)],
                text=True,
                capture_output=True,
            )
            if mig_res.returncode != 0:
                raise pb.BackupError("Migration check failed on staged database", "MIGRATION_FAILED")
            # Re-verify bank decryption & integrity after migration
            pb.verify_bank_accounts_with_key(staged_db, target_bank_key)
            validate_hr_schema_and_triggers(staged_db)

        # Controlled cutover with rollback on failure
        data_dir = app_dir / "data"
        uploads_dir = app_dir / "uploads"
        data_dir.mkdir(parents=True, mode=0o700, exist_ok=True)
        uploads_dir.mkdir(parents=True, mode=0o700, exist_ok=True)

        # Generate fresh independent JWT_SECRET on every disaster recovery
        fresh_jwt = secrets.token_hex(32)
        while fresh_jwt.lower() == target_bank_key.lower():
            fresh_jwt = secrets.token_hex(32)

        new_env = dict(existing_env)
        new_env["JWT_SECRET"] = fresh_jwt
        new_env["CARE_BANK_KEY"] = target_bank_key
        if args.public_origin:
            new_env["CARE_PUBLIC_ORIGIN"] = args.public_origin
        elif "CARE_PUBLIC_ORIGIN" not in new_env:
            new_env["CARE_PUBLIC_ORIGIN"] = "https://care1.shop"
        if "CARE_TRUST_PROXY" not in new_env:
            new_env["CARE_TRUST_PROXY"] = "1"

        orig_db_stat = live_db.stat() if live_db.is_file() else None
        orig_env_stat = live_env_path.stat() if live_env_path.is_file() else None
        tmp_db = data_dir / f".care.db.restore.{os.getpid()}"
        new_uploads = app_dir / f".uploads.restore.{os.getpid()}"
        old_uploads = app_dir / f".uploads.prev.{os.getpid()}"
        restore_manifest = data_dir / ".restore-manifest.json"
        swapped_uploads = False

        try:
            # Replace care.db atomically (removing stale WAL/SHM from any previous DB)
            for suffix in ("-wal", "-shm"):
                wf = data_dir / f"care.db{suffix}"
                if wf.exists():
                    wf.unlink()
            shutil.copy2(staged_db, tmp_db)
            os.chmod(tmp_db, 0o600)
            os.replace(tmp_db, live_db)

            # Stage and swap uploads for full backups (keep old_uploads until ALL post-cutover checks pass!)
            staged_uploads = stage / "uploads"
            if info["kind"] == "full":
                if new_uploads.exists():
                    shutil.rmtree(new_uploads)
                if staged_uploads.is_dir():
                    shutil.copytree(staged_uploads, new_uploads, symlinks=False)
                else:
                    new_uploads.mkdir(mode=0o700)
                (new_uploads / "medical-documents" / "thumbs").mkdir(parents=True, exist_ok=True)
                if uploads_dir.exists():
                    os.replace(uploads_dir, old_uploads)
                os.replace(new_uploads, uploads_dir)
                swapped_uploads = True

            # Write manifest copy into a private metadata file (non-sensitive) for restore_admin.py
            shutil.copy2(stage / "manifest.json", restore_manifest)
            os.chmod(restore_manifest, 0o600)

            write_env_atomic(live_env_path, new_env)
            apply_permissions(data_dir, args.owner)
            apply_permissions(uploads_dir, args.owner)

            # Final verification on live target BEFORE discarding old_uploads
            pb.verify_bank_accounts_with_key(live_db, target_bank_key)
            validate_hr_schema_and_triggers(live_db)

            if old_uploads.exists():
                shutil.rmtree(old_uploads)
        except Exception:
            # Complete rollback of DB, uploads, .env, permissions, and staging artifacts
            tmp_db.unlink(missing_ok=True)
            restore_manifest.unlink(missing_ok=True)
            if new_uploads.exists():
                shutil.rmtree(new_uploads, ignore_errors=True)
            if swapped_uploads:
                if uploads_dir.exists():
                    shutil.rmtree(uploads_dir, ignore_errors=True)
                if old_uploads.exists():
                    os.replace(old_uploads, uploads_dir)
                elif pre_backup_path and (pre_backup_path / "uploads").is_dir():
                    shutil.copytree(pre_backup_path / "uploads", uploads_dir, symlinks=False)
            elif old_uploads.exists() and not uploads_dir.exists():
                os.replace(old_uploads, uploads_dir)

            if pre_backup_path and pre_backup_path.is_dir():
                if (pre_backup_path / "data" / "care.db").is_file():
                    shutil.copy2(pre_backup_path / "data" / "care.db", live_db)
                    if orig_db_stat:
                        os.chmod(live_db, stat.S_IMODE(orig_db_stat.st_mode))
                        try:
                            os.chown(live_db, orig_db_stat.st_uid, orig_db_stat.st_gid)
                        except PermissionError:
                            pass
                if (pre_backup_path / ".env").is_file():
                    shutil.copy2(pre_backup_path / ".env", live_env_path)
                    os.chmod(live_env_path, stat.S_IMODE(orig_env_stat.st_mode) if orig_env_stat else 0o600)
                    if orig_env_stat:
                        try:
                            os.chown(live_env_path, orig_env_stat.st_uid, orig_env_stat.st_gid)
                        except PermissionError:
                            pass
            raise

        plan["restored"] = True
        plan["requiresAdminPasswordReset"] = True
        return plan


def main() -> int:
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True, help="Path to downloaded .carebak file")
    parser.add_argument("--app-dir", type=Path, required=True, help="Target Care installation directory (contains data/, uploads/, .env)")
    parser.add_argument("--public-origin", type=str, default=None, help="CARE_PUBLIC_ORIGIN for new server .env")
    parser.add_argument("--owner", type=str, default=None, help="Optional UID:GID ownership (e.g. 1001:1001)")
    parser.add_argument("--legacy-bank-key-file", type=Path, default=None, help="Retained CARE_BANK_KEY file for Format v1 legacy backups")
    parser.add_argument("--pre-restore-backup-dir", type=Path, default=None, help="Directory for pre-restore safety backup")
    parser.add_argument("--temp-dir", type=Path, default=None, help="Optional staging directory for large backup extraction")
    parser.add_argument("--dry-run", action="store_true", help="Validate backup and report recovery plan without modifying target")
    parser.add_argument("--confirm-replace", action="store_true", help="Confirm replacing an existing Care database")
    parser.add_argument("--confirm-overwrite-newer", action="store_true", help="Confirm overwriting a destination database that has newer records than the backup")
    parser.add_argument("--confirm-key-replace", action="store_true", help="Confirm replacing a different CARE_BANK_KEY when destination has 0 bank rows")
    parser.add_argument("--confirm-full-replacement", action="store_true", help="Confirm replacing a different CARE_BANK_KEY and existing BankAccount rows")
    parser.add_argument("--skip-migrate", action="store_true", help="Skip running migrate_v2.py during restore")
    parser.add_argument("--json", action="store_true", help="Emit sanitized JSON recovery summary")
    args = parser.parse_args()

    try:
        secret = getpass.getpass("Backup passphrase: ").encode() if sys.stdin.isatty() else sys.stdin.buffer.readline().rstrip(b"\r\n")
        result = restore_server(args, secret)
        if args.json:
            print(json.dumps(result, indent=2))
        else:
            print(f"Recovery status: scenario={result['scenario']} format=v{result['formatVersion']} restored={result.get('restored', False)} bankAccounts={result['bankAccountCount']} verified={result['bankRecoveryVerified']}")
        return 0
    except pb.BackupError as exc:
        sys.stderr.write(f"Care recovery blocked ({exc.code}): {exc}\n")
        return 2
    except Exception as exc:
        sys.stderr.write(f"Care recovery failed: {type(exc).__name__}\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
