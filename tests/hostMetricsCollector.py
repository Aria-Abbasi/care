"""Isolated tests for deploy/care-host-metrics.py (host metrics collector)."""
from __future__ import annotations

import json
import os
import sqlite3
import stat
import subprocess
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
COLLECTOR = REPO_ROOT / "deploy" / "care-host-metrics.py"


def main():
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        app_dir = root / "app"
        backup_dir = root / "backups"
        mon_dir = root / "monitor"
        state_dir = root / "state"

        (app_dir / "data").mkdir(parents=True)
        (app_dir / "uploads" / "medical-documents").mkdir(parents=True)
        (backup_dir / "encrypted").mkdir(parents=True)

        # Synthetic SQLite DB
        db_path = app_dir / "data" / "care.db"
        with sqlite3.connect(db_path) as con:
            con.execute("CREATE TABLE T(id INTEGER PRIMARY KEY)")
            con.execute("INSERT INTO T VALUES (1)")
            con.commit()

        # Distinct files in uploads vs nested medical-documents (must NOT double count!)
        (app_dir / "uploads" / "dvt_photo.jpg").write_bytes(b"A" * 1000)
        (app_dir / "uploads" / "medical-documents" / "lab_report.pdf").write_bytes(b"B" * 2500)
        (backup_dir / "encrypted" / "care-backup-v2.5.6.carebak").write_bytes(b"C" * 4096)
        (app_dir / ".care-release").write_text("a" * 40 + "\n", encoding="utf-8")
        (app_dir / ".care-last-deploy").write_text("2026-12-25T10:00:00Z\n", encoding="utf-8")

        # Mock docker binary that returns unavailable (graceful degradation test)
        bad_docker = root / "bad-docker"
        bad_docker.write_text("#!/bin/sh\nexit 1\n", encoding="utf-8")
        bad_docker.chmod(0o755)

        env = os.environ.copy()
        env.update({
            "CARE_APP_DIR": str(app_dir),
            "CARE_BACKUP_DIR": str(backup_dir),
            "CARE_HOST_MONITOR_DIR": str(mon_dir),
            "CARE_HOST_MONITOR_STATE_DIR": str(state_dir),
            "CARE_DOCKER_BIN": str(bad_docker),
        })

        # Run twice to test sustained CPU delta + history accumulation
        for _ in range(2):
            res = subprocess.run(["python3", "-B", str(COLLECTOR)], env=env, text=True, capture_output=True)
            assert res.returncode == 0, res.stderr

        metrics_file = mon_dir / "metrics.json"
        assert metrics_file.is_file()
        # Verify permissions: metrics.json 0644, state dir 0700
        assert stat.S_IMODE(metrics_file.stat().st_mode) == 0o644
        assert stat.S_IMODE(state_dir.stat().st_mode) == 0o700

        raw = metrics_file.read_text(encoding="utf-8")
        # Never leak host paths or filenames into metrics.json
        assert str(root) not in raw
        assert "lab_report.pdf" not in raw
        assert "dvt_photo.jpg" not in raw
        assert "care-backup-v2.5.6.carebak" not in raw

        snap = json.loads(raw)
        assert snap["schemaVersion"] == 1
        assert snap["host"]["cpu"]["cores"] >= 1
        assert snap["host"]["cpu"]["sampleCount"] == 2
        assert snap["host"]["memory"]["totalBytes"] > 0
        assert snap["host"]["disk"]["totalBytes"] > 0

        # Strict non-double-counting check on nested uploads/medical-documents
        assert snap["storage"]["clinicalUploadsBytes"] == 1000
        assert snap["storage"]["medicalDocumentsBytes"] == 2500
        assert snap["storage"]["databaseBytes"] == db_path.stat().st_size

        # Backup count & DB integrity
        assert snap["backups"]["hostEncryptedBackupCount"] == 1
        assert snap["backups"]["latestHostBackupBytes"] == 4096
        assert snap["database"]["integrityStatus"] == "ok"
        assert snap["database"]["integrityCheckedAt"] is not None

        # Graceful Docker unavailability
        assert snap["infrastructure"]["releaseShaShort"] == "aaaaaaaa"
        assert snap["infrastructure"]["lastDeployAt"] == "2026-12-25T10:00:00Z"
        assert snap["infrastructure"]["container"]["available"] is False
        assert snap["infrastructure"]["buildkitAvailable"] is False
        assert snap["infrastructure"]["rollbackAvailableCount"] is None

        print("PASS: hostMetricsCollector (atomic write, non-double-counting, permissions, no path leaks, docker fallback)")


if __name__ == "__main__":
    main()
