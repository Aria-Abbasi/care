# Care Production Server Storage & Maintenance Guide

This guide documents safe storage auditing, Docker image retention, system log limits, rollback verification, emergency low-disk procedures, and future build infrastructure optimizations for the Care single-host production server (`https://care1.shop`).

---

## 1. Protected Resources (Never Delete or Modify Manually)

The following resources are strictly protected during all maintenance operations:

- **Live Clinical & Financial Data**: `/root/care-app/data/care.db` (and `-wal`/`-shm`), `/root/care-app/uploads/` (DVT images, medical documents, thumbnails).
- **Backups**: `/root/care-backups/` (all `pre-release-*` snapshots and `/root/care-backups/encrypted/*.carebak` / `.tar.gz.enc`).
- **Secrets & TLS**: `/root/care-app/.env`, `/root/.care-bank.key`, `/etc/care/care-bank.key`, `/root/.care-backup.key`, `/etc/letsencrypt/`.
- **Active & Rollback Docker Images**:
  - The currently running `care-web:<active-sha>` image referenced by `care-web-app` and `/root/care-app/.care-release`.
  - At least **two previous usable deployment images** (`care-web:<prev>` and their `care-rollback:<next>` aliases).
  - Required build base images (`care-app-care-app:latest`, `care-base:node22`, `node:22-alpine`).
  - Any image referenced by any running or stopped container, any non-Care repository image, or any dangling image without verifiable Care ownership labels (`org.care.owned=true` or `com.docker.compose.project=care-app`).
- **Internal Storage Paths**: Never manually delete files inside `/var/lib/docker/` or `/var/lib/containerd/`. Always use Docker CLI interfaces.
- **Forbidden Commands**: Never run unrestricted destructive commands such as `docker system prune -a`, `docker system prune --volumes`, `docker volume prune`, `docker image prune -a`, `docker builder prune -a`, `docker container prune`, or `docker image rm -f`.

---

## 2. Storage Inventory Procedure (Read-Only)

Run a complete read-only storage inventory before any cleanup:

```bash
df -hT
df -i
docker system df -v
docker image ls --no-trunc
docker ps -a --no-trunc
journalctl --disk-usage
du -sh /var/lib/containerd /var/lib/docker /var/log/journal /var/log/nginx /root/care-app/data /root/care-app/uploads /root/care-backups
```

Or use the built-in read-only audit script (default mode is `--audit`):

```bash
bash /root/care-app/.care-releases/$(cat /root/care-app/.care-release)/scripts/maintenance-storage.sh --audit
# Machine-readable JSON (full operational view):
bash scripts/maintenance-storage.sh --audit --json
# Redacted JSON suitable for a future authenticated admin health dashboard (no host paths or secrets):
bash scripts/maintenance-storage.sh --audit --dashboard-json
```

---

## 3. Image Retention Policy

Care follows a strict chronological retention policy derived from actual deployment metadata (never lexicographic Git SHA sorting):

1. **Active Release**: Running container image ID + `.care-release` SHA (`care-web:<active>`).
2. **Rollback Depth (`--keep-releases 2`, minimum `2`)**: Two most recent distinct previous usable release image IDs, resolved via:
   - Explicit `care-rollback:<sha>` chain starting from active `.care-release`,
   - `/root/care-backups/pre-release-*/image` ordered by modification time,
   - `/root/care-app/.care-releases/<sha>` ordered by modification time,
   - `org.care.build.timestamp` label or Docker image `Created` timestamp.
3. **Safety Guard**: If fewer than two previous usable rollback images exist on the host, the script refuses to delete any tagged `care-web:*` or `care-rollback:*` release images.
4. **Legacy Builder Intermediate Layers**: On hosts without `docker-buildx-plugin`, legacy multi-stage builds leave dangling `deps`, `builder`, and intermediate step images (`<none>:<none>`). The maintenance script retains the newest Care `deps` stage cache image by default (`--keep-latest-deps-cache`) to speed up subsequent builds and removes only verified Care-owned obsolete dangling/intermediate images without `--force`.
5. **Locking & Mid-Run Safety**: Both `scripts/deploy.sh` and `scripts/maintenance-storage.sh` share an exclusive `flock` lock (`/run/care-ops.lock`). Before every single `docker image rm`, `maintenance-storage.sh` re-verifies that `.care-release`, active container ID, and active image ID have not changed; any state change immediately aborts with exit code `4`.

---

## 4. Dry-Run & Manual Cleanup Commands

### Dry-Run (Always Run First)

```bash
bash scripts/maintenance-storage.sh --dry-run
```

Inspect the candidate list and protected image IDs. Dry-run performs zero deletions.

