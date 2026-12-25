# CARE v2.5.6 Release Notes

**Release Scope:** Infrastructure Optimization, BuildKit/Node 22 Alpine Base Migration, Automated Safe Storage Retention & Real Host Resource Monitoring Dashboard.
**Previous Production Version:** `v2.5.5` (`81f086770d7af73a882babc580992fb2bf521b12`)
**Schema Changes:** None (zero SQLite schema or clinical/HR business logic changes).

---

## 1. Key Changes

1. **Storage Maintenance & Retention Integration (`ops/storage-maintenance`)**:
   - Integrated `scripts/maintenance-storage.sh` (`--audit`, `--dry-run`, `--apply`, `--json`, `--dashboard-json`, `--protect-image`) with `scripts/deploy.sh` via a shared exclusive `flock` lock (`/run/care-ops.lock`).
   - Retains the active release plus **two previous usable rollback images**, required build base images, container dependencies, and unrelated images. Never executes unrestricted Docker prune (`-a` / `--volumes`) or `--force` removals.
   - Post-release cleanup runs only after production health and HR readiness pass, and any cleanup warning never triggers an application rollback.
2. **Docker Buildx / BuildKit & Clean `node:22-alpine` Base**:
   - Enabled official Ubuntu `docker-buildx` (`0.30.1`, BuildKit `v0.26.2`) on the host without restarting the Docker daemon.
   - Replaced the historical 60-layer `care-app-care-app:latest` build base with official `node:22-alpine` (tagged locally as `care-base:node22`, 4 layers, `61.5MB`), keeping `care-app-care-app:latest` as an offline fallback.
   - Added BuildKit cache mounts (`id=care-npm-cache`, `id=care-next-cache`) in `scripts/deploy.sh` (without silent fallback on genuine build failures), moved dynamic release metadata labels to the end of the `runner` stage to preserve full layer caching, and tuned build memory (`NODE_BUILD_HEAP_MB=1280`, `UV_THREADPOOL_SIZE=2`).
3. **Secure Host-Side Resource Monitoring Architecture**:
   - Added `deploy/care-host-metrics.py` + `deploy/care-host-metrics.service` + `deploy/care-host-metrics.timer` (45-second fast sampling for CPU delta/sustained rolling average, RAM `MemAvailable`, Swap, disk/inodes, uptime, container status; 12-minute non-overlapping storage & backup scan; 60-minute Docker allocated disk & rollback inventory; 6-hour read-only SQLite integrity check).
   - Collector writes an allowlisted, sanitized `schemaVersion=1` JSON snapshot atomically to `/var/lib/care-monitor/metrics.json` (`0644`), mounted read-only at `/app/monitor:ro` in `docker-compose.yml`. Never mounts `/var/run/docker.sock`, never exposes paths, secrets, raw Docker blobs, or patient data.
4. **ADMIN-Only System Health API & Redesigned Persian RTL Dashboard**:
   - Added `src/lib/systemHealth.ts` (strict allowlist schema validator, staleness detection, and multi-tier resource warning engine) and `src/app/api/admin/system-health/route.ts` (`ADMIN`-only, `private, no-store`, guarded in both middleware and route handler). Public `/api/health` remains strictly compatible and exposes no detailed host metrics.
   - Redesigned `/system-health` (`src/components/admin/SystemHealthDashboard.tsx`) with 6 Persian RTL sections, light/dark support, Jalali timestamps (`Asia/Tehran`), visibility-aware non-overlapping polling, collapsible technical details, and read-only monitoring controls only.

---

## 2. Metrics Collection Intervals

| Tier | Interval | Scope |
|---|---|---|
| Fast | `45s` (`care-host-metrics.timer`) | Host CPU (delta + 5-sample sustained average), RAM (`MemAvailable`), Swap, root disk & inodes, host uptime, container runtime status |
| Medium | `12 min` (`720s`) | Non-overlapping app storage breakdown (`care.db`, WAL/SHM, clinical uploads, medical documents, backups, journald) |
| Heavy | `60 min` (`3600s`) | Allocated Docker/containerd disk usage, rollback release count, BuildKit availability, last daily storage audit timestamp |
| Integrity | `6 hours` (`21600s`) | Read-only SQLite `PRAGMA integrity_check` & `PRAGMA foreign_key_check` |
| Daily Audit | Daily `04:15 UTC` (`care-storage-audit.timer`) | Read-only storage & rollback summary logged to journald |

---

## 3. Host Monitoring Installation & Removal Procedure

### Installation (Atomic & Reversible)

```bash
install -d -m 0755 /var/lib/care-monitor
install -d -m 0700 /var/lib/care-monitor-state
install -m 0755 deploy/care-host-metrics.py /usr/local/sbin/care-host-metrics.py
install -m 0644 deploy/care-host-metrics.service /etc/systemd/system/care-host-metrics.service
install -m 0644 deploy/care-host-metrics.timer /etc/systemd/system/care-host-metrics.timer
systemd-analyze verify /etc/systemd/system/care-host-metrics.service /etc/systemd/system/care-host-metrics.timer
systemctl daemon-reload
systemctl enable --now care-host-metrics.timer
systemctl start care-host-metrics.service
```

### Independent Removal / Rollback of Host Monitoring

Removing host monitoring never interrupts the clinical or HR application (the UI degrades gracefully to «اطلاعات منابع سرور میزبان در دسترس نیست»):

```bash
systemctl disable --now care-host-metrics.timer
rm -f /etc/systemd/system/care-host-metrics.timer /etc/systemd/system/care-host-metrics.service /usr/local/sbin/care-host-metrics.py
systemctl daemon-reload
rm -rf /var/lib/care-monitor-state
rm -f /var/lib/care-monitor/metrics.json
```

---

## 4. Maintenance Commands & Protected Resources

- **Read-only audit**: `bash scripts/maintenance-storage.sh --audit`
- **Dry-run preview**: `bash scripts/maintenance-storage.sh --dry-run`
- **Targeted cleanup**: `bash scripts/maintenance-storage.sh --apply`
- **Protected resources**: Live SQLite DB/WAL/SHM, `/root/care-app/uploads`, `/root/care-backups`, `.env`, `CARE_BANK_KEY`, `JWT_SECRET`, active production image, two previous usable rollback images (`v2.5.5` and `v2.4.3` after v2.5.6 deployment), `care-base:node22`, `node:22-alpine`, and `care-app-care-app:latest`.

---

## 5. Rollback Procedure

1. Never blindly overwrite `/root/care-app/data/care.db` with an older backup if newer live clinical or HR records exist.
2. Restore the previous verified image (`care-rollback:<v2.5.6-sha>`, pointing to `v2.5.5`) and previous `docker-compose.yml` from `/root/care-backups/pre-release-2.5.6-*` using Docker Compose (`up -d --no-build --wait care-app`).
3. Verify `https://care1.shop/api/health` returns `status=ok` and `hr.ready=true`.

---

## 6. Known Limitations

- The host monitoring collector relies on Linux `/proc` and systemd on the production host; in local non-Linux or collector-free environments, host resource cards display «در دسترس نیست» while all clinical, HR, and backup features operate normally.
- Last restore verification date is shown as «ثبت نشده» until a future release adds persistent restore-verification audit recording (intentionally never fabricated).
- Email/SMS external alerting is outside v2.5.6 scope.
