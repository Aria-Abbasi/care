#!/usr/bin/env python3
"""Care portable self-contained encrypted backup (Format v2 with v1 compatibility).

Run with Python 3.10+ and cryptography installed.

Commands:
  create  --db PATH --uploads DIR --kind full|database --output FILE
          [--bank-key-fd FD | --bank-key-file PATH] [--meta-out PATH]
  restore --input FILE --destination NEW_DIRECTORY [--legacy-bank-key-file PATH]
  verify  --input FILE [--legacy-bank-key-file PATH] [--json]

Supply the backup passphrase on one UTF-8 stdin line, or enter it at the hidden prompt.
Never pass passphrases or CARE_BANK_KEY via command-line arguments.

Format v2 (CAREPORT2):
  - Single passphrase -> Scrypt(n=32768, r=8, p=3) -> 32-byte master key.
  - HKDF-SHA256 with unique per-archive 16-byte archive_id derives two independent keys:
      1. archive_key   ("care-backup-v2:archive-stream") for framed AES-256-GCM archive
      2. bank_wrap_key ("care-backup-v2:bank-key-wrap")  for authenticated wrapping of
         CARE_BANK_KEY bound via AAD to archive_id, care.db SHA-256, and backup kind.
  - No plaintext banking keys or plaintext banking values are ever written into archive
    entries, manifests, logs, or temporary files.

Format v1 (CAREPORT1):
  - Fully supported for read-only verification and restoration (marked legacy, not
    self-contained; encrypted BankAccount rows require the original retained CARE_BANK_KEY).
"""
import argparse
import base64
import getpass
import hashlib
import json
import os
import re
import shutil
import signal
import sqlite3
import stat
import sys
import tempfile
import zipfile
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt

MAGIC_V1 = b"CAREPORT1"
MAGIC_V2 = b"CAREPORT2"
MAGIC = MAGIC_V1  # Backward-compatible export for legacy tooling
CHUNK = 1024 * 1024
PHOTO = r"[A-Za-z0-9_-]{1,160}\.(?:jpe?g|png|webp)"
DOCUMENT = r"[a-f0-9-]{36}\.(?:pdf|jpg|png|webp)"
THUMB = r"[a-f0-9-]{36}\.thumb\.webp"
EXCLUDED = ("BackupJob", "BackupPreference", "BackupDownload", "BackupAudit")
BANK_KEY_RE = re.compile(r"^[0-9a-fA-F]{64}$")
BANK_RECOVERY_ENTRY = "bank-recovery.json"


class BackupError(ValueError):
    """Sanitized operational error (never embeds secrets or plaintext bank data)."""

    def __init__(self, message: str, code: str = "BACKUP_INVALID"):
        super().__init__(message)
        self.code = code


def require(ok, message="Invalid or incomplete backup", code="BACKUP_INVALID"):
    if not ok:
        raise BackupError(message, code)


def _derive_scrypt(password: bytes, salt: bytes) -> bytes:
    return Scrypt(salt=salt, length=32, n=32768, r=8, p=3).derive(password)


def derive_v2_keys(password: bytes, salt: bytes, archive_id: bytes) -> tuple[AESGCM, AESGCM]:
    """Derive cryptographically separated archive and bank-recovery AES-256-GCM ciphers."""
    master = _derive_scrypt(password, salt)
    archive_key = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=archive_id,
        info=b"care-backup-v2:archive-stream",
    ).derive(master)
    bank_wrap_key = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=archive_id,
        info=b"care-backup-v2:bank-key-wrap",
    ).derive(master)
    return AESGCM(archive_key), AESGCM(bank_wrap_key)


def cipher(password: bytes, header: bytes) -> AESGCM:
    """Legacy v1 cipher derivation (retained for v1 restore & server_archive compatibility)."""
    require(len(header) == len(MAGIC_V1) + 16 and header.startswith(MAGIC_V1), "Invalid v1 header", "BAD_HEADER")
    return AESGCM(_derive_scrypt(password, header[len(MAGIC_V1):]))


def _bank_recovery_aad(archive_id_hex: str, db_sha256: str, kind: str) -> bytes:
    return f"care-bank-recovery-v2:{archive_id_hex}:{db_sha256}:{kind}".encode("utf-8")


