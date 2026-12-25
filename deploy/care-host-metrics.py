#!/usr/bin/env python3
"""Minimal, read-only host metrics collector for Care production server.

Generates an allowlisted, sanitized JSON snapshot (schemaVersion=1) with zero
secrets, zero host filesystem paths, zero raw Docker payloads, and zero patient
data. Runs via systemd timer every 45s while tiering expensive checks:
  - Fast (every run / 45s): CPU (delta + sustained rolling window), RAM
    (MemAvailable), Swap, root disk/inodes, host uptime, container status.
  - Medium (every 12 min): application storage breakdown (no nested double-count),
    backup archive totals, journald size.
  - Heavy (every 60 min): Docker allocated disk usage, rollback release count,
    BuildKit availability, last storage audit timestamp.
  - Integrity (every 6 hours): read-only SQLite PRAGMA integrity_check.
"""
from __future__ import annotations

import datetime
import json
import os
import re
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

SCHEMA_VERSION = 1
APP_DIR = Path(os.environ.get("CARE_APP_DIR", "/root/care-app"))
BACKUP_DIR = Path(os.environ.get("CARE_BACKUP_DIR", "/root/care-backups"))
MONITOR_DIR = Path(os.environ.get("CARE_HOST_MONITOR_DIR", "/var/lib/care-monitor"))
STATE_DIR = Path(os.environ.get("CARE_HOST_MONITOR_STATE_DIR", "/var/lib/care-monitor-state"))
CONTAINER_NAME = os.environ.get("CARE_CONTAINER_NAME", "care-web-app")
DOCKER_BIN = os.environ.get("CARE_DOCKER_BIN", "docker")

MEDIUM_INTERVAL_SEC = int(os.environ.get("CARE_MONITOR_STORAGE_INTERVAL_SEC", "720"))
HEAVY_INTERVAL_SEC = int(os.environ.get("CARE_MONITOR_DOCKER_INTERVAL_SEC", "3600"))
INTEGRITY_INTERVAL_SEC = int(os.environ.get("CARE_MONITOR_INTEGRITY_INTERVAL_SEC", "21600"))

SHA_RE = re.compile(r"^[0-9a-fA-F]{40}$")
CARE_RELEASE_REPOS = {"care-web", "care-rollback"}
PROTECTED_BASE_REFS = ("care-app-care-app:latest", "care-base:node22", "node:22-alpine")


def utc_now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def run_cmd(args: list[str], timeout: int = 15) -> subprocess.CompletedProcess[str] | None:
    try:
        return subprocess.run(args, text=True, capture_output=True, timeout=timeout, check=False)
    except Exception:
        return None


def read_proc_cpu_totals() -> tuple[int, int] | None:
    try:
        first = Path("/proc/stat").read_text(encoding="utf-8").splitlines()[0]
        parts = first.split()
        if parts[0] != "cpu" or len(parts) < 5:
            return None
        nums = [int(x) for x in parts[1:9]]
        idle = nums[3] + (nums[4] if len(nums) > 4 else 0)
        total = sum(nums)
        return total, idle
    except Exception:
        return None


def sample_cpu(state: dict) -> dict:
    cores = os.cpu_count() or None
    load_1m = load_5m = load_15m = None
    try:
        l1, l5, l15 = os.getloadavg()
        load_1m, load_5m, load_15m = round(l1, 2), round(l5, 2), round(l15, 2)
    except OSError:
        pass

    cur = read_proc_cpu_totals()
    prev = state.get("prevCpu")
    util_pct = None
    if cur and isinstance(prev, list) and len(prev) == 2:
        dt = cur[0] - int(prev[0])
        di = cur[1] - int(prev[1])
        if dt > 0:
            busy = max(0, dt - max(0, di))
            util_pct = round(min(100.0, max(0.0, (busy / dt) * 100.0)), 1)
    elif cur:
        # First invocation: take a short 200ms delta so initial sample is real (not 0).
        time.sleep(0.2)
        cur2 = read_proc_cpu_totals()
        if cur2 and cur2[0] > cur[0]:
            dt = cur2[0] - cur[0]
            di = cur2[1] - cur[1]
            busy = max(0, dt - max(0, di))
            util_pct = round(min(100.0, max(0.0, (busy / dt) * 100.0)), 1)
            cur = cur2

    if cur:
        state["prevCpu"] = [cur[0], cur[1]]

    history = [x for x in (state.get("cpuHistory") or []) if isinstance(x, (int, float))]
    if util_pct is not None:
        history.append(util_pct)
        history = history[-5:]
    state["cpuHistory"] = history

    sustained_pct = round(sum(history) / len(history), 1) if history else None
    return {
        "utilizationPercent": util_pct,
        "sustainedPercent": sustained_pct,
        "sampleCount": len(history),
        "cores": cores,
        "load1m": load_1m,
        "load5m": load_5m,
        "load15m": load_15m,
    }


