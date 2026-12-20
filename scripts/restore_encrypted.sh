#!/usr/bin/env bash
# Decrypt, verify, and extract a Care encrypted backup to a target directory (default: safe staging dir).
# Only accepts a fresh destination.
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

if [[ -z "$TARGET_DIR" ]]; then
  TARGET_DIR="$(mktemp -d /tmp/care-restore-verify.XXXXXXXX)/verified"
fi
mkdir -p "$(dirname "$TARGET_DIR")"
python3 -B "$(dirname "$0")/server_archive.py" restore "$ENC_FILE" "$TARGET_DIR" "$KEY_FILE"
echo "RESTORE_VERIFIED_DIR=$TARGET_DIR"
