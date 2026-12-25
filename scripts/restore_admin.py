"""Set an initial admin password only in an offline portable restore."""
import argparse
import getpass
import json
import sqlite3
import subprocess
from pathlib import Path


def initialize(directory, username, password):
    directory = directory.resolve(strict=True)
    manifest_path = directory / 'manifest.json'
    if not manifest_path.is_file():
        manifest_path = directory / '.restore-manifest.json'
    manifest = json.loads(manifest_path.read_text())
    if manifest.get('format') not in (1, 2) or manifest.get('requiresPasswordReset') is not True:
        raise ValueError('Expected a fresh portable restore')
    if len(password.strip()) < 12 or len(password.encode()) > 72:
        raise ValueError('Enter at least 12 characters, maximum 72 UTF-8 bytes')
    database = directory / 'care.db'
    if database.is_symlink():
        raise ValueError('Unexpected database link')
    code = 'process.stdout.write(require("bcryptjs").hashSync(require("fs").readFileSync(0,"utf8"), 12))'
    hashed = subprocess.check_output(['node', '-e', code], cwd=Path(__file__).resolve().parents[1],
                                     input=password.encode()).decode()
    connection = sqlite3.connect(database.as_uri() + '?mode=rw', uri=True)
    try:
        with connection:
            connection.execute('PRAGMA trusted_schema=OFF')
            result = connection.execute("""
                UPDATE User SET passwordHash=?, updatedAt=CAST(strftime('%s','now') AS INTEGER)*1000
                WHERE username=? AND role='ADMIN' AND isActive=1 AND passwordHash='!'
                AND NOT EXISTS (SELECT 1 FROM User WHERE passwordHash IS NOT '!')
            """, (hashed, username))
            if result.rowcount != 1:
                raise ValueError('Expected a fresh restore and one active administrator')
    finally:
        connection.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    parser.add_argument('username')
    args = parser.parse_args()
    password = getpass.getpass('New admin password: ')
    if password != getpass.getpass('Repeat: '):
        parser.error('Passwords do not match')
    initialize(args.directory, args.username, password)