def sample_memory() -> tuple[dict, dict]:
    mem: dict[str, int] = {}
    try:
        for line in Path("/proc/meminfo").read_text(encoding="utf-8").splitlines():
            parts = line.split()
            if len(parts) >= 2 and parts[0].endswith(":"):
                mem[parts[0][:-1]] = int(parts[1]) * 1024
    except Exception:
        return (
            {"totalBytes": None, "availableBytes": None, "usedBytes": None, "usedPercent": None},
            {"totalBytes": None, "usedBytes": None, "freeBytes": None, "usedPercent": None},
        )

    ram_total = mem.get("MemTotal")
    ram_avail = mem.get("MemAvailable")
    if ram_total is not None and ram_avail is not None and ram_total > 0:
        ram_avail = min(ram_avail, ram_total)
        ram_used = max(0, ram_total - ram_avail)
        ram_pct = round((ram_used / ram_total) * 100.0, 1)
    else:
        ram_used = None
        ram_pct = None

    swap_total = mem.get("SwapTotal")
    swap_free = mem.get("SwapFree")
    if swap_total is not None and swap_free is not None:
        swap_free = min(swap_free, swap_total)
        swap_used = max(0, swap_total - swap_free)
        swap_pct = round((swap_used / swap_total) * 100.0, 1) if swap_total > 0 else None
    else:
        swap_used = None
        swap_pct = None

    return (
        {
            "totalBytes": ram_total,
            "availableBytes": ram_avail,
            "usedBytes": ram_used,
            "usedPercent": ram_pct,
        },
        {
            "totalBytes": swap_total,
            "usedBytes": swap_used,
            "freeBytes": swap_free,
            "usedPercent": swap_pct,
        },
    )


def sample_root_disk() -> dict:
    try:
        st = os.statvfs("/")
        block_size = st.f_frsize or st.f_bsize
        total = st.f_blocks * block_size
        avail = st.f_bavail * block_size
        free_root = st.f_bfree * block_size
        used = max(0, total - free_root)
        # Match df usage semantics: used / (used + avail)
        denom = used + avail
        used_pct = round((used / denom) * 100.0, 1) if denom > 0 else None

        inodes_total = st.f_files if st.f_files > 0 else None
        inodes_free = st.f_favail if st.f_files > 0 else None
        inodes_used = max(0, st.f_files - st.f_ffree) if st.f_files > 0 else None
        inodes_pct = round((inodes_used / st.f_files) * 100.0, 1) if inodes_total else None
        return {
            "totalBytes": total,
            "usedBytes": used,
            "availableBytes": avail,
            "usedPercent": used_pct,
            "inodesTotal": inodes_total,
            "inodesUsed": inodes_used,
            "inodesFree": inodes_free,
            "inodesUsedPercent": inodes_pct,
        }
    except Exception:
        return {
            "totalBytes": None,
            "usedBytes": None,
            "availableBytes": None,
            "usedPercent": None,
            "inodesTotal": None,
            "inodesUsed": None,
            "inodesFree": None,
            "inodesUsedPercent": None,
        }


def sample_host_uptime() -> int | None:
    try:
        val = float(Path("/proc/uptime").read_text(encoding="utf-8").split()[0])
        return max(0, int(val))
    except Exception:
        return None


def sample_container() -> dict:
    p = run_cmd([DOCKER_BIN, "inspect", CONTAINER_NAME], timeout=8)
    if not p or p.returncode != 0:
        return {
            "available": False,
            "running": None,
            "health": None,
            "uptimeSeconds": None,
            "restartCount": None,
            "oomKilled": None,
        }
    try:
        obj = json.loads(p.stdout)[0]
        st = obj.get("State") or {}
        started_raw = st.get("StartedAt")
        uptime_sec = None
        if isinstance(started_raw, str) and started_raw and not started_raw.startswith("0001-"):
            norm = re.sub(r"\.\d+Z$", "Z", started_raw).replace("Z", "+00:00")
            dt = datetime.datetime.fromisoformat(norm)
            uptime_sec = max(0, int((datetime.datetime.now(datetime.timezone.utc) - dt).total_seconds()))
        return {
            "available": True,
            "running": bool(st.get("Running")),
            "health": (st.get("Health") or {}).get("Status"),
            "uptimeSeconds": uptime_sec,
            "restartCount": int(obj.get("RestartCount", 0)),
            "oomKilled": bool(st.get("OOMKilled", False)),
        }
    except Exception:
        return {
            "available": False,
            "running": None,
            "health": None,
            "uptimeSeconds": None,
            "restartCount": None,
            "oomKilled": None,
        }


