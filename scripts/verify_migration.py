"""Rehearse the migration twice on isolated copies, comparing all original columns and proving idempotency."""
import sqlite3
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from migrate_v2 import migrate

# Tables where additive backfill/seed rows are intentionally inserted when absent
SEED_OR_BACKFILL_TABLES = {"DvtSession", "MedicalDocumentType", "BodyPart"}


def snapshot_tables(con, tables):
    snap = {}
    for table in tables:
        name = '"' + table.replace('"', '""') + '"'
        fields = ",".join('"' + r[1].replace('"', '""') + '"' for r in con.execute(f"PRAGMA table_info({name})"))
        snap[table] = con.execute(f"SELECT {fields} FROM {name} ORDER BY rowid").fetchall()
    return snap


def verify(source):
    with TemporaryDirectory() as root:
        path = Path(root) / "copy.db"
        old = sqlite3.connect(source.resolve(strict=True).as_uri() + "?mode=ro", uri=True)
        copy = sqlite3.connect(path)
        old.backup(copy)
        copy.close()
        tables = [r[0] for r in old.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
        before_snap = snapshot_tables(old, tables)

        migrate(path, backup_dir=Path(root) / "b1")
        after1_con = sqlite3.connect(path)
        all_tables_1 = [r[0] for r in after1_con.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
        after1_all = snapshot_tables(after1_con, all_tables_1)
        after1_con.close()

        migrate(path, backup_dir=Path(root) / "b2")
        new = sqlite3.connect(path)
        all_tables_2 = [r[0] for r in new.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
        if set(all_tables_1) != set(all_tables_2):
            raise RuntimeError("Table set changed on second migration run")
        after2_all = snapshot_tables(new, all_tables_2)
        if after1_all != after2_all:
            raise RuntimeError("Second migration run was not idempotent")

        count = 0
        for table in tables:
            name = '"' + table.replace('"', '""') + '"'
            fields = ",".join('"' + r[1].replace('"', '""') + '"' for r in old.execute(f"PRAGMA table_info({name})"))
            before = before_snap[table]
            after = new.execute(f"SELECT {fields} FROM {name} ORDER BY rowid").fetchall()
            if table in SEED_OR_BACKFILL_TABLES:
                # All pre-existing rows must remain intact (no mutation or deletion)
                after_set = set(after)
                if any(row not in after_set for row in before):
                    raise RuntimeError(f"Original rows lost or altered: {table}")
            elif before != after:
                raise RuntimeError(f"Data mismatch: {table}")
            count += len(before)
        if new.execute("pragma integrity_check").fetchall() != [("ok",)] or new.execute("pragma foreign_key_check").fetchone():
            raise RuntimeError("Integrity check failed")
        old.close()
        new.close()
        print(f"{source}: {len(tables)} tables, {count} rows unchanged (idempotent)")


if __name__ == "__main__":
    if not sys.argv[1:]:
        raise SystemExit("Usage: verify_migration.py DATABASE [DATABASE ...]")
    for arg in sys.argv[1:]:
        verify(Path(arg))
