"""Run the version backfill against synthetic legacy tables only."""
from pathlib import Path
import sqlite3
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from migrate_v2 import current_versions


def fixture():
    db = sqlite3.connect(":memory:")
    db.executescript("""
    CREATE TABLE Medication(id TEXT PRIMARY KEY, isActive BOOLEAN);
    CREATE TABLE Prescription(id TEXT PRIMARY KEY, medicationId TEXT, createdAt DATETIME,
        isActive BOOLEAN, endedReason TEXT);
    CREATE TABLE Schedule(id TEXT, medicationId TEXT, prescriptionId TEXT, isActive BOOLEAN);
    INSERT INTO Medication VALUES ('a',1),('b',0),('c',1),('d',1);
    INSERT INTO Prescription VALUES ('a1','a',10,0,NULL),('a2','a',20,1,NULL),
        ('b1','b',20,0,NULL),('c1','c',30,0,'حذف فعالیت از لیست برنامه‌ها');
    INSERT INTO Schedule VALUES ('s1','a','a1',0),('s2','a','a2',1);
    """)
    return db


db = fixture()
before = list(db.iterdump())
current_versions(db)
assert db.execute("SELECT currentPrescriptionId FROM Medication ORDER BY id").fetchall() == [
    ("a2",), ("b1",), (None,), (None,)
]
db.execute("UPDATE Medication SET currentPrescriptionId=NULL WHERE id='a'")
current_versions(db)
assert db.execute("SELECT currentPrescriptionId FROM Medication WHERE id='a'").fetchone() == (None,)
for row in before:
    if row.startswith(('INSERT INTO "Prescription"', 'INSERT INTO "Schedule"')):
        assert row in list(db.iterdump())

for sql in [
    "UPDATE Prescription SET createdAt=20 WHERE id='a1'",
    "UPDATE Prescription SET isActive=1 WHERE id='a1'",
    "UPDATE Schedule SET isActive=1 WHERE id='s1'",
]:
    db = fixture()
    db.execute(sql)
    try:
        current_versions(db)
        raise AssertionError("Ambiguous history accepted")
    except RuntimeError as error:
        assert "Ambiguous" in str(error)
    assert not any(r[1] == "currentPrescriptionId" for r in db.execute("pragma table_info(Medication)"))
print("Synthetic current-version migration and ambiguity guards passed")