def wrap_bank_key(
    bank_wrap_aes: AESGCM,
    bank_key_hex: str,
    archive_id_hex: str,
    db_sha256: str,
    kind: str,
    bank_account_count: int,
) -> bytes:
    require(bool(BANK_KEY_RE.fullmatch(bank_key_hex)), "Invalid banking encryption key", "BANK_KEY_INVALID")
    norm_hex = bank_key_hex.lower()
    nonce = os.urandom(12)
    payload = json.dumps(
        {
            "bankKeyHex": norm_hex,
            "keyFingerprint": hashlib.sha256(bytes.fromhex(norm_hex)).hexdigest()[:16],
            "bankAccountCount": int(bank_account_count),
        },
        separators=(",", ":"),
    ).encode("utf-8")
    aad = _bank_recovery_aad(archive_id_hex, db_sha256, kind)
    ct = bank_wrap_aes.encrypt(nonce, payload, aad)
    envelope = {
        "version": 2,
        "algorithm": "AES-256-GCM",
        "kdf": "scrypt+hkdf-sha256",
        "archiveId": archive_id_hex,
        "nonce": base64.b64encode(nonce).decode("ascii"),
        "ciphertext": base64.b64encode(ct).decode("ascii"),
    }
    return (json.dumps(envelope, indent=2) + "\n").encode("utf-8")


def unwrap_bank_key(
    bank_wrap_aes: AESGCM,
    raw_envelope: bytes,
    expected_archive_id_hex: str,
    db_sha256: str,
    kind: str,
) -> dict:
    try:
        env = json.loads(raw_envelope.decode("utf-8"))
    except Exception:
        raise BackupError("Malformed bank recovery envelope", "BANK_RECOVERY_MALFORMED")
    require(isinstance(env, dict), "Malformed bank recovery envelope", "BANK_RECOVERY_MALFORMED")
    require(env.get("version") == 2, "Unsupported bank recovery version", "BANK_RECOVERY_VERSION")
    require(env.get("algorithm") == "AES-256-GCM", "Unsupported bank recovery algorithm", "BANK_RECOVERY_ALG")
    require(env.get("archiveId") == expected_archive_id_hex, "Bank recovery archive binding mismatch", "BANK_RECOVERY_MISMATCH")
    try:
        nonce = base64.b64decode(env["nonce"], validate=True)
        ct = base64.b64decode(env["ciphertext"], validate=True)
    except Exception:
        raise BackupError("Corrupted bank recovery encoding", "BANK_RECOVERY_CORRUPT")
    require(len(nonce) == 12 and len(ct) > 16, "Invalid bank recovery envelope lengths", "BANK_RECOVERY_CORRUPT")
    aad = _bank_recovery_aad(expected_archive_id_hex, db_sha256, kind)
    try:
        plain = bank_wrap_aes.decrypt(nonce, ct, aad)
        obj = json.loads(plain.decode("utf-8"))
    except Exception:
        raise BackupError("Bank recovery authentication failed", "BANK_RECOVERY_AUTH_FAILED")
    key_hex = obj.get("bankKeyHex") if isinstance(obj, dict) else None
    require(isinstance(key_hex, str) and bool(BANK_KEY_RE.fullmatch(key_hex)), "Invalid recovered bank key", "BANK_KEY_INVALID")
    fp = hashlib.sha256(bytes.fromhex(key_hex)).hexdigest()[:16]
    require(obj.get("keyFingerprint") == fp, "Recovered bank key fingerprint mismatch", "BANK_KEY_INVALID")
    return {
        "bankKeyHex": key_hex.lower(),
        "keyFingerprint": fp,
        "bankAccountCount": int(obj.get("bankAccountCount", 0)),
    }


def verify_bank_accounts_with_key(database: Path, bank_key_hex: str) -> int:
    """Verify AES-256-GCM decryption of every BankAccount row without returning plaintext."""
    require(bool(BANK_KEY_RE.fullmatch(bank_key_hex)), "Invalid banking key format", "BANK_KEY_INVALID")
    aes = AESGCM(bytes.fromhex(bank_key_hex))
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        has_table = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='BankAccount'").fetchone()
        if not has_table:
            return 0
        rows = db.execute("SELECT id, personId, sealed FROM BankAccount").fetchall()
        for acc_id, person_id, sealed in rows:
            require(isinstance(sealed, str) and len(sealed) > 0, "Corrupted BankAccount entry", "BANK_DECRYPT_FAILED")
            try:
                raw = base64.b64decode(sealed)
                require(len(raw) > 28, "Corrupted BankAccount ciphertext", "BANK_DECRYPT_FAILED")
                iv, tag, ct = raw[:12], raw[12:28], raw[28:]
                plain = aes.decrypt(iv, ct + tag, f"{person_id}/{acc_id}".encode("utf-8"))
                obj = json.loads(plain.decode("utf-8"))
            except BackupError:
                raise
            except Exception:
                raise BackupError("Banking key failed to decrypt BankAccount records", "BANK_DECRYPT_FAILED")
            require(
                isinstance(obj, dict) and bool(obj.get("iban")) and bool(obj.get("card")) and bool(obj.get("number")),
                "Incomplete decrypted BankAccount payload",
                "BANK_DECRYPT_FAILED",
            )
        return len(rows)


