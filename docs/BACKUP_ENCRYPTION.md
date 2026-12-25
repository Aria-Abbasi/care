# Care Encrypted Backup & Key Management Procedure (v2.5.7)

## 1. Portable Self-Contained Administrator Backups (`.carebak`, Format v2)
- Created from the Care Administrator interface (`/backups`) or `scripts/portable_backup.py create`.
- Uses a single administrator-selected backup passphrase (12–128 characters, UTF-8 / Persian supported).
- **Cryptographic Architecture (`CAREPORT2` / Format v2):**
  - 41-byte authenticated header: `CAREPORT2` (9B) + unique random `salt` (16B) + unique random `archive_id` (16B).
  - Single master key derived with `Scrypt(n=32768, r=8, p=3)`.
  - Two cryptographically separated 256-bit keys derived with `HKDF-SHA256` (salt = `archive_id`):
    1. `archive_key` (`info="care-backup-v2:archive-stream"`): framed AES-256-GCM encryption of the ZIP archive (1 MiB chunks, monotonic nonces, AAD = `header + frame_size`, explicit EOF frame).
    2. `bank_wrap_key` (`info="care-backup-v2:bank-key-wrap"`): independent AES-256-GCM wrapping of `CARE_BANK_KEY` inside `bank-recovery.json`, with fresh 12-byte nonce and AAD bound to `care-bank-recovery-v2:{archive_id}:{care.db_sha256}:{kind}`.
- **Included in a Full Format v2 Backup:**
  - Consistent SQLite snapshot (`care.db`) via SQLite Backup API + `VACUUM` + `PRAGMA integrity_check` + `PRAGMA foreign_key_check`.
  - All clinical, HR, payroll, loan, advance, settlement, and encrypted `BankAccount` records.
  - All referenced clinical photos (`uploads/`), medical document attachments (`uploads/medical-documents/`), and thumbnails (`uploads/medical-documents/thumbs/`).
  - Encrypted banking recovery envelope (`bank-recovery.json`) bound to this exact archive.
  - Authenticated `manifest.json` (`format=2`, `selfContained=true`, `includesBankRecovery=true`, SHA-256 checksums, schema digest).
- **Strictly Excluded:**
  - Full `.env` file, `JWT_SECRET`, SSH/TLS private keys, server credentials, active session tokens, user password hashes (scrubbed to `'!'`), plaintext banking values, plaintext `CARE_BANK_KEY`, and operational backup tables (`BackupJob`, `BackupPreference`, `BackupDownload`, `BackupAudit`).
- **Secure Key Handoff:**
  - The Care web server validates `CARE_BANK_KEY` against existing `BankAccount` records before starting a backup and passes the key to `scripts/portable_backup.py` exclusively via private file descriptor (`--bank-key-fd 3`)—never in argv, environment variables, logs, or temporary files.
- **Automatic Independent Verification:**
  - Every newly created `.carebak` is immediately decrypted and verified in an isolated temporary directory (archive authentication, manifest, SHA-256 of DB and every attachment, SQLite integrity & foreign keys, `bank-recovery.json` unwrap, and AES-256-GCM decryption of every `BankAccount` row) before being marked `ready`.

## 2. Backward Compatibility with Legacy Backups (Format v1, `CAREPORT1`)
- Existing `.carebak` files created before v2.5.7 remain supported for verification (`portable_backup.py verify`) and restoration (`restore_server.py`).
- Legacy v1 archives do **not** contain `bank-recovery.json` and are explicitly labeled as legacy (`پشتیبان قدیمی`) and not self-contained.
- If a legacy v1 archive contains encrypted `BankAccount` rows, restoration requires supplying the independently retained original `CARE_BANK_KEY` via `--legacy-bank-key-file`.

## 3. Server-Side Operational Backups (`scripts/backup_encrypted.sh`)
- Distinct from administrator `.carebak` downloads; used by server operators during upgrades and maintenance.
- Requires Python 3.10+ with `cryptography`.
- Store the server operational backup key at `/root/.care-backup.key` with `chmod 600` (`root:root`) and keep an independent offline recovery copy.
- Keep existing independent emergency escrow copies of `CARE_BANK_KEY` intact; self-contained `.carebak` backups add disaster recovery capability without replacing existing operational escrow.

## 4. Disaster Recovery
See [DISASTER_RECOVERY.md](./DISASTER_RECOVERY.md) for the complete Persian and command-line recovery procedure on empty replacement servers and existing servers.
