# Care Encrypted Backup & Key Management Procedure

## Encryption Standard
- Requires Python 3.10+ with cryptography. New server archives use the existing portable backup AES-GCM/Scrypt writer with a separate server format. These archives include secrets and are distinct from administrator downloads.
- Only restore older CBC archives from trusted storage with their original checksum sidecar. Their checksum does not authenticate the source. Always specify a new target directory.
- Integrity: `SHA256SUMS` inside the archive + `.sha256` sidecar file + SQLite `PRAGMA integrity_check` & `PRAGMA foreign_key_check`.
- Scope: Consistent SQLite backup (`care.db`), clinical photos (`uploads/` and legacy `public/uploads/`), medical document attachments (`uploads/medical-documents/`), `docker-compose.yml`, `.env`, and `.care-release`.

## Key Management Rules
1. **Never store the decryption key inside `/root/care-backups/` or Git.**
2. Store the active key on the server at `/root/.care-backup.key` with `chmod 600` (`root:root`).
3. Keep an **offline recovery copy** of the key in a separate password manager / secure offline vault.
4. Generate the key once with:
   ```bash
   (umask 077; openssl rand -base64 48 > /root/.care-backup.key)
   ```

## Creating a Verified Encrypted Backup
```bash
bash scripts/backup_encrypted.sh
```
The script automatically decrypts into a temporary directory, verifies every file's SHA-256 checksum, validates SQLite integrity and foreign keys, and deletes the temp directory on exit.

## Restoring and Verifying a Backup
```bash
bash scripts/restore_encrypted.sh /root/care-backups/encrypted/care-backup-YYYYMMDD_HHMMSS.tar.gz.enc --target /tmp/care-restore
```
To restore production:
1. Stop the container: `cd /root/care-app && docker compose stop care-app`
2. Preserve current files before overwriting.
3. Copy verified `care.db` to `/root/care-app/data/care.db` and `uploads/` to `/root/care-app/uploads/`.
4. Fix ownership: `chown -R 1001:1001 /root/care-app/data /root/care-app/uploads && chmod -R u+rwX,go-rwx /root/care-app/data /root/care-app/uploads`
5. Start container and check `/api/health`: `docker compose up -d --no-build --wait care-app`
