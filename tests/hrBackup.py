"""Exercise Care's actual migration and encrypted portable backup on synthetic records."""
import os
import sqlite3
import subprocess
import sys
from pathlib import Path

db = Path(sys.argv[1])
assert str(db).startswith('/tmp/care-tests.') and db.name == 'hr252.ts.db'
root = db.parent
for _ in range(2):
    subprocess.run([sys.executable, '-B', 'scripts/migrate_v2.py', db], check=True)
with sqlite3.connect(db) as conn:
    assert not conn.execute('pragma foreign_key_check').fetchall()
    for sql in ["DELETE FROM Payment", "UPDATE PayslipSnapshot SET content='{}'"]:
        try:
            conn.execute(sql)
        except sqlite3.IntegrityError:
            continue
        raise AssertionError(sql)
uploads = root / 'hr-uploads'
uploads.mkdir()
archive = root / 'hr.enc'
dest = root / 'hr-restored'
for args in [['create','--db',db,'--uploads',uploads,'--output',archive,'--kind','full'],
             ['restore','--input',archive,'--destination',dest]]:
    subprocess.run([sys.executable,'scripts/portable_backup.py',*args],check=True,
                   input='synthetic-only-passphrase\n',text=True,
                   env={**os.environ,'CARE_MEDICAL_DOCS_DIR':str(uploads/'medical-documents')})
with sqlite3.connect(db) as source, sqlite3.connect(dest/'care.db') as restored:
    for table in ['Personnel','BankAccount','Payment','PayrollRecord','PayslipSnapshot','HrAudit']:
        rows = source.execute('SELECT * FROM '+table).fetchall()
        assert rows and rows == restored.execute('SELECT * FROM '+table).fetchall()
    assert not restored.execute('pragma foreign_key_check').fetchall()
print('HR migration and restore passed')
