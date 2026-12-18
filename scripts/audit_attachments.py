#!/usr/bin/env python3
"""Read-only Medical Document attachment integrity & storage audit tool.

Inspects MedicalDocumentAttachment rows in SQLite against private disk files
in CARE_MEDICAL_DOCS_DIR (or CARE_UPLOAD_DIR/medical-documents) and reports:
- Missing original files and missing thumbnail files
- Orphaned disk files (not referenced by any MedicalDocumentAttachment row)
- SHA-256 and byte-size integrity mismatches
- Total storage bytes (originals, thumbnails, orphaned, overall)
"""
import argparse
import hashlib
import json
import os
import sqlite3
import sys
from pathlib import Path


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def resolve_docs_dir(explicit: str | None) -> Path:
    if explicit:
        return Path(explicit).resolve()
    env_docs = os.environ.get("CARE_MEDICAL_DOCS_DIR")
    if env_docs:
        return Path(env_docs).resolve()
    upload_dir = Path(os.environ.get("CARE_UPLOAD_DIR", "uploads")).resolve()
    return (upload_dir / "medical-documents").resolve()


def audit_attachments(db_path: Path, docs_dir: Path) -> dict:
    con = sqlite3.connect(f"{db_path.resolve(strict=True).as_uri()}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    cur = con.cursor()
    cur.execute("PRAGMA query_only = ON;")

    tables = {
        r[0]
        for r in cur.execute(
            "SELECT name FROM sqlite_master WHERE type='table'"
        ).fetchall()
    }
    if "MedicalDocumentAttachment" not in tables:
        con.close()
        return {
            "ok": False,
            "error": "MedicalDocumentAttachment table not found in database",
            "database": str(db_path.resolve()),
            "docsDir": str(docs_dir),
        }

    rows = [
        dict(r)
        for r in cur.execute(
            """SELECT a.id, a.documentId, a.storageKey, a.thumbKey, a.originalName,
                      a.mimeType, a.sizeBytes, a.sha256, a.deletedAt,
                      d.registrationNumber, d.deletedAt AS docDeletedAt
               FROM "MedicalDocumentAttachment" a
               LEFT JOIN "MedicalDocument" d ON d.id = a.documentId"""
        ).fetchall()
    ]
    con.close()

    thumbs_dir = docs_dir / "thumbs"
    expected_originals: set[str] = set()
    expected_thumbs: set[str] = set()

    missing_files = []
    missing_thumbs = []
    sha256_mismatches = []
    size_mismatches = []

    active_count = 0
    soft_deleted_count = 0
    verified_original_bytes = 0
    verified_thumb_bytes = 0

    for row in rows:
        is_deleted = row["deletedAt"] is not None or row["docDeletedAt"] is not None
        if is_deleted:
            soft_deleted_count += 1
        else:
            active_count += 1

        storage_key = row["storageKey"]
        expected_originals.add(storage_key)
        orig_path = docs_dir / storage_key

        if not orig_path.is_file():
            missing_files.append(
                {
                    "attachmentId": row["id"],
                    "documentId": row["documentId"],
                    "registrationNumber": row["registrationNumber"],
                    "storageKey": storage_key,
                    "originalName": row["originalName"],
                    "softDeleted": is_deleted,
                }
            )
        else:
            st = orig_path.stat()
            verified_original_bytes += st.st_size
            if st.st_size != int(row["sizeBytes"]):
                size_mismatches.append(
                    {
                        "attachmentId": row["id"],
                        "storageKey": storage_key,
                        "expectedBytes": int(row["sizeBytes"]),
                        "actualBytes": st.st_size,
                    }
                )
            actual_hash = sha256_file(orig_path)
            if actual_hash != row["sha256"]:
                sha256_mismatches.append(
                    {
                        "attachmentId": row["id"],
                        "documentId": row["documentId"],
                        "registrationNumber": row["registrationNumber"],
                        "storageKey": storage_key,
                        "expectedSha256": row["sha256"],
                        "actualSha256": actual_hash,
                    }
                )

        thumb_key = row["thumbKey"]
        if thumb_key:
            expected_thumbs.add(thumb_key)
            thumb_path = thumbs_dir / thumb_key
            if not thumb_path.is_file():
                missing_thumbs.append(
                    {
                        "attachmentId": row["id"],
                        "thumbKey": thumb_key,
                        "softDeleted": is_deleted,
                    }
                )
            else:
                verified_thumb_bytes += thumb_path.stat().st_size

    orphaned_files = []
    orphaned_bytes = 0
    if docs_dir.is_dir():
        for entry in sorted(docs_dir.iterdir()):
            if entry.is_file() and entry.name not in expected_originals:
                sz = entry.stat().st_size
                orphaned_bytes += sz
                orphaned_files.append(
                    {"path": str(entry), "name": entry.name, "kind": "original", "sizeBytes": sz}
                )
    if thumbs_dir.is_dir():
        for entry in sorted(thumbs_dir.iterdir()):
            if entry.is_file() and entry.name not in expected_thumbs:
                sz = entry.stat().st_size
                orphaned_bytes += sz
                orphaned_files.append(
                    {"path": str(entry), "name": entry.name, "kind": "thumb", "sizeBytes": sz}
                )

    total_storage_bytes = verified_original_bytes + verified_thumb_bytes + orphaned_bytes
    healthy = (
        len(missing_files) == 0
        and len(sha256_mismatches) == 0
        and len(size_mismatches) == 0
    )

    return {
        "ok": healthy,
        "database": str(db_path.resolve()),
        "docsDir": str(docs_dir),
        "counts": {
            "totalDbAttachments": len(rows),
            "activeAttachments": active_count,
            "softDeletedAttachments": soft_deleted_count,
            "missingFiles": len(missing_files),
            "missingThumbs": len(missing_thumbs),
            "sha256Mismatches": len(sha256_mismatches),
            "sizeMismatches": len(size_mismatches),
            "orphanedDiskFiles": len(orphaned_files),
        },
        "storageBytes": {
            "originals": verified_original_bytes,
            "thumbnails": verified_thumb_bytes,
            "orphaned": orphaned_bytes,
            "total": total_storage_bytes,
        },
        "missingFiles": missing_files,
        "missingThumbs": missing_thumbs,
        "sha256Mismatches": sha256_mismatches,
        "sizeMismatches": size_mismatches,
        "orphanedDiskFiles": orphaned_files,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "database",
        type=Path,
        nargs="?",
        default=Path("prisma/care.db"),
        help="Path to SQLite database (default: prisma/care.db)",
    )
    parser.add_argument(
        "--docs-dir",
        type=str,
        default=None,
        help="Override CARE_MEDICAL_DOCS_DIR path",
    )
    args = parser.parse_args()

    docs_dir = resolve_docs_dir(args.docs_dir)
    report = audit_attachments(args.database, docs_dir)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