def walk_tree_bytes(root: Path, exclude_dirs: set[Path] | None = None, exclude_names: set[str] | None = None) -> tuple[int, int]:
    """Return (logical_bytes, allocated_bytes) without following symlinks or double-counting excluded subtrees."""
    if not root.exists():
        return 0, 0
    excl_dirs = {p.resolve() for p in (exclude_dirs or set())}
    excl_names = exclude_names or set()
    logical = 0
    allocated = 0
    stack = [root]
    while stack:
        cur = stack.pop()
        try:
            st = cur.lstat()
        except OSError:
            continue
        if cur.is_symlink():
            continue
        if cur.is_dir():
            try:
                if cur.resolve() in excl_dirs:
                    continue
                for child in cur.iterdir():
                    if child.name in excl_names:
                        continue
                    stack.append(child)
            except OSError:
                continue
        elif cur.is_file():
            logical += st.st_size
            allocated += st.st_blocks * 512
    return logical, allocated


def sample_app_storage() -> tuple[dict, dict]:
    data_dir = APP_DIR / "data"
    uploads_dir = APP_DIR / "uploads"
    docs_dir = uploads_dir / "medical-documents"
    app_backups_dir = data_dir / ".care-backups"

    db_file = data_dir / "care.db"
    try:
        db_bytes = db_file.stat().st_size if db_file.is_file() else 0
    except OSError:
        db_bytes = 0
    wal_bytes = 0
    for suffix in ("-wal", "-shm"):
        wf = data_dir / f"care.db{suffix}"
        try:
            if wf.is_file():
                wal_bytes += wf.stat().st_size
        except OSError:
            pass

    docs_logical, docs_alloc = walk_tree_bytes(docs_dir)
    uploads_logical, uploads_alloc = walk_tree_bytes(uploads_dir, exclude_dirs={docs_dir})
    other_data_logical, other_data_alloc = walk_tree_bytes(
        data_dir,
        exclude_dirs={app_backups_dir},
        exclude_names={"care.db", "care.db-wal", "care.db-shm"},
    )

    host_bak_logical, host_bak_alloc = walk_tree_bytes(BACKUP_DIR)
    app_bak_logical, app_bak_alloc = walk_tree_bytes(app_backups_dir)

    # Encrypted backup archive inventory (counts, sizes, timestamps ONLY - no paths or filenames)
    enc_dir = BACKUP_DIR / "encrypted"
    enc_count = 0
    latest_enc_ts = None
    latest_enc_bytes = None
    if enc_dir.is_dir():
        newest_mtime = -1.0
        for item in enc_dir.iterdir():
            if item.is_file() and (item.name.endswith(".carebak") or item.name.endswith(".tar.gz.enc")):
                try:
                    st = item.stat()
                except OSError:
                    continue
                enc_count += 1
                if st.st_mtime > newest_mtime:
                    newest_mtime = st.st_mtime
                    latest_enc_bytes = st.st_size
                    latest_enc_ts = datetime.datetime.fromtimestamp(
                        st.st_mtime, tz=datetime.timezone.utc
                    ).strftime("%Y-%m-%dT%H:%M:%SZ")

    journal_bytes = None
    jdir = Path("/var/log/journal")
    if jdir.is_dir():
        jp = run_cmd(["du", "-s", "--block-size=1", str(jdir)], timeout=10)
        if jp and jp.returncode == 0:
            try:
                journal_bytes = int(jp.stdout.split()[0])
            except (IndexError, ValueError):
                pass

    storage_block = {
        "measuredAt": utc_now_iso(),
        "databaseBytes": db_bytes,
        "databaseWalBytes": wal_bytes,
        "clinicalUploadsBytes": uploads_logical,
        "clinicalUploadsAllocatedBytes": uploads_alloc,
        "medicalDocumentsBytes": docs_logical,
        "medicalDocumentsAllocatedBytes": docs_alloc,
        "otherAppDataBytes": other_data_logical,
        "otherAppDataAllocatedBytes": other_data_alloc,
        "backupsBytes": host_bak_logical + app_bak_logical,
        "backupsAllocatedBytes": host_bak_alloc + app_bak_alloc,
        "journalBytes": journal_bytes,
    }
    backup_block = {
        "hostEncryptedBackupCount": enc_count,
        "latestHostBackupAt": latest_enc_ts,
        "latestHostBackupBytes": latest_enc_bytes,
        "totalBackupBytes": host_bak_logical + app_bak_logical,
    }
    return storage_block, backup_block


