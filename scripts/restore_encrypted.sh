#!/usr/bin/env bash
# Decrypt, verify, and extract a Care encrypted backup to a target directory (default: safe staging dir).
# Never overwrites production live DB automatically without explicit --target.
set -euo pipefail
umask 077

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <backup.tar.gz.enc> [--target <dir>] [--key-file <path>]" >&2
  exit 1
fi

ENC_FILE=$1
shift
TARGET_DIR=""
KEY_FILE="${CARE_BACKUP_KEY_FILE:-/root/.care-backup.key}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target) TARGET_DIR=$2; shift 2 ;;
    --key-file) KEY_FILE=$2; shift 2 ;;
    *) echo "Unknown arg: $1" >&2; exit 1 ;;
  esac
done

[[ -f "$ENC_FILE" ]] || { echo "Encrypted backup not found: $ENC_FILE" >&2; exit 1; }
[[ -f "$KEY_FILE" ]] || { echo "Key file not found: $KEY_FILE" >&2; exit 1; }

if [[ -f "${ENC_FILE}.sha256" ]]; then
  sha256sum -c "${ENC_FILE}.sha256"
fi

if [[ -z "$TARGET_DIR" ]]; then
  TARGET_DIR=$(mktemp -d /tmp/care-restore-verify.XXXXXXXX)
else
  mkdir -p "$TARGET_DIR"
fi
chmod 700 "$TARGET_DIR"

openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:$KEY_FILE" -in "$ENC_FILE" | tar -C "$TARGET_DIR" -xzf -
(cd "$TARGET_DIR" && sha256sum -c SHA256SUMS >/dev/null)
python3 -c 'import sqlite3,sys; c=sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True); assert c.execute("PRAGMA integrity_check").fetchall()==[("ok",)]; assert c.execute("PRAGMA foreign_key_check").fetchall()==[]; c.close()' "$TARGET_DIR/care.db"

echo "RESTORE_VERIFIED_DIR=$TARGET_DIR"
