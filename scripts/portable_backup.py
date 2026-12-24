#!/usr/bin/env python3
"""Care portable backup. Run with Python 3.10+ and cryptography installed.

create --db PATH --uploads DIR --kind full|database --output FILE
restore --input FILE --destination NEW_DIRECTORY

Supply the passphrase on one UTF-8 stdin line, or enter it at the hidden prompt.
Restore writes only to a fresh, private staging directory. Review manifest.json,
reset all user passwords, generate a fresh JWT_SECRET, preserve the escrowed
CARE_BANK_KEY needed to decrypt existing BankAccount rows, and configure the app separately.
A database-only export needs its matching uploads to display images/documents.
"""
import argparse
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

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt

MAGIC = b"CAREPORT1"
CHUNK = 1024 * 1024
PHOTO = r"[A-Za-z0-9_-]{1,160}\.(?:jpe?g|png|webp)"
DOCUMENT = r"[a-f0-9-]{36}\.(?:pdf|jpg|png|webp)"
THUMB = r"[a-f0-9-]{36}\.thumb\.webp"
EXCLUDED = ("BackupJob", "BackupPreference", "BackupDownload")


def require(ok):
    if not ok:
        raise ValueError("Invalid or incomplete backup")


def cipher(password, header):
    require(len(header) == len(MAGIC) + 16 and header.startswith(MAGIC))
    key = Scrypt(salt=header[len(MAGIC):], length=32, n=32768, r=8, p=3).derive(password)
    return AESGCM(key)


# ZIP writes directly into a sequence of independently authenticated frames.
# A fresh salted key per archive and monotonic nonces bind order. An obligatory
# encrypted empty frame authenticates the end, even on exact chunk boundaries.
class EncryptedWriter:
    def __init__(self, sink, password):
        self.sink = sink
        self.header = MAGIC + os.urandom(16)
        self.aes = cipher(password, self.header)
        self.counter = 0
        self.buffer = bytearray()
        sink.write(self.header)

    def frame(self, data):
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


def decrypt(source, password, sink):
    header = source.read(len(MAGIC) + 16)
    aes = cipher(password, header)
    counter = 0
    while True:
        size = source.read(4)
        length = int.from_bytes(size, "big")
        require(len(size) == 4 and length <= CHUNK)
        data = aes.decrypt(counter.to_bytes(12, "big"), source.read(length + 16), header + size)
        if not data:
            require(not source.read(1))
            return
        sink.write(data)
        counter += 1


def check_db(db):
    require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)])
    require(db.execute("PRAGMA foreign_key_check").fetchone() is None)
    require(not db.execute('SELECT 1 FROM User WHERE passwordHash IS NOT ? LIMIT 1', ("!",)).fetchone())
    for table in EXCLUDED:
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone():
            require(db.execute(f'SELECT 1 FROM "{table}" LIMIT 1').fetchone() is None)


def snapshot(source, dest):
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


def references(database):
    result = {}
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        check_db(db)
        for (url,) in db.execute("SELECT photoUrl FROM ClinicalNote WHERE photoUrl IS NOT NULL"):
            match = re.fullmatch(r"/(api/photos|uploads)/(" + PHOTO + ")", url, re.I)
            require(match)
            name = "uploads/" + match[2]
            if match[1] == "api/photos" or name not in result:
                result[name] = (match[1] == "uploads", None, None)
        for key, thumb, size, digest in db.execute(
                "SELECT storageKey, thumbKey, sizeBytes, sha256 FROM MedicalDocumentAttachment"):
            require(re.fullmatch(DOCUMENT, key))
            result["uploads/medical-documents/" + key] = (False, size, digest.lower())
            if thumb is not None:
                require(re.fullmatch(THUMB, thumb))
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
    require(size > 0)
    return {"bytes": size, "sha256": digest.hexdigest()}


def source_path(name, legacy, uploads):
    relative = Path(name).relative_to("uploads")
    if relative.parts[0] == "medical-documents":
        root = Path(os.getenv("CARE_MEDICAL_DOCS_DIR") or uploads / "medical-documents")
        if relative.parts[1] == "thumbs":
            root = root / "thumbs"
            require(not root.is_symlink())
        return root / relative.name
    candidate = uploads / relative
    if legacy and not candidate.exists() and not candidate.is_symlink():
        return Path("public/uploads") / relative
    return candidate


