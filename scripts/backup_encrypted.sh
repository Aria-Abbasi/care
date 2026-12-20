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
out_file="$BACKUP_ROOT/care-backup-${ts}.tar.gz.enc"
python3 -B "$(dirname "$0")/server_archive.py" create "$APP_DIR" "$out_file" "$KEY_FILE"
sha256sum "$out_file" > "${out_file}.sha256"
echo "ENCRYPTED_BACKUP_VERIFIED=$out_file"
