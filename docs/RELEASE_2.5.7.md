# Care v2.5.7 — Self-Contained Encrypted Backup & Disaster Recovery

## Summary
Care v2.5.7 introduces Format v2 (`CAREPORT2`) self-contained encrypted backups so an administrator can restore the entire Care clinical, HR, payroll, uploads, medical documents, and encrypted banking dataset onto an empty replacement server using **only** the downloaded `.carebak` file and its single backup passphrase.

## Key Changes
1. **Format v2 (`CAREPORT2`) Self-Contained Cryptographic Archive (`scripts/portable_backup.py`)**
   - Single administrator passphrase -> `Scrypt(n=32768, r=8, p=3)` -> `HKDF-SHA256` key separation into independent `archive_key` and `bank_wrap_key` bound to a per-archive 16-byte `archive_id`.
   - Wraps `CARE_BANK_KEY` inside authenticated `bank-recovery.json` (AES-256-GCM, fresh 12-byte nonce, AAD bound to `archive_id`, `care.db` SHA-256, and backup `kind`).
   - Strictly excludes `.env`, `JWT_SECRET`, SSH/TLS keys, user password hashes, plaintext banking data, plaintext `CARE_BANK_KEY`, and internal backup tables (`BackupJob`, `BackupPreference`, `BackupDownload`, `BackupAudit`).
   - Full backward compatibility for verifying and restoring legacy Format v1 (`CAREPORT1`) `.carebak` archives.
2. **Secure Subprocess Key Handoff & Automatic Post-Creation Verification (`src/lib/backups.ts`, `src/app/api/admin/backups/*`)**
   - Pre-validates `CARE_BANK_KEY` format, independence from `JWT_SECRET`, and decryption against existing `BankAccount` rows before creating a backup.
   - Delivers `CARE_BANK_KEY` exclusively over private file descriptor 3 (`--bank-key-fd 3`)—never in argv, environment variables, logs, or temporary files.
   - Automatically verifies archive authenticity, SQLite integrity & foreign keys, attachment SHA-256s, banking recovery unwrap, and decryption of every `BankAccount` row before marking a backup `ready`.
   - Records non-sensitive operational events in additive `BackupAudit` table (`backup_requested`, `backup_succeeded`, `backup_failed`, `backup_downloaded`, `verification_succeeded`, `verification_failed`).
3. **Automated Server Disaster Recovery Tool (`scripts/restore_server.py`, `scripts/restore_admin.py`)**
   - Supports empty replacement servers (Case B) and controlled existing-server scenarios (Cases A, C, D, E) with `--dry-run`, pre-restore safety backups, atomic cutover, rollback on cutover error, fresh independent `JWT_SECRET`, and `restore_admin.py` Format v1/v2 compatibility.
4. **Additive, Rollback-Safe Database Migration (`prisma/schema.prisma`, `scripts/migrate_v2.py`)**
   - Adds nullable metadata fields to `BackupJob` (`formatVersion`, `appVersion`, `selfContained`, `includesBankRecovery`, `verificationStatus`, `verifiedAt`) and additive `BackupAudit` table.
   - Connects verified backup timestamps truthfully into Admin System Health (`src/lib/systemHealth.ts`).
5. **Administrator Backup Panel Redesign (`src/components/admin/BackupPanel.tsx`)**
   - Single-password workflow, Persian full-backup description and security warnings, password visibility toggles, live passphrase validation, truthful self-contained vs legacy badges, verification statuses, and responsive RTL light/dark layout.