def count_bank_accounts(database: Path) -> int:
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='BankAccount'").fetchone():
            return 0
        return int(db.execute("SELECT COUNT(*) FROM BankAccount").fetchone()[0])


def compute_schema_version(database: Path) -> dict:
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        rows = db.execute(
            "SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type, name"
        ).fetchall()
        tables = [r[1] for r in rows if r[0] == "table"]
        triggers = [r[1] for r in rows if r[0] == "trigger"]
        h = hashlib.sha256()
        for t, n, s in rows:
            h.update(f"{t}:{n}:{s}\n".encode("utf-8"))
        return {
            "schemaHash": h.hexdigest()[:16],
            "tableCount": len(tables),
            "triggerCount": len(triggers),
            "hasHrTables": "BankAccount" in tables and "Personnel" in tables,
        }


# ZIP writes directly into a sequence of independently authenticated frames.
# Format v2 binds every frame to MAGIC_V2 + salt + archive_id + chunk size + monotonic nonce.
class EncryptedWriter:
    def __init__(self, sink, password: bytes, format_version: int = 1):
        self.sink = sink
        self.format_version = format_version
        self.salt = os.urandom(16)
        if format_version == 2:
            self.archive_id = os.urandom(16)
            self.header = MAGIC_V2 + self.salt + self.archive_id
            self.aes, self.bank_wrap_aes = derive_v2_keys(password, self.salt, self.archive_id)
        elif format_version == 1:
            self.archive_id = b""
            self.header = MAGIC_V1 + self.salt
            self.aes = cipher(password, self.header)
            self.bank_wrap_aes = None
        else:
            raise BackupError("Unsupported format version", "UNSUPPORTED_VERSION")
        self.counter = 0
        self.buffer = bytearray()
        sink.write(self.header)

    def frame(self, data: bytes):
        size = len(data).to_bytes(4, "big")
        self.sink.write(size)
        self.sink.write(self.aes.encrypt(self.counter.to_bytes(12, "big"), data, self.header + size))
        self.counter += 1

    def write(self, data):
        self.buffer.extend(data)
        while len(self.buffer) >= CHUNK:
            self.frame(bytes(self.buffer[:CHUNK]))
            del self.buffer[:CHUNK]
        return len(data)

    def flush(self):
        self.sink.flush()

    def finish(self):
        if self.buffer:
            self.frame(bytes(self.buffer))
        self.frame(b"")
        self.flush()
        os.fsync(self.sink.fileno())


def decrypt(source, password: bytes, sink) -> dict:
    """Decrypt Format v1 or Format v2 stream into sink; returns stream header metadata."""
    prefix = source.read(len(MAGIC_V1))
    if prefix == MAGIC_V2:
        rest = source.read(32)
        require(len(rest) == 32, "Truncated v2 header", "TRUNCATED")
        salt, archive_id = rest[:16], rest[16:32]
        header = prefix + rest
        aes, bank_wrap_aes = derive_v2_keys(password, salt, archive_id)
        fmt = 2
    elif prefix == MAGIC_V1:
        salt = source.read(16)
        require(len(salt) == 16, "Truncated v1 header", "TRUNCATED")
        archive_id = b""
        header = prefix + salt
        aes = cipher(password, header)
        bank_wrap_aes = None
        fmt = 1
    else:
        raise BackupError("Unsupported or invalid backup archive header", "UNSUPPORTED_VERSION")

    counter = 0
    while True:
        size = source.read(4)
        require(len(size) == 4, "Truncated frame header", "TRUNCATED")
        length = int.from_bytes(size, "big")
        require(length <= CHUNK, "Invalid frame length", "CORRUPT")
        ct = source.read(length + 16)
        require(len(ct) == length + 16, "Truncated encrypted frame", "TRUNCATED")
        try:
            data = aes.decrypt(counter.to_bytes(12, "big"), ct, header + size)
        except Exception:
            raise BackupError("Incorrect password or corrupted backup archive", "AUTH_FAILED")
        if not data:
            require(not source.read(1), "Unexpected trailing bytes after archive EOF", "TRAILING_DATA")
            return {
                "formatVersion": fmt,
                "archiveIdHex": archive_id.hex() if archive_id else None,
                "bankWrapAes": bank_wrap_aes,
            }
        sink.write(data)
        counter += 1


