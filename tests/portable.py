"""End-to-end portable archive checks with synthetic SQLite + files only."""
import hashlib
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
from contextlib import closing
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "portable_backup.py"
PASS = "آزمایش-پشتیبان-1234"


def call(*args, password=PASS, ok=True):
    res = subprocess.run([sys.executable, SCRIPT, *args], input=password + "\n",
                         encoding="utf-8", capture_output=True, timeout=45, env=env)
    assert (res.returncode == 0) == ok, (res.stdout, res.stderr)
    if ok and args[0] == "create":
        progress = list(map(int, res.stdout.splitlines()))
        assert progress == sorted(set(progress)) and progress[0] == 1 and progress[-1] == 99


with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    uploads = root / "uploads"
    docs = root / "docs"
    env = {**os.environ, "CARE_MEDICAL_DOCS_DIR": str(docs)}
    uploads.mkdir()
    (docs / "thumbs").mkdir(parents=True)
    photo = uploads / "photo.jpg"
    photo.write_bytes(b"clinical image")
    (uploads / ".env").write_text("secret")
    key = "a" * 36 + ".pdf"
    thumb = "a" * 36 + ".thumb.webp"
    original = os.urandom(2 * 1024 * 1024 + 73)
    (docs / key).write_bytes(original)
    (docs / "thumbs" / thumb).write_bytes(b"thumbnail")
    db = root / "live.db"
    with closing(sqlite3.connect(db)) as live:
        live.executescript("""
        PRAGMA journal_mode=WAL;
        CREATE TABLE User(passwordHash TEXT);
        INSERT INTO User VALUES ('sensitive_hash');
        CREATE TABLE ClinicalNote(photoUrl TEXT);
        INSERT INTO ClinicalNote VALUES ('/uploads/photo.jpg');
        CREATE TABLE MedicalDocumentAttachment(storageKey,thumbKey,sizeBytes,sha256);
        CREATE TABLE BackupPreference(value);
        CREATE TABLE BackupJob(value);
        INSERT INTO BackupJob VALUES ('private_job');
        INSERT INTO BackupPreference VALUES ('private_preference');
        """)
        live.execute("INSERT INTO MedicalDocumentAttachment VALUES (?,?,?,?)",
                     (key, thumb, len(original), hashlib.sha256(original).hexdigest()))
        live.commit()
        create = ["create", "--db", db, "--uploads", uploads, "--output", root / "backup", "--kind"]
        restore = ["restore", "--input", root / "backup", "--destination", root / "restored"]
        call(*create, "full")
        assert live.execute("SELECT passwordHash FROM User").fetchone() == ("sensitive_hash",)
        backup = root / "backup"
        assert backup.stat().st_mode & 0o077 == 0
        raw = backup.read_bytes()
        assert b"clinical image" not in raw and b"SQLite format" not in raw
        restored = root / "restored"
        call(*restore, password="wrong password", ok=False)
        assert not restored.exists()
        for tampered in (raw[:-20], raw + b"x", raw[:100] + bytes([raw[100] ^ 1]) + raw[101:]):
            backup.write_bytes(tampered)
            call(*restore, ok=False)
            assert not restored.exists()
        backup.write_bytes(raw)
        call(*restore)
        call(*restore, ok=False)
        assert (restored / "uploads/photo.jpg").read_bytes() == photo.read_bytes()
        assert not (restored / "uploads/.env").exists()
        assert (restored / "uploads/medical-documents" / key).read_bytes() == original
        assert (restored / "uploads/medical-documents/thumbs" / thumb).read_bytes() == b"thumbnail"
        snapshot = (restored / "care.db").read_bytes()
        assert all(value not in snapshot for value in (b"sensitive_hash", b"private_job", b"private_preference"))
        backup.unlink()
        (docs / key).write_bytes(bytes(len(original)))
        call(*create, "full", ok=False)
        assert not backup.exists()
        (docs / key).write_bytes(original)
        photo.unlink()
        call(*create, "full", ok=False)
        photo.symlink_to(uploads / ".env")
        call(*create, "full", ok=False)
        call(*create, "database")
        call(*restore[:-1], root / "database")
        assert not (root / "database/uploads").exists()
        assert json.loads((root / "database/manifest.json").read_text())["kind"] == "database"
        backup.unlink()
        live.execute("UPDATE ClinicalNote SET photoUrl='/api/photos/../../leak.jpg'")
        live.commit()
        call(*create, "full", ok=False)
        assert not backup.exists()
print("Portable backup and restore tests passed")
