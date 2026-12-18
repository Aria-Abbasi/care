#!/usr/bin/env bash
# Encrypted backup of Care SQLite DB, clinical uploads, medical documents, and config.
# Encryption key is NEVER stored inside the backup archive itself.
set -euo pipefail
umask 077

APP_DIR="${CARE_APP_DIR:-/root/care-app}"
BACKUP_ROOT="${CARE_BACKUP_ROOT:-/root/care-backups/encrypted}"
KEY_FILE="${CARE_BACKUP_KEY_FILE:-/root/.care-backup.key}"

if [[ ! -f "$KEY_FILE" ]]; then
  echo "Backup encryption key not found at $KEY_FILE." >&2
  echo "Generate once with: (umask 077; openssl rand -base64 48 > '$KEY_FILE')" >&2
  echo "Store an offline copy of $KEY_FILE in your password manager — NEVER inside $BACKUP_ROOT." >&2
  exit 1
fi

mkdir -p "$BACKUP_ROOT"
chmod 700 "$BACKUP_ROOT"

ts=$(date -u +%Y%m%d_%H%M%S)
work=$(mktemp -d /tmp/care-enc-backup.XXXXXXXX)
trap 'rm -rf "$work"' EXIT

# 1. Consistent SQLite online-safe backup
python3 - "$APP_DIR/data/care.db" "$work/care.db" <<'PY'
import sqlite3, sys
src = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
dst = sqlite3.connect(sys.argv[2])
src.backup(dst)
assert dst.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
assert dst.execute("PRAGMA foreign_key_check").fetchall() == []
src.close()
dst.close()
PY

# 2. Snapshot uploads (clinical photos + medical documents) & compose config
mkdir -p "$work/uploads"
if [[ -d "$APP_DIR/uploads" ]]; then
  rsync -a "$APP_DIR/uploads/" "$work/uploads/"
fi
for f in docker-compose.yml .env .care-release; do
  if [[ -f "$APP_DIR/$f" ]]; then cp -a "$APP_DIR/$f" "$work/$f"; fi
done

# 3. Manifest & SHA-256 checksums
(cd "$work" && find . -type f ! -name 'SHA256SUMS' -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS)

# 4. Create tar.gz and encrypt with AES-256-CBC + PBKDF2 (200,000 iterations)
out_file="$BACKUP_ROOT/care-backup-${ts}.tar.gz.enc"
tar -C "$work" -czf - . | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass "file:$KEY_FILE" -out "$out_file"
chmod 600 "$out_file"
sha256sum "$out_file" > "${out_file}.sha256"
chmod 600 "${out_file}.sha256"

# 5. Immediate non-destructive decryption + checksum + SQLite integrity verification
verify_dir="$work/verify"
mkdir -p "$verify_dir"
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:$KEY_FILE" -in "$out_file" | tar -C "$verify_dir" -xzf -
(cd "$verify_dir" && sha256sum -c SHA256SUMS >/dev/null)
python3 -c 'import sqlite3,sys; c=sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True); assert c.execute("PRAGMA integrity_check").fetchall()==[("ok",)]; assert c.execute("PRAGMA foreign_key_check").fetchall()==[]; c.close()' "$verify_dir/care.db"

echo "ENCRYPTED_BACKUP_VERIFIED=$out_file"