def sample_docker_and_infra() -> dict:
    # Allocated Docker/containerd storage on disk (-x avoids crossing overlayfs mounts)
    docker_bytes = None
    du_targets = [str(p) for p in (Path("/var/lib/containerd"), Path("/var/lib/docker")) if p.exists()]
    if du_targets:
        dp = run_cmd(["du", "-sx", "--block-size=1", *du_targets], timeout=45)
        if dp and dp.returncode == 0:
            try:
                docker_bytes = sum(int(line.split()[0]) for line in dp.stdout.splitlines() if line.strip())
            except (IndexError, ValueError):
                pass

    # BuildKit availability
    bx = run_cmd([DOCKER_BIN, "buildx", "version"], timeout=5)
    buildkit_available = bool(bx and bx.returncode == 0)

    # Release SHA short + last deploy time
    release_sha = None
    last_deploy_at = None
    rel_file = APP_DIR / ".care-release"
    if rel_file.is_file():
        raw = rel_file.read_text(encoding="utf-8", errors="replace").strip()
        if SHA_RE.match(raw):
            release_sha = raw.lower()
        try:
            last_deploy_at = datetime.datetime.fromtimestamp(
                rel_file.stat().st_mtime, tz=datetime.timezone.utc
            ).strftime("%Y-%m-%dT%H:%M:%SZ")
        except OSError:
            pass
    last_dep_file = APP_DIR / ".care-last-deploy"
    if last_dep_file.is_file():
        val = last_dep_file.read_text(encoding="utf-8", errors="replace").strip()
        if val:
            last_deploy_at = val

    # Count distinct usable previous rollback images (excluding active & base images)
    rollback_count = None
    images_count = None
    active_img = None
    ap = run_cmd([DOCKER_BIN, "inspect", "-f", "{{.Image}}", CONTAINER_NAME], timeout=8)
    if ap and ap.returncode == 0:
        active_img = ap.stdout.strip()

    il = run_cmd([DOCKER_BIN, "image", "ls", "--no-trunc", "--format", "{{.ID}}\t{{.Repository}}:{{.Tag}}"], timeout=10)
    if il and il.returncode == 0:
        base_ids = set()
        release_ids = set()
        all_ids = set()
        for line in il.stdout.splitlines():
            if not line.strip():
                continue
            parts = line.split("\t")
            if len(parts) != 2:
                continue
            iid, tag = parts
            all_ids.add(iid)
            if tag in PROTECTED_BASE_REFS:
                base_ids.add(iid)
            repo = tag.rsplit(":", 1)[0]
            if repo in CARE_RELEASE_REPOS:
                release_ids.add(iid)
        images_count = len(all_ids)
        if active_img:
            prev_ids = {i for i in release_ids if i != active_img and i not in base_ids}
            rollback_count = len(prev_ids)
        else:
            rollback_count = None

    # Last daily storage audit timestamp from systemd
    last_audit_at = None
    sp = run_cmd(
        ["systemctl", "show", "-p", "ExecMainExitTimestamp", "--value", "care-storage-audit.service"],
        timeout=5,
    )
    if sp and sp.returncode == 0:
        ts_raw = sp.stdout.strip()
        if ts_raw and ts_raw != "n/a":
            # Convert systemd timestamp to UTC ISO via `date -u`
            dp2 = run_cmd(["date", "-u", "-d", ts_raw, "+%Y-%m-%dT%H:%M:%SZ"], timeout=5)
            if dp2 and dp2.returncode == 0 and dp2.stdout.strip():
                last_audit_at = dp2.stdout.strip()

    return {
        "measuredAt": utc_now_iso(),
        "dockerStorageBytes": docker_bytes,
        "dockerImagesCount": images_count,
        "buildkitAvailable": buildkit_available,
        "releaseShaShort": release_sha[:8] if release_sha else None,
        "lastDeployAt": last_deploy_at,
        "rollbackAvailableCount": rollback_count,
        "lastStorageAuditAt": last_audit_at,
    }