### Targeted Cleanup (`--apply`)

```bash
# Standard safe cleanup (keeps active + 2 previous rollbacks + base images + latest deps cache):
bash scripts/maintenance-storage.sh --apply

# With conservative age gate (only remove obsolete Care images older than 7 days):
bash scripts/maintenance-storage.sh --apply --min-age-hours 168

# Also conservatively prune unused dangling build cache older than 14 days (never uses -a; skipped if unrelated containers/images exist):
bash scripts/maintenance-storage.sh --apply --prune-build-cache --cache-age-hours 336
```

### Exit Codes

| Exit Code | Meaning |
|---|---|
| `0` | Success (including idempotent no-op) |
| `1` | Invalid CLI arguments or unexpected runtime error |
| `2` | Missing/invalid `.care-release` SHA or active container metadata (`--apply` blocked) |
| `3` | Concurrent deployment or maintenance lock held (`/run/care-ops.lock`) |
| `4` | Production state changed during cleanup (aborted safely) |
| `5` | One or more `docker image rm` calls failed (no `--force` fallback) |
| `6` | Free disk space remains below `--min-free-kb` |

---

## 5. Logging Limits & Retention

### Systemd Journald

Persistent drop-in installed at `/etc/systemd/journald.conf.d/90-care-storage.conf` (tracked copy in `deploy/90-care-storage.conf`; original `/etc/systemd/journald.conf` preserved untouched):

```ini
[Journal]
SystemMaxUse=500M
SystemKeepFree=2G
SystemMaxFileSize=50M
MaxRetentionSec=30day
```

Validate effective configuration and check usage:

```bash
systemd-analyze cat-config systemd/journald.conf | grep -Ev '^\s*#|^\s*$'
journalctl --disk-usage
```

Manual safe vacuum if ever needed:

```bash
journalctl --rotate
journalctl --vacuum-size=500M
```

### Nginx Logrotate

Managed by `/etc/logrotate.d/nginx` (`daily`, `rotate 14`, `compress`, `delaycompress`). Verify without modifying logs:

```bash
logrotate -d /etc/logrotate.d/nginx
```

### Docker Container Logs

Configured in `docker-compose.yml` per service (`json-file`, `max-size: "10m"`, `max-file: "5"` — maximum 50MB total per container). Do not manually truncate active `*-json.log` files or modify `/etc/docker/daemon.json` without a planned maintenance window.

---

## 6. Monitoring & Alert Thresholds

Configurable disk usage thresholds in `scripts/maintenance-storage.sh`:

- **Warning**: `80%` used (`CARE_DISK_WARN_PCT`)
- **Critical**: `90%` used (`CARE_DISK_CRIT_PCT`)
- **Emergency**: `95%` used (`CARE_DISK_EMERG_PCT`)

### Periodic Read-Only Audit Timer

A lightweight daily read-only systemd timer (`deploy/care-storage-audit.timer` / `deploy/care-storage-audit.service`) runs a read-only storage and rollback check and logs structured status to journald without performing unattended deletions. Unattended destructive cleanup must remain disabled until operators explicitly authorize it.

### Future Admin Dashboard Integration

The public endpoint `https://care1.shop/api/health` intentionally exposes only boolean `storage.spaceAvailable` and never leaks host paths or infrastructure details. For a future authenticated admin health panel, `maintenance-storage.sh --audit --dashboard-json` emits a path-redacted JSON payload containing only disk byte counts, percentage/severity status, journal bytes, and release/rollback counts.

---

## 7. Rollback Verification

Before and after any cleanup, verify that both rollback images exist and can start a Node 22 process cleanly in complete network isolation:

```bash
for ref in \
  "care-web:$(cat /root/care-app/.care-release)" \
  "care-rollback:$(cat /root/care-app/.care-release)" \
  "care-app-care-app:latest"; do
  docker image inspect -f "{{.Id}}" "$ref"
  docker run --rm --network none --entrypoint node "$ref" -e "console.log(process.version)"
done
```

Remember that `care-rollback:<release-sha>` points to the image that was running **before** `<release-sha>` was deployed, not `<release-sha>` itself. Always resolve tags to full `sha256:...` image IDs before deciding retention.

---

## 8. Troubleshooting