def check_db(db):
    require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "SQLite integrity check failed", "DB_INTEGRITY")
    require(db.execute("PRAGMA foreign_key_check").fetchone() is None, "SQLite foreign key check failed", "DB_FK")
    require(not db.execute('SELECT 1 FROM User WHERE passwordHash IS NOT ? LIMIT 1', ("!",)).fetchone(), "User password hashes not scrubbed", "DB_SCRUB")
    for table in EXCLUDED:
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone():
            require(db.execute(f'SELECT 1 FROM "{table}" LIMIT 1').fetchone() is None, f"Excluded table {table} not empty", "DB_EXCLUDED")


def snapshot(source: Path, dest: Path):
    with closing(sqlite3.connect(source.resolve(strict=True).as_uri() + "?mode=ro", uri=True)) as live, \
            closing(sqlite3.connect(dest)) as db:
        live.backup(db, pages=512)
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA journal_mode=DELETE")
        db.execute("PRAGMA secure_delete=ON")
        with db:
            db.execute("UPDATE User SET passwordHash='!'")
            for table in EXCLUDED:
                if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone():
                    db.execute(f'DELETE FROM "{table}"')
        # Rebuild pages so neither old hashes nor previously deleted rows survive.
        db.execute("VACUUM")
        check_db(db)


def references(database: Path):
    result = {}
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        check_db(db)
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ClinicalNote'").fetchone():
            for (url,) in db.execute("SELECT photoUrl FROM ClinicalNote WHERE photoUrl IS NOT NULL"):
                match = re.fullmatch(r"/(api/photos|uploads)/(" + PHOTO + ")", url, re.I)
                require(match, "Invalid clinical photo reference", "BAD_REF")
                name = "uploads/" + match[2]
                if match[1] == "api/photos" or name not in result:
                    result[name] = (match[1] == "uploads", None, None)
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='MedicalDocumentAttachment'").fetchone():
            for key, thumb, size, digest in db.execute(
                    "SELECT storageKey, thumbKey, sizeBytes, sha256 FROM MedicalDocumentAttachment"):
                require(re.fullmatch(DOCUMENT, key), "Invalid medical document key", "BAD_REF")
                result["uploads/medical-documents/" + key] = (False, size, digest.lower())
                if thumb is not None:
                    require(re.fullmatch(THUMB, thumb), "Invalid medical document thumb", "BAD_REF")
                    result["uploads/medical-documents/thumbs/" + thumb] = (False, None, None)
    return result


def stream_copy(source, sink=None):
    digest = hashlib.sha256()
    size = 0
    for chunk in iter(lambda: source.read(CHUNK), b""):
        if sink:
            sink.write(chunk)
        digest.update(chunk)
        size += len(chunk)
    require(size > 0, "Empty archive entry", "EMPTY_ENTRY")
    return {"bytes": size, "sha256": digest.hexdigest()}


def source_path(name, legacy, uploads):
    relative = Path(name).relative_to("uploads")
    if relative.parts[0] == "medical-documents":
        root = Path(os.getenv("CARE_MEDICAL_DOCS_DIR") or uploads / "medical-documents")
        if len(relative.parts) > 1 and relative.parts[1] == "thumbs":
            root = root / "thumbs"
            require(not root.is_symlink(), "Symlink thumbs dir rejected", "SYMLINK")
        return root / relative.name
    candidate = uploads / relative
    if legacy and not candidate.exists() and not candidate.is_symlink():
        return Path("public/uploads") / relative
    return candidate


def read_bank_key_material(args) -> str | None:
    """Read CARE_BANK_KEY safely via private fd, restricted file, or CLI env (never argv)."""
    raw = None
    if getattr(args, "bank_key_fd", None) is not None:
        fd = int(args.bank_key_fd)
        with os.fdopen(fd, "rb", closefd=True) as stream:
            raw = stream.readline().decode("utf-8", errors="strict").strip()
    elif getattr(args, "bank_key_file", None) is not None:
        p = Path(args.bank_key_file)
        st = p.lstat()
        require(stat.S_ISREG(st.st_mode), "Bank key path must be a regular file", "BANK_KEY_FILE")
        raw = p.read_text(encoding="utf-8").strip()
    else:
        env_val = os.getenv("CARE_BANK_KEY")
        if env_val is not None and env_val.strip():
            raw = env_val.strip()

    if raw is None or raw == "":
        return None
    require(bool(BANK_KEY_RE.fullmatch(raw)), "Configured banking key is malformed", "BANK_KEY_INVALID")
    jwt = (os.getenv("JWT_SECRET") or "").strip()
    if jwt:
        require(raw.lower() != jwt.lower(), "Banking key must be distinct from JWT_SECRET", "BANK_KEY_CONFLICT")
    return raw.lower()


