"""Rehearse the migration twice on isolated copies, comparing all original columns."""
import sqlite3
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from migrate_v2 import migrate


def verify(source):
    with TemporaryDirectory() as root:
        path = Path(root) / "copy.db"
        old = sqlite3.connect(source.resolve(strict=True).as_uri() + "?mode=ro", uri=True)
        copy = sqlite3.connect(path)
        old.backup(copy)
        copy.close()
        tables = [r[0] for r in old.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
        migrate(path)
        migrate(path)
        new = sqlite3.connect(path)
        count = 0
        for table in tables:
            name = '"' + table.replace('"', '""') + '"'
            fields = ','.join('"' + r[1].replace('"', '""') + '"' for r in old.execute(f"PRAGMA table_info({name})"))
            query = f"SELECT {fields} FROM {name} ORDER BY rowid"
            before = old.execute(query).fetchall()
            if before != new.execute(query).fetchall():
                raise RuntimeError(f"Data mismatch: {table}")
            count += len(before)
        if new.execute("pragma integrity_check").fetchall() != [("ok",)] or new.execute("pragma foreign_key_check").fetchone():
            raise RuntimeError("Integrity check failed")
        old.close()
        new.close()
        print(f"{source}: {len(tables)} tables, {count} rows unchanged")


if __name__ == "__main__":
    if not sys.argv[1:]:
        raise SystemExit("Usage: verify_migration.py DATABASE [DATABASE ...]")
    for arg in sys.argv[1:]:
        verify(Path(arg))
