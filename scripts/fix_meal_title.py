"""Correct the legacy meal schedule title only. Dry run unless --apply is supplied."""
import argparse
import sqlite3
from contextlib import closing
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    mode = "rw" if args.apply else "ro"
    uri = args.database.resolve(strict=True).as_uri() + "?mode=" + mode
    where = "category='meal' AND title=? AND isActive=1"
    old = "ثبت نیجه غدا"
    with closing(sqlite3.connect(uri, uri=True)) as db, db:
        if args.apply:
            db.execute("BEGIN IMMEDIATE")
        count = db.execute("SELECT count(*) FROM Schedule WHERE " + where, (old,)).fetchone()[0]
        print("Matching active meal schedules:", count)
        if args.apply and count:
            changed = db.execute("UPDATE Schedule SET title=? WHERE " + where, ("ثبت نتیجه غذا", old))
            if changed.rowcount != count:
                raise RuntimeError("Unexpected schedule count")
            print("Corrected:", changed.rowcount)


if __name__ == "__main__":
    main()