def write_archive(args, db: Path, encrypted: EncryptedWriter, bank_key_hex: str | None) -> dict:
    bank_count = count_bank_accounts(db)
    schema_info = compute_schema_version(db)

    # Pre-validate banking key before writing archive!
    if bank_count > 0 and encrypted.format_version == 2:
        require(bank_key_hex is not None, "Banking key required to back up encrypted BankAccount records", "BANK_KEY_MISSING")
        verify_bank_accounts_with_key(db, bank_key_hex)
    elif bank_key_hex is not None:
        # Even with 0 bank rows (or v1 with key), validate key & records when key is supplied.
        verify_bank_accounts_with_key(db, bank_key_hex)

    refs = references(db) if args.kind == "full" else {}
    # Leave capacity for the encrypted file, verification scratch file and database.
    total = db.stat().st_size + sum(
        source_path(name, info[0], args.uploads).lstat().st_size for name, info in refs.items()
    )
    require(shutil.disk_usage(db.parent).free > 2 * total + db.stat().st_size + 100 * 1024**2, "Insufficient disk space", "NO_SPACE")

    files = {}
    with zipfile.ZipFile(encrypted, "w", compression=zipfile.ZIP_STORED) as archive:
        for index, (name, (legacy, size, digest)) in enumerate({"care.db": (False, None, None), **refs}.items()):
            path = db if name == "care.db" else source_path(name, legacy, args.uploads)
            with open(path, "rb", opener=lambda p, flags: os.open(p, flags | os.O_NOFOLLOW | os.O_NONBLOCK)) as src:
                before = os.fstat(src.fileno())
                require(stat.S_ISREG(before.st_mode), "Non-regular file rejected", "NOT_REGULAR")
                entry = zipfile.ZipInfo(name)
                if name == "care.db":
                    entry.compress_type = zipfile.ZIP_DEFLATED
                with archive.open(entry, "w", force_zip64=True) as dst:
                    info = stream_copy(src, dst)
                require(before.st_size == info["bytes"] and before.st_mtime_ns == os.fstat(src.fileno()).st_mtime_ns, "Source file changed during backup", "CONCURRENT_MOD")
                if size is not None:
                    require(info == {"bytes": size, "sha256": digest}, "Attachment integrity mismatch", "ATTACHMENT_MISMATCH")
                files[name] = info
            current = 10 + 60 * (index + 1) // (len(refs) + 1)
            if current > 10 + 60 * index // (len(refs) + 1):
                print(current, flush=True)

        includes_bank_recovery = False
        bank_recovery_sha256 = None
        if encrypted.format_version == 2 and bank_key_hex is not None:
            archive_id_hex = encrypted.archive_id.hex()
            wrapped_bytes = wrap_bank_key(
                encrypted.bank_wrap_aes,
                bank_key_hex,
                archive_id_hex,
                files["care.db"]["sha256"],
                args.kind,
                bank_count,
            )
            archive.writestr(zipfile.ZipInfo(BANK_RECOVERY_ENTRY), wrapped_bytes)
            bank_recovery_sha256 = hashlib.sha256(wrapped_bytes).hexdigest()
            includes_bank_recovery = True

        now_iso = datetime.now(timezone.utc).isoformat()
        app_version = os.getenv("CARE_APP_VERSION", "unknown")
        self_contained = bool(args.kind == "full" and includes_bank_recovery)
        manifest = {
            "format": encrypted.format_version,
            "formatVersion": encrypted.format_version,
            "appVersion": app_version,
            "applicationVersion": app_version,
            "createdUtc": now_iso,
            "createdAt": now_iso,
            "kind": args.kind,
            "backupKind": args.kind,
            "database": "care.db",
            "databaseSchemaVersion": schema_info["schemaHash"],
            "databaseTablesCount": schema_info["tableCount"],
            "databaseTriggersCount": schema_info["triggerCount"],
            "timezone": "Asia/Tehran",
            "encrypted": True,
            "includesUploads": args.kind == "full",
            "includesMedicalDocuments": args.kind == "full",
            "includesBankRecovery": includes_bank_recovery,
            "selfContained": self_contained,
            "requiresPasswordReset": True,
            "requiresBankKeyPreservation": not includes_bank_recovery,
            "bankAccountCount": bank_count,
            "integrity": {
                "databaseSha256": files["care.db"]["sha256"],
                "fileCount": len(files),
                "databaseIntegrityOk": True,
                "foreignKeysOk": True,
                "bankRecoveryVerified": includes_bank_recovery,
            },
            "files": files,
            "excluded": ["credentials", "environment", "JWT_SECRET", "TLS_KEYS", *EXCLUDED],
        }
        if encrypted.format_version == 2:
            manifest["archiveId"] = encrypted.archive_id.hex()
            if bank_recovery_sha256 is not None:
                manifest["bankRecoverySha256"] = bank_recovery_sha256

        archive.writestr("manifest.json", json.dumps(manifest, indent=2))
    encrypted.finish()
    return manifest