- **Exit code 2 (`missing_release_file` or metadata mismatch)**: Verify `/root/care-app/.care-release` matches the 40-character SHA of the running container's `care-web:<sha>` image. Do not run `--apply` until resolved.
- **Exit code 3 (lock contention)**: Check whether a deployment (`scripts/deploy.sh`) or another maintenance session is active (`lsof /run/care-ops.lock`). Wait for it to finish.
- **Containerd disk usage does not drop immediately after `docker image rm`**: Under Docker 29 + containerd snapshotter, garbage collection can take 5–15 seconds to reclaim unreferenced overlayfs snapshots. Re-check `df -h /` and `du -sh /var/lib/containerd` after 10 seconds.
- **Legacy builder leaves dozens of `<none>:<none>` layers**: Removing a leaf dangling image exposes its parent step image as a new dangling leaf. `maintenance-storage.sh --apply` handles this automatically by iterating up to 20 passes while respecting protected images and never using `--force`.

---

## 9. Emergency Low-Disk Procedure (> 90% Used)

If root filesystem usage exceeds `90%` and production is at risk:

1. **Check live health and active timers first** (never restart `care-web-app` or touch `/root/care-app/data`):
   ```bash
   curl -fsS http://127.0.0.1:8080/api/health
   df -h /
   ```
2. **Run read-only audit and dry-run**:
   ```bash
   bash scripts/maintenance-storage.sh --dry-run
   journalctl --disk-usage
   ```
3. **Vacuum system journal safely** (if > 500M):
   ```bash
   journalctl --rotate && journalctl --vacuum-size=250M
   ```
4. **Run targeted Care Docker cleanup** (preserves active + 2 rollbacks + base):
   ```bash
   bash scripts/maintenance-storage.sh --apply
   ```
5. **If still critical** and old non-backup temporary directories exist in `/tmp` or stale `apt` caches exist, inspect carefully (`du -sh /tmp/* /var/cache/apt`) before taking any targeted OS cleanup action. Never touch `/root/care-backups/`, `/root/care-app/data/`, `/root/care-app/uploads/`, or secret key files.

---

## 10. Build Infrastructure Optimization Plan (Future Release Window)

Audit of the `v2.5.5` production build (~`597s`) identified three primary causes of slow builds and excessive containerd growth:

1. **Missing `docker-buildx-plugin` (Legacy Builder Active)**:
   - The host has `docker.io 29.1.3`, `containerd 2.2.2`, and `docker-compose-v2 2.40.3`, without `docker-buildx-plugin`.
   - Without BuildKit, `scripts/deploy.sh` cannot enable `RUN --mount=type=cache,target=/root/.npm` or `RUN --mount=type=cache,target=/build/.next/cache`, forcing cold `npm ci` and Next.js rebuilds and leaving ~10–15 dangling intermediate images (~`3.5–4.0GB` unpacked) after every build.
2. **Bloated 60-Layer Fallback Base Image (`care-app-care-app:latest`)**:
   - `care-app-care-app:latest` (`1.7GB` virtual / `422.9MB` content, `60` layers) is a historical Care application image rather than a minimal Node runtime. Every new `care-web:<sha>` image inherits ~`1.3GB` of dead historical layers (`69` layers total, `1.9GB` virtual).
3. **CPU/RAM Constraints (2 vCPU, 1.9Gi RAM + 2.0Gi Swap)**:
   - Cold Next.js builds with `NODE_OPTIONS="--max-old-space-size=1536"` spill into swap, extending compilation time. (The `5.0MB` build context itself is already lean due to `.dockerignore`.)

### Recommended Future Improvements (Requires Dedicated Maintenance Window)

1. **Install `docker-buildx-plugin`** (official Ubuntu/Docker package):
   - Automatically activates `DOCKER_BUILDKIT=1` in `scripts/deploy.sh`, enabling persistent `/root/.npm` and `/build/.next/cache` cache mounts and eliminating legacy dangling step images.
   - Expected impact: build duration reduced from ~`10 min` to ~`2–3 min` on incremental releases; ~`2–3GB` less dangling layer churn per build.
2. **Pull Official `node:22-alpine` and Tag Locally as `care-base:node22`**:
   - `scripts/deploy.sh` already checks `node:22-alpine` and `care-base:node22` before falling back to `care-app-care-app:latest`.
   - Expected impact: final `care-web:<sha>` image shrinks from `1.9GB` virtual (`468MB` content, `69` layers) to ~`350–450MB` virtual (~`150MB` content, ~`15` layers), reclaiming an additional ~`1.3–1.8GB` after two release cycles once old `care-app-care-app`-based rollbacks rotate out.
3. **Optional Host Resource Upgrade**:
   - Current `48GB` disk has **~38GB free (`21%` used)** after maintenance, which provides years of headroom for clinical data (~`11.6MB` total) and backups (~`88MB` total) plus comfortable room for releases when retention is enforced.
   - Upgrading RAM from `2GB` to `4GB` (if desired during a future VPS resize) would eliminate swap pressure during Next.js compilation, while disk upgrade is **not urgently needed**.