def sample_db_integrity() -> dict:
    db_file = APP_DIR / "data" / "care.db"
    if not db_file.is_file():
        return {"status": None, "checkedAt": None}
    try:
        con = sqlite3.connect(f"file:{db_file}?mode=ro", uri=True, timeout=5.0)
        try:
            res = con.execute("PRAGMA integrity_check").fetchall()
            fk = con.execute("PRAGMA foreign_key_check").fetchall()
            ok = res == [("ok",)] and fk == []
        finally:
            con.close()
        return {"status": "ok" if ok else "error", "checkedAt": utc_now_iso()}
    except Exception:
        return {"status": "error", "checkedAt": utc_now_iso()}


def atomic_write_json(path: Path, data: dict, mode: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.parent / f".{path.name}.tmp.{os.getpid()}"
    payload = (json.dumps(data, separators=(",", ":"), ensure_ascii=False) + "\n").encode("utf-8")
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(payload)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(str(tmp), mode)
        os.replace(str(tmp), str(path))
    except Exception:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def main() -> int:
    now_epoch = time.time()
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    os.chmod(str(STATE_DIR), 0o700)
    MONITOR_DIR.mkdir(parents=True, exist_ok=True)
    os.chmod(str(MONITOR_DIR), 0o755)

    state_file = STATE_DIR / "collector-state.json"
    state: dict = {}
    if state_file.is_file():
        try:
            state = json.loads(state_file.read_text(encoding="utf-8"))
        except Exception:
            state = {}

    force_all = "--force-all" in sys.argv

    # Fast tier (every run)
    cpu = sample_cpu(state)
    ram, swap = sample_memory()
    disk = sample_root_disk()
    host_uptime = sample_host_uptime()
    container = sample_container()

    # Medium tier (storage + backups + journal)
    if force_all or (now_epoch - float(state.get("lastMediumAt", 0)) >= MEDIUM_INTERVAL_SEC) or "storage" not in state:
        storage_block, backup_block = sample_app_storage()
        state["storage"] = storage_block
        state["backups"] = backup_block
        state["lastMediumAt"] = now_epoch
    else:
        storage_block = state["storage"]
        backup_block = state["backups"]

    # Heavy tier (Docker storage + infra)
    if force_all or (now_epoch - float(state.get("lastHeavyAt", 0)) >= HEAVY_INTERVAL_SEC) or "infra" not in state:
        infra_block = sample_docker_and_infra()
        state["infra"] = infra_block
        state["lastHeavyAt"] = now_epoch
    else:
        infra_block = state["infra"]

    # Integrity tier (read-only SQLite check every 6 hours)
    if force_all or (now_epoch - float(state.get("lastIntegrityAt", 0)) >= INTEGRITY_INTERVAL_SEC) or "dbIntegrity" not in state:
        db_integrity = sample_db_integrity()
        state["dbIntegrity"] = db_integrity
        state["lastIntegrityAt"] = now_epoch
    else:
        db_integrity = state["dbIntegrity"]

    # Derive storage maintenance status from current disk usage
    disk_pct = disk.get("usedPercent")
    if disk_pct is None:
        maint_status = None
    elif disk_pct >= 95:
        maint_status = "emergency"
    elif disk_pct >= 90:
        maint_status = "critical"
    elif disk_pct >= 80:
        maint_status = "warning"
    else:
        maint_status = "ok"

    snapshot = {
        "schemaVersion": SCHEMA_VERSION,
        "collectedAt": utc_now_iso(),
        "host": {
            "uptimeSeconds": host_uptime,
            "cpu": cpu,
            "memory": ram,
            "swap": swap,
            "disk": disk,
        },
        "storage": {
            **storage_block,
            "dockerStorageBytes": infra_block.get("dockerStorageBytes"),
        },
        "database": {
            "integrityStatus": db_integrity.get("status"),
            "integrityCheckedAt": db_integrity.get("checkedAt"),
        },
        "backups": backup_block,
        "infrastructure": {
            "measuredAt": infra_block.get("measuredAt"),
            "releaseShaShort": infra_block.get("releaseShaShort"),
            "lastDeployAt": infra_block.get("lastDeployAt"),
            "rollbackAvailableCount": infra_block.get("rollbackAvailableCount"),
            "lastStorageAuditAt": infra_block.get("lastStorageAuditAt"),
            "buildkitAvailable": infra_block.get("buildkitAvailable"),
            "dockerImagesCount": infra_block.get("dockerImagesCount"),
            "storageMaintenanceStatus": maint_status,
            "container": container,
        },
    }

    atomic_write_json(state_file, state, 0o600)
    atomic_write_json(MONITOR_DIR / "metrics.json", snapshot, 0o644)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