def unpack(
    source,
    password: bytes,
    work: Path,
    restore: bool,
    legacy_bank_key_hex: str | None = None,
) -> dict:
    """Authenticate, verify, and optionally restore a Format v1 or v2 .carebak archive.

    Returns a summary dictionary. Note: `recoveredBankKeyHex` is returned ONLY in-memory
    to trusted Python callers (e.g. restore_server.py) and is NEVER written to stdout,
    manifest.json, or disk by unpack().
    """
    with tempfile.TemporaryFile(dir=work) as plain:
        hdr = decrypt(source, password, plain)
        stream_fmt = hdr["formatVersion"]
        plain.seek(0)
        with zipfile.ZipFile(plain) as archive:
            names = set(archive.namelist())
            require(len(names) == len(archive.infolist()), "Duplicate ZIP entries", "DUP_ENTRY")
            require(
                all(
                    i.compress_type == zipfile.ZIP_STORED
                    or (i.filename == "care.db" and i.compress_type == zipfile.ZIP_DEFLATED)
                    for i in archive.infolist()
                ),
                "Unexpected compression method",
                "BAD_COMPRESS",
            )
            require("manifest.json" in names, "Missing manifest.json", "NO_MANIFEST")
            require(archive.getinfo("manifest.json").file_size <= 64 * CHUNK, "Manifest too large", "BIG_MANIFEST")
            raw_manifest = archive.read("manifest.json")
            try:
                manifest = json.loads(raw_manifest)
            except Exception:
                raise BackupError("Malformed manifest.json", "BAD_MANIFEST")
            require(isinstance(manifest, dict), "Malformed manifest.json", "BAD_MANIFEST")
            m_fmt = manifest.get("format")
            require(m_fmt in (1, 2) and m_fmt == stream_fmt, "Archive format mismatch or unsupported version", "UNSUPPORTED_VERSION")
            kind = manifest.get("kind")
            require(kind in ("database", "full"), "Unsupported backup kind", "BAD_KIND")
            files = manifest.get("files")
            require(isinstance(files, dict) and "care.db" in files, "Missing care.db in manifest", "NO_DB")

            includes_bank_recovery = bool(manifest.get("includesBankRecovery")) if m_fmt == 2 else False
            expected_entries = set(files) | {"manifest.json"}
            if m_fmt == 2:
                require(manifest.get("archiveId") == hdr["archiveIdHex"], "Archive ID binding mismatch", "ARCHIVE_ID_MISMATCH")
                require(manifest.get("encrypted") is True, "Invalid authenticated metadata (encrypted flag)", "BAD_METADATA")
                require(manifest.get("includesUploads") is (kind == "full"), "Invalid authenticated metadata (includesUploads)", "BAD_METADATA")
                require(
                    manifest.get("selfContained") is bool(kind == "full" and includes_bank_recovery),
                    "Invalid authenticated metadata (selfContained)",
                    "BAD_METADATA",
                )
                if includes_bank_recovery:
                    expected_entries.add(BANK_RECOVERY_ENTRY)
            require(names == expected_entries, "Archive entry set does not match manifest", "ENTRY_MISMATCH")

            required = (
                sum(entry.file_size for entry in archive.infolist())
                if restore
                else archive.getinfo("care.db").file_size
            )
            require(required + 50 * 1024**2 < shutil.disk_usage(work).free, "Insufficient free disk space", "NO_SPACE")

            db_target = work / "care.db"
            with archive.open("care.db") as src, db_target.open("xb") as dst:
                db_info = stream_copy(src, dst)
            require(db_info == files["care.db"], "Database checksum mismatch", "DB_CHECKSUM")

            # Verify DB integrity, FKs, scrubbed password hashes, and extract file references
            refs = references(db_target)
            if kind == "database":
                refs = {}
            require(set(files) == set(refs) | {"care.db"}, "Database references do not match archive files", "REF_MISMATCH")

            # Verify (and optionally restore) all referenced clinical photos and medical documents
            for name, (_, size, digest) in refs.items():
                with archive.open(name) as src:
                    if restore:
                        target = work / name
                        target.parent.mkdir(parents=True, exist_ok=True)
                        with target.open("xb") as dst:
                            info = stream_copy(src, dst)
                    else:
                        info = stream_copy(src)
                    require(info == files[name], f"File checksum mismatch: {name}", "FILE_CHECKSUM")
                    if size is not None:
                        require(info == {"bytes": size, "sha256": digest}, f"Attachment DB hash mismatch: {name}", "ATTACHMENT_MISMATCH")

            # Verify banking recovery material & decryption of all restored BankAccount rows
            bank_count = count_bank_accounts(db_target)
            recovered_bank_key = None
            bank_verified = False
            bank_recovery_note = "no_bank_records"

            if m_fmt == 2 and includes_bank_recovery:
                raw_env = archive.read(BANK_RECOVERY_ENTRY)
                require(
                    hashlib.sha256(raw_env).hexdigest() == manifest.get("bankRecoverySha256"),
                    "Bank recovery entry checksum mismatch",
                    "BANK_RECOVERY_CHECKSUM",
                )
                unwrapped = unwrap_bank_key(
                    hdr["bankWrapAes"],
                    raw_env,
                    hdr["archiveIdHex"],
                    db_info["sha256"],
                    kind,
                )
                recovered_bank_key = unwrapped["bankKeyHex"]
                verified_rows = verify_bank_accounts_with_key(db_target, recovered_bank_key)
                require(verified_rows == bank_count, "BankAccount count mismatch during verification", "BANK_COUNT_MISMATCH")
                bank_verified = True
                bank_recovery_note = "embedded_recovery_verified"
            else:
                # Format v2 with encrypted BankAccount rows MUST include embedded banking recovery
                if m_fmt == 2 and bank_count > 0:
                    raise BackupError(
                        "Format v2 backup with BankAccount rows is missing banking recovery material",
                        "BANK_RECOVERY_MISSING",
                    )
                # Legacy v1 or v2 without embedded bank key and 0 bank accounts
                if bank_count > 0:
                    if legacy_bank_key_hex:
                        verify_bank_accounts_with_key(db_target, legacy_bank_key_hex)
                        bank_verified = True
                        bank_recovery_note = "legacy_external_key_verified"
                    else:
                        bank_verified = False
                        bank_recovery_note = "legacy_requires_original_bank_key"
                else:
                    bank_recovery_note = "no_bank_records"

            if restore:
                (work / "manifest.json").write_bytes(raw_manifest)
            else:
                db_target.unlink()

            if bank_verified and kind == "full":
                verification_status = "full_verified"
            elif bank_verified:
                verification_status = "bank_verified"
            elif bank_count == 0:
                verification_status = "archive_verified"
            else:
                verification_status = "legacy_bank_key_required"

            return {
                "formatVersion": m_fmt,
                "appVersion": manifest.get("appVersion", "unknown"),
                "createdAt": manifest.get("createdUtc"),
                "kind": kind,
                "selfContained": bool(m_fmt == 2 and kind == "full" and includes_bank_recovery),
                "includesBankRecovery": includes_bank_recovery,
                "legacy": m_fmt == 1,
                "bankAccountCount": bank_count,
                "bankRecoveryVerified": bank_verified,
                "bankRecoveryNote": bank_recovery_note,
                "verificationStatus": verification_status,
                "fileCount": len(files),
                "databaseSha256": db_info["sha256"],
                "recoveredBankKeyHex": recovered_bank_key,
            }