def write_archive(args, db, encrypted):
    refs = references(db) if args.kind == "full" else {}
    # Leave capacity for the encrypted file, verification scratch file and database.
    total = db.stat().st_size + sum(source_path(name, info[0], args.uploads).lstat().st_size
                                    for name, info in refs.items())
    require(shutil.disk_usage(db.parent).free > 2 * total + db.stat().st_size + 100 * 1024**2)
    files = {}
    with zipfile.ZipFile(encrypted, "w", compression=zipfile.ZIP_STORED) as archive:
        for index, (name, (legacy, size, digest)) in enumerate({"care.db": (False, None, None), **refs}.items()):
            path = db if name == "care.db" else source_path(name, legacy, args.uploads)
            with open(path, "rb", opener=lambda p, flags: os.open(p, flags | os.O_NOFOLLOW | os.O_NONBLOCK)) as src:
                before = os.fstat(src.fileno())
                require(stat.S_ISREG(before.st_mode))
                entry = zipfile.ZipInfo(name)
                if name == "care.db":
                    entry.compress_type = zipfile.ZIP_DEFLATED
                with archive.open(entry, "w", force_zip64=True) as dst:
                    info = stream_copy(src, dst)
                require(before.st_size == info["bytes"] and before.st_mtime_ns == os.fstat(src.fileno()).st_mtime_ns)
                if size is not None:
                    require(info == {"bytes": size, "sha256": digest})
                files[name] = info
            current = 10 + 60 * (index + 1) // (len(refs) + 1)
            if current > 10 + 60 * index // (len(refs) + 1):
                print(current, flush=True)
        manifest = {"format": 1, "appVersion": os.getenv("CARE_APP_VERSION", "unknown"), "createdUtc": datetime.now(timezone.utc).isoformat(),
                    "kind": args.kind, "files": files, "database": "care.db", "timezone": "Asia/Tehran",
                    "requiresPasswordReset": True, "requiresBankKeyPreservation": True,
                    "excluded": ["credentials", "environment", *EXCLUDED]}
        archive.writestr("manifest.json", json.dumps(manifest, indent=2))
    encrypted.finish()


def unpack(source, password, work, restore):
    # First authenticate the complete archive. Never use extractall or trust
    # archive paths. Only DB-derived, validated names may reach the filesystem.
    with tempfile.TemporaryFile(dir=work) as plain:
        decrypt(source, password, plain)
        with zipfile.ZipFile(plain) as archive:
            names = set(archive.namelist())
            require(len(names) == len(archive.infolist()))
            require(all(i.compress_type == zipfile.ZIP_STORED or (i.filename == "care.db" and i.compress_type == zipfile.ZIP_DEFLATED) for i in archive.infolist()))
            require(archive.getinfo("manifest.json").file_size <= 64 * CHUNK)
            raw = archive.read("manifest.json")
            manifest = json.loads(raw)
            require(manifest["format"] == 1 and manifest["kind"] in ("database", "full"))
            files = manifest["files"]
            require(names == set(files) | {"manifest.json"})
            required = (sum(entry.file_size for entry in archive.infolist()) if restore
                        else archive.getinfo("care.db").file_size)
            require(required + 50 * 1024**2 < shutil.disk_usage(work).free)
            with archive.open("care.db") as src, (work / "care.db").open("xb") as dst:
                require(stream_copy(src, dst) == files["care.db"])
            refs = references(work / "care.db")
            if manifest["kind"] == "database":
                refs = {}
            require(set(files) == set(refs) | {"care.db"})
            for name, (_, size, digest) in refs.items():
                with archive.open(name) as src:
                    if restore:
                        target = work / name
                        target.parent.mkdir(parents=True, exist_ok=True)
                        with target.open("xb") as dst:
                            info = stream_copy(src, dst)
                    else:
                        info = stream_copy(src)
                    require(info == files[name])
                    if size is not None:
                        require(info == {"bytes": size, "sha256": digest})
            if restore:
                (work / "manifest.json").write_bytes(raw)


def run(args, password):
    require(len(password.decode("utf-8")) >= 12)
    if args.command == "restore":
        destination = args.destination.absolute()
        destination.mkdir(mode=0o700)
        try:
            with args.input.open("rb") as source:
                unpack(source, password, destination, True)
        except BaseException:
            shutil.rmtree(destination)
            raise
        return
    print(1, flush=True)
    with tempfile.TemporaryDirectory(dir=args.output.absolute().parent) as tmp:
        root = Path(tmp)
        db = root / "care.db"
        snapshot(args.db, db)
        print(10, flush=True)
        encrypted = root / "encrypted"
        with encrypted.open("xb") as sink:
            write_archive(args, db, EncryptedWriter(sink, password))
        db.unlink()
        print(75, flush=True)
        with encrypted.open("rb") as source:
            unpack(source, password, root, False)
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
    restore = commands.add_parser("restore")
    restore.add_argument("--input", type=Path, required=True)
    restore.add_argument("--destination", type=Path, required=True)
    options = parser.parse_args()
    try:
        secret = getpass.getpass().encode() if sys.stdin.isatty() else sys.stdin.buffer.readline().rstrip(b"\r\n")
        run(options, secret)
    except Exception as exc:
        sys.exit("Care backup failed: " + type(exc).__name__)