def _safe_public_summary(info: dict) -> dict:
    """Strip any in-memory key material before serializing metadata."""
    return {k: v for k, v in info.items() if k != "recoveredBankKeyHex"}


def run(args, password: bytes):
    require(len(password.decode("utf-8").strip()) >= 12, "Passphrase must be at least 12 non-whitespace characters", "SHORT_PASSPHRASE")

    if args.command == "verify":
        legacy_key = None
        if getattr(args, "legacy_bank_key_file", None):
            p = Path(args.legacy_bank_key_file)
            require(stat.S_ISREG(p.lstat().st_mode), "Invalid legacy bank key file", "BANK_KEY_FILE")
            legacy_key = p.read_text(encoding="utf-8").strip()
            require(bool(BANK_KEY_RE.fullmatch(legacy_key)), "Invalid legacy bank key", "BANK_KEY_INVALID")
        with tempfile.TemporaryDirectory() as tmp:
            with args.input.open("rb") as source:
                info = unpack(source, password, Path(tmp), False, legacy_bank_key_hex=legacy_key)
        pub = _safe_public_summary(info)
        if getattr(args, "json", False):
            print(json.dumps(pub, indent=2))
        else:
            print(f"Verified format=v{pub['formatVersion']} kind={pub['kind']} selfContained={pub['selfContained']} status={pub['verificationStatus']}")
        return

    if args.command == "restore":
        legacy_key = None
        if getattr(args, "legacy_bank_key_file", None):
            p = Path(args.legacy_bank_key_file)
            require(stat.S_ISREG(p.lstat().st_mode), "Invalid legacy bank key file", "BANK_KEY_FILE")
            legacy_key = p.read_text(encoding="utf-8").strip()
            require(bool(BANK_KEY_RE.fullmatch(legacy_key)), "Invalid legacy bank key", "BANK_KEY_INVALID")
        destination = args.destination.absolute()
        destination.mkdir(mode=0o700)
        try:
            with args.input.open("rb") as source:
                info = unpack(source, password, destination, True, legacy_bank_key_hex=legacy_key)
            if getattr(args, "meta_out", None):
                meta_path = Path(args.meta_out)
                meta_path.write_text(json.dumps(_safe_public_summary(info), indent=2) + "\n", encoding="utf-8")
                os.chmod(meta_path, 0o600)
        except BaseException:
            shutil.rmtree(destination, ignore_errors=True)
            raise
        return

    # create command
    bank_key_hex = read_bank_key_material(args)
    fmt_version = int(getattr(args, "format_version", 2))
    print(1, flush=True)
    with tempfile.TemporaryDirectory(dir=args.output.absolute().parent) as tmp:
        root = Path(tmp)
        db = root / "care.db"
        snapshot(args.db, db)
        print(10, flush=True)
        encrypted = root / "encrypted"
        with encrypted.open("xb") as sink:
            writer = EncryptedWriter(sink, password, format_version=fmt_version)
            write_archive(args, db, writer, bank_key_hex)
        db.unlink()
        print(75, flush=True)
        with encrypted.open("rb") as source:
            verified = unpack(source, password, root, False, legacy_bank_key_hex=(bank_key_hex if fmt_version == 1 else None))
        if getattr(args, "meta_out", None):
            meta_path = Path(args.meta_out)
            meta_path.write_text(json.dumps(_safe_public_summary(verified), indent=2) + "\n", encoding="utf-8")
            os.chmod(meta_path, 0o600)
        os.link(encrypted, args.output)
        print(99, flush=True)


def interrupted(signum, _frame):
    # Let context managers remove private snapshots on orderly cancellation.
    raise SystemExit(128 + signum)


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, interrupted)
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    create = commands.add_parser("create")
    for key in ("db", "uploads", "output"):
        create.add_argument("--" + key, type=Path, required=True)
    create.add_argument("--kind", choices=("database", "full"), required=True)
    create.add_argument("--bank-key-fd", type=int, default=None)
    create.add_argument("--bank-key-file", type=Path, default=None)
    create.add_argument("--meta-out", type=Path, default=None)
    create.add_argument("--format-version", type=int, choices=(1, 2), default=2)

    restore = commands.add_parser("restore")
    restore.add_argument("--input", type=Path, required=True)
    restore.add_argument("--destination", type=Path, required=True)
    restore.add_argument("--legacy-bank-key-file", type=Path, default=None)
    restore.add_argument("--meta-out", type=Path, default=None)

    verify_cmd = commands.add_parser("verify")
    verify_cmd.add_argument("--input", type=Path, required=True)
    verify_cmd.add_argument("--legacy-bank-key-file", type=Path, default=None)
    verify_cmd.add_argument("--json", action="store_true")

    options = parser.parse_args()
    try:
        secret = getpass.getpass().encode() if sys.stdin.isatty() else sys.stdin.buffer.readline().rstrip(b"\r\n")
        run(options, secret)
    except BackupError as exc:
        sys.exit(f"Care backup failed ({exc.code}): {exc}")
    except Exception as exc:
        sys.exit("Care backup failed: " + type(exc).__name__)
