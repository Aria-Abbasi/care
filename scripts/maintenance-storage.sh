#!/usr/bin/env bash
# Safe, targeted storage audit and maintenance utility for Care production hosts.
# Default mode is read-only (--audit). Never executes unrestricted Docker prune
# or forced image removal, and never touches databases, uploads, backups, or keys.
set -euo pipefail

MODE="audit"
APP_DIR="${CARE_APP_DIR:-/root/care-app}"
BACKUP_DIR="${CARE_BACKUP_DIR:-/root/care-backups}"
CONTAINER_NAME="${CARE_CONTAINER_NAME:-care-web-app}"
KEEP_RELEASES="${CARE_KEEP_PREVIOUS_RELEASES:-2}"
MIN_AGE_HOURS="${CARE_MIN_IMAGE_AGE_HOURS:-0}"
MIN_FREE_KB=0
WARN_PCT="${CARE_DISK_WARN_PCT:-80}"
CRIT_PCT="${CARE_DISK_CRIT_PCT:-90}"
EMERG_PCT="${CARE_DISK_EMERG_PCT:-95}"
KEEP_LATEST_DEPS_CACHE=1
PRUNE_BUILD_CACHE=0
CACHE_AGE_HOURS="${CARE_CACHE_AGE_HOURS:-336}"
CACHE_KEEP_STORAGE="${CARE_CACHE_KEEP_STORAGE:-2GB}"
EXTRA_PROTECT_REFS=()
LOCK_FILE="${CARE_LOCK_FILE:-}"
USE_LOCK=1
OUTPUT_FORMAT="text"
DOCKER_BIN="${CARE_DOCKER_BIN:-docker}"
DF_PATH="${CARE_DF_PATH:-/}"
JOURNAL_DIR="${CARE_JOURNAL_DIR:-/var/log/journal}"

usage() {
  cat <<'USAGE'
Usage: maintenance-storage.sh [OPTIONS]

Modes (mutually exclusive; default: --audit):
  --audit                     Read-only storage inventory and candidate report
  --dry-run                   Show exact protected set and removal plan without deleting
  --apply                     Execute targeted removal of verified obsolete Care images

Options:
  --app-dir DIR               Care application directory (default: /root/care-app)
  --backup-dir DIR            Care backups directory (default: /root/care-backups)
  --container NAME            Active Care container name (default: care-web-app)
  --keep-releases N           Previous usable releases to retain (minimum: 2, default: 2)
  --min-age-hours N           Only remove obsolete Care images older than N hours (default: 0)
  --min-free-kb KB            Fail with exit 6 if free space on / is below KB after run
  --warn-pct N                Warning disk usage threshold % (default: 80)
  --crit-pct N                Critical disk usage threshold % (default: 90)
  --emerg-pct N               Emergency disk usage threshold % (default: 95)
  --keep-latest-deps-cache    Retain newest Care deps stage cache image (default)
  --no-keep-latest-deps-cache Do not retain dangling deps stage cache image
  --prune-build-cache         Conservatively prune unused build cache older than --cache-age-hours
                              (only when host has zero unrelated containers/images; never uses -a)
  --cache-age-hours N         Age filter for build cache cleanup (min: 24, default: 336)
  --lock-file PATH            Exclusive flock file shared with deploy.sh
  --no-lock                   Skip acquiring flock (only when caller already holds lock)
  --json                      Output full structured JSON report
  --dashboard-json            Output path-redacted read-only JSON suitable for admin health UI
  -h, --help                  Show this help message

Exit codes:
  0  Success
  1  Invalid arguments or unexpected runtime error
  2  Missing/invalid production metadata or active container state (blocks --apply)
  3  Concurrent deployment or maintenance lock held
  4  Production state changed during maintenance (aborted safely)
  5  One or more targeted image removals failed (never falls back to --force or prune)
  6  Free disk space remains below --min-free-kb
USAGE
}

mode_set=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --audit|--dry-run|--apply)
      if [[ "$mode_set" == "1" ]]; then
        echo "Specify only one of --audit, --dry-run, or --apply" >&2
        exit 1
      fi
      MODE="${1#--}"
      mode_set=1
      shift
      ;;
    --app-dir)
      APP_DIR="${2:?Missing value for --app-dir}"
      shift 2
      ;;
    --backup-dir)
      BACKUP_DIR="${2:?Missing value for --backup-dir}"
      shift 2
      ;;
    --container)
      CONTAINER_NAME="${2:?Missing value for --container}"
      shift 2
      ;;
    --keep-releases)
      KEEP_RELEASES="${2:?Missing value for --keep-releases}"
      shift 2
      ;;
    --min-age-hours)
      MIN_AGE_HOURS="${2:?Missing value for --min-age-hours}"
      shift 2
      ;;
    --min-free-kb)
      MIN_FREE_KB="${2:?Missing value for --min-free-kb}"
      shift 2
      ;;
    --warn-pct)
      WARN_PCT="${2:?Missing value for --warn-pct}"
      shift 2
      ;;
    --crit-pct)
      CRIT_PCT="${2:?Missing value for --crit-pct}"
      shift 2
      ;;
    --emerg-pct)
      EMERG_PCT="${2:?Missing value for --emerg-pct}"
      shift 2
      ;;
    --keep-latest-deps-cache)
      KEEP_LATEST_DEPS_CACHE=1
      shift
      ;;
    --no-keep-latest-deps-cache)
      KEEP_LATEST_DEPS_CACHE=0
      shift
      ;;
    --prune-build-cache)
      PRUNE_BUILD_CACHE=1
      shift
      ;;
    --cache-age-hours)
      CACHE_AGE_HOURS="${2:?Missing value for --cache-age-hours}"
      shift 2
      ;;
    --cache-keep-storage)
      CACHE_KEEP_STORAGE="${2:?Missing value for --cache-keep-storage}"
      shift 2
      ;;
    --protect-image)
      EXTRA_PROTECT_REFS+=("${2:?Missing value for --protect-image}")
      shift 2
      ;;
    --lock-file)
      LOCK_FILE="${2:?Missing value for --lock-file}"
      shift 2
      ;;
    --no-lock)
      USE_LOCK=0
      shift
      ;;
    --json)
      OUTPUT_FORMAT="json"
      shift
      ;;
    --dashboard-json)
      OUTPUT_FORMAT="dashboard-json"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

validate_uint() {
  local name="$1" val="$2"
  if [[ ! "$val" =~ ^[0-9]+$ ]]; then
    echo "Invalid integer for $name: $val" >&2
    exit 1
  fi
}

validate_uint "--keep-releases" "$KEEP_RELEASES"
validate_uint "--min-age-hours" "$MIN_AGE_HOURS"
validate_uint "--min-free-kb" "$MIN_FREE_KB"
validate_uint "--warn-pct" "$WARN_PCT"
validate_uint "--crit-pct" "$CRIT_PCT"
validate_uint "--emerg-pct" "$EMERG_PCT"
validate_uint "--cache-age-hours" "$CACHE_AGE_HOURS"

if (( KEEP_RELEASES < 2 )); then
  echo "Safety policy requires --keep-releases >= 2 (got $KEEP_RELEASES)" >&2
  exit 1
fi
if (( CACHE_AGE_HOURS < 24 )); then
  echo "Safety policy requires --cache-age-hours >= 24 (got $CACHE_AGE_HOURS)" >&2
  exit 1
fi
if (( WARN_PCT >= CRIT_PCT || CRIT_PCT >= EMERG_PCT || EMERG_PCT > 100 )); then
  echo "Invalid thresholds: require warn < crit < emerg <= 100" >&2
  exit 1
fi

if [[ "$MODE" == "apply" && "$OUTPUT_FORMAT" == "dashboard-json" ]]; then
  echo "--dashboard-json is read-only and cannot be combined with --apply" >&2
  exit 1
fi

if [[ "$MODE" == "apply" && "$USE_LOCK" == "1" ]]; then
  if [[ -z "$LOCK_FILE" ]]; then
    if [[ -d /run && -w /run ]]; then
      LOCK_FILE="/run/care-ops.lock"
    else
      LOCK_FILE="${HOME:-/tmp}/.care-ops.lock"
    fi
  fi
  mkdir -p "$(dirname "$LOCK_FILE")"
  exec 9>"$LOCK_FILE"
  if ! flock -n 9; then
    echo "Another Care deployment or storage maintenance operation holds $LOCK_FILE" >&2
    exit 3
  fi
fi

export CARE_MAINT_MODE="$MODE"
export CARE_MAINT_APP_DIR="$APP_DIR"
export CARE_MAINT_BACKUP_DIR="$BACKUP_DIR"
export CARE_MAINT_CONTAINER="$CONTAINER_NAME"
export CARE_MAINT_KEEP_RELEASES="$KEEP_RELEASES"
export CARE_MAINT_MIN_AGE_HOURS="$MIN_AGE_HOURS"
export CARE_MAINT_MIN_FREE_KB="$MIN_FREE_KB"
export CARE_MAINT_WARN_PCT="$WARN_PCT"
export CARE_MAINT_CRIT_PCT="$CRIT_PCT"
export CARE_MAINT_EMERG_PCT="$EMERG_PCT"
export CARE_MAINT_KEEP_DEPS="$KEEP_LATEST_DEPS_CACHE"
export CARE_MAINT_PRUNE_CACHE="$PRUNE_BUILD_CACHE"
export CARE_MAINT_CACHE_AGE_HOURS="$CACHE_AGE_HOURS"
export CARE_MAINT_CACHE_KEEP_STORAGE="$CACHE_KEEP_STORAGE"
export CARE_MAINT_EXTRA_PROTECT_REFS="$(printf '%s\n' "${EXTRA_PROTECT_REFS[@]:-}")"
export CARE_MAINT_OUTPUT_FORMAT="$OUTPUT_FORMAT"
export CARE_MAINT_DOCKER_BIN="$DOCKER_BIN"
export CARE_MAINT_DF_PATH="$DF_PATH"
export CARE_MAINT_JOURNAL_DIR="$JOURNAL_DIR"

python3 - <<'PY'
import datetime
import json
import os
import re
import subprocess
import sys
from pathlib import Path

MODE = os.environ["CARE_MAINT_MODE"]
APP_DIR = Path(os.environ["CARE_MAINT_APP_DIR"])
BACKUP_DIR = Path(os.environ["CARE_MAINT_BACKUP_DIR"])
CONTAINER = os.environ["CARE_MAINT_CONTAINER"]
KEEP_RELEASES = int(os.environ["CARE_MAINT_KEEP_RELEASES"])
MIN_AGE_HOURS = int(os.environ["CARE_MAINT_MIN_AGE_HOURS"])
MIN_FREE_KB = int(os.environ["CARE_MAINT_MIN_FREE_KB"])
WARN_PCT = int(os.environ["CARE_MAINT_WARN_PCT"])
CRIT_PCT = int(os.environ["CARE_MAINT_CRIT_PCT"])
EMERG_PCT = int(os.environ["CARE_MAINT_EMERG_PCT"])
KEEP_DEPS = os.environ["CARE_MAINT_KEEP_DEPS"] == "1"
PRUNE_CACHE = os.environ["CARE_MAINT_PRUNE_CACHE"] == "1"
CACHE_AGE_HOURS = int(os.environ["CARE_MAINT_CACHE_AGE_HOURS"])
CACHE_KEEP_STORAGE = os.environ.get("CARE_MAINT_CACHE_KEEP_STORAGE", "2GB")
EXTRA_PROTECT_REFS = [r.strip() for r in os.environ.get("CARE_MAINT_EXTRA_PROTECT_REFS", "").splitlines() if r.strip()]
OUTPUT_FORMAT = os.environ["CARE_MAINT_OUTPUT_FORMAT"]
DOCKER = os.environ["CARE_MAINT_DOCKER_BIN"]
DF_PATH = os.environ["CARE_MAINT_DF_PATH"]
JOURNAL_DIR = Path(os.environ["CARE_MAINT_JOURNAL_DIR"])

SHA_RE = re.compile(r"^[0-9a-fA-F]{40}$")
CARE_RELEASE_REPOS = {"care-web", "care-rollback"}
CARE_LEGACY_TAG_REPOS = {"care-app-deploy-20261215_v2"}
PROTECTED_BASE_REFS = (
    "care-app-care-app:latest",
    "care-base:node22",
    "node:22-alpine",
)


def run_cmd(args, check=True):
    return subprocess.run(args, text=True, capture_output=True, check=check)


def docker(args, check=True):
    return run_cmd([DOCKER, *args], check=check)


def parse_iso_utc(raw):
    if not raw or not isinstance(raw, str):
        return None
    val = raw.strip()
    if val.endswith("Z"):
        val = val[:-1] + "+00:00"
    m = re.match(r"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(.*)$", val)
    if m:
        frac = (m.group(2) or "")[:6].ljust(6, "0")
        tz = m.group(3) or "+00:00"
        val = f"{m.group(1)}.{frac}{tz}"
    try:
        dt = datetime.datetime.fromisoformat(val)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=datetime.timezone.utc)
        return dt.astimezone(datetime.timezone.utc)
    except ValueError:
        return None


def get_disk_metrics():
    p = run_cmd(["df", "-Pk", DF_PATH], check=True)
    lines = [l for l in p.stdout.splitlines() if l.strip()]
    if len(lines) < 2:
        raise RuntimeError("Unable to parse df output")
    parts = lines[1].split()
    total_kb = int(parts[1])
    used_kb = int(parts[2])
    avail_kb = int(parts[3])
    pct = int(parts[4].rstrip("%"))
    if pct >= EMERG_PCT:
        severity = "emergency"
    elif pct >= CRIT_PCT:
        severity = "critical"
    elif pct >= WARN_PCT:
        severity = "warning"
    else:
        severity = "ok"
    return {
        "totalKb": total_kb,
        "usedKb": used_kb,
        "availableKb": avail_kb,
        "usedPercent": pct,
        "severity": severity,
        "thresholds": {
            "warningPercent": WARN_PCT,
            "criticalPercent": CRIT_PCT,
            "emergencyPercent": EMERG_PCT,
        },
    }


def get_journal_bytes():
    if not JOURNAL_DIR.exists():
        return None
    p = run_cmd(["du", "-sb", str(JOURNAL_DIR)], check=False)
    if p.returncode != 0:
        return None
    try:
        return int(p.stdout.split()[0])
    except (IndexError, ValueError):
        return None


def read_release_sha():
    rel_file = APP_DIR / ".care-release"
    if not rel_file.is_file():
        return None, "missing_release_file"
    raw = rel_file.read_text(encoding="utf-8", errors="replace").strip()
    if not raw:
        return None, "empty_release_file"
    if not SHA_RE.match(raw):
        return None, "invalid_release_sha"
    return raw.lower(), None


def inspect_containers():
    p = docker(["ps", "-a", "-q", "--no-trunc"], check=True)
    cids = [l.strip() for l in p.stdout.splitlines() if l.strip()]
    if not cids:
        return []
    insp = docker(["inspect", *cids], check=True)
    return json.loads(insp.stdout)


def inspect_all_images():
    # Gather both tagged and dangling top-level images without mutating state.
    tagged_p = docker(["image", "ls", "--no-trunc", "-q"], check=True)
    dangling_p = docker(["image", "ls", "--filter", "dangling=true", "--no-trunc", "-q"], check=True)
    ids = []
    seen = set()
    for line in tagged_p.stdout.splitlines() + dangling_p.stdout.splitlines():
        iid = line.strip()
        if iid and iid not in seen:
            seen.add(iid)
            ids.append(iid)
    if not ids:
        return {}
    insp = docker(["image", "inspect", *ids], check=True)
    objs = json.loads(insp.stdout)
    return {o["Id"]: o for o in objs}


def is_care_repo(repo):
    return repo in CARE_RELEASE_REPOS or repo in CARE_LEGACY_TAG_REPOS or repo.startswith("care-app-")


def is_care_dangling(img_obj):
    tags = [t for t in (img_obj.get("RepoTags") or []) if t and t != "<none>:<none>"]
    if tags:
        return False
    labels = (img_obj.get("Config") or {}).get("Labels") or {}
    if labels.get("org.care.owned") == "true":
        return True
    if labels.get("com.docker.compose.project") == "care-app":
        return True
    return False


def is_care_deps_stage(img_obj):
    if not is_care_dangling(img_obj):
        return False
    cfg = img_obj.get("Config") or {}
    labels = cfg.get("Labels") or {}
    if labels.get("org.care.stage") == "deps":
        return True
    wd = cfg.get("WorkingDir") or ""
    env = cfg.get("Env") or []
    return wd == "/build" and not any(e.startswith("NODE_OPTIONS=") for e in env)


def image_timestamp(img_obj):
    labels = (img_obj.get("Config") or {}).get("Labels") or {}
    ts = parse_iso_utc(labels.get("org.care.build.timestamp"))
    if ts is not None:
        return ts
    ts = parse_iso_utc(img_obj.get("Created"))
    return ts or datetime.datetime(1970, 1, 1, tzinfo=datetime.timezone.utc)


def get_active_state(containers):
    for c in containers:
        name = (c.get("Name") or "").lstrip("/")
        if name == CONTAINER:
            return {
                "containerId": c.get("Id"),
                "imageId": c.get("Image"),
                "configImage": (c.get("Config") or {}).get("Image"),
                "running": bool((c.get("State") or {}).get("Running")),
                "status": (c.get("State") or {}).get("Status"),
            }
    return None


def verify_live_state_unchanged(expected_sha, expected_cid, expected_img_id):
    cur_sha, err = read_release_sha()
    if err or cur_sha != expected_sha:
        return False, f".care-release changed or invalid (expected {expected_sha}, got {cur_sha}/{err})"
    p = docker(["inspect", "-f", "{{.Id}}|{{.Image}}|{{.State.Running}}", CONTAINER], check=False)
    if p.returncode != 0:
        return False, f"Active container {CONTAINER} no longer inspectable"
    parts = p.stdout.strip().split("|")
    if len(parts) != 3:
        return False, "Unexpected container inspect format"
    cur_cid, cur_img, cur_running = parts
    if cur_cid != expected_cid or cur_img != expected_img_id or cur_running != "true":
        return False, (
            f"Production container state changed during maintenance "
            f"(cid={cur_cid}, img={cur_img}, running={cur_running})"
        )
    return True, None


def build_plan():
    now_utc = datetime.datetime.now(datetime.timezone.utc)
    errors = []
    warnings = []

    release_sha, sha_err = read_release_sha()
    if sha_err:
        errors.append(f"Production metadata error: {sha_err}")

    containers = inspect_containers()
    images_by_id = inspect_all_images()
    active = get_active_state(containers)
    if not active:
        errors.append(f"Active container '{CONTAINER}' not found")
    elif not active["running"]:
        errors.append(f"Active container '{CONTAINER}' is not running (status={active['status']})")
    elif active["imageId"] not in images_by_id:
        errors.append(f"Active container image ID '{active['imageId']}' missing from image store")

    # Map tag -> image_id and image_id -> tags
    tag_to_id = {}
    id_to_tags = {}
    for iid, obj in images_by_id.items():
        tags = [t for t in (obj.get("RepoTags") or []) if t and t != "<none>:<none>"]
        id_to_tags[iid] = tags
        for t in tags:
            tag_to_id[t] = iid

    if release_sha and active:
        expected_tag = f"care-web:{release_sha}"
        if expected_tag in tag_to_id and tag_to_id[expected_tag] != active["imageId"]:
            errors.append(
                f"Metadata mismatch: {expected_tag} ({tag_to_id[expected_tag]}) "
                f"does not match running container image ({active['imageId']})"
            )
        elif expected_tag not in tag_to_id:
            warnings.append(f"Expected active tag {expected_tag} not found; protecting running image ID directly")

    # Identify all container dependencies (running AND stopped, Care AND unrelated)
    container_image_ids = set()
    unrelated_container_image_ids = set()
    unrelated_containers = []
    for c in containers:
        cname = (c.get("Name") or "").lstrip("/")
        cimg = c.get("Image")
        if cimg:
            container_image_ids.add(cimg)
            if cname != CONTAINER:
                unrelated_container_image_ids.add(cimg)
                unrelated_containers.append(cname)

    # Identify base images
    protected_base_ids = set()
    protected_base_tags = set()
    for bref in PROTECTED_BASE_REFS:
        if bref in tag_to_id:
            protected_base_ids.add(tag_to_id[bref])
            protected_base_tags.add(bref)

    # Identify unrelated images (any tag whose repo is NOT Care-owned and NOT an official Care build base)
    unrelated_image_ids = set()
    for iid, tags in id_to_tags.items():
        for t in tags:
            if t in PROTECTED_BASE_REFS:
                continue
            repo = t.rsplit(":", 1)[0]
            if not is_care_repo(repo):
                unrelated_image_ids.add(iid)
                break

    # Determine actual release order (never lexicographic SHA sorting!)
    ordered_prev_ids = []
    active_img_id = active["imageId"] if active else None

    def add_prev_candidate(iid):
        if not iid or iid not in images_by_id:
            return
        if (
            iid == active_img_id
            or iid in protected_base_ids
            or iid in unrelated_container_image_ids
            or iid in unrelated_image_ids
            or iid in ordered_prev_ids
        ):
            return
        # Ensure it's a Care release image (not a dangling builder stage or unrelated image)
        tags = id_to_tags.get(iid, [])
        if any(t.rsplit(":", 1)[0] in CARE_RELEASE_REPOS for t in tags):
            ordered_prev_ids.append(iid)

    # 1) Walk explicit rollback chain starting from active release SHA
    chain_sha = release_sha
    visited_shas = set()
    while chain_sha and chain_sha not in visited_shas:
        visited_shas.add(chain_sha)
        rb_tag = f"care-rollback:{chain_sha}"
        rb_id = tag_to_id.get(rb_tag)
        if not rb_id:
            break
        add_prev_candidate(rb_id)
        # Find the care-web:<sha> tag on rb_id to continue walking backwards
        next_sha = None
        for t in id_to_tags.get(rb_id, []):
            if t.startswith("care-web:"):
                cand_sha = t.split(":", 1)[1]
                if SHA_RE.match(cand_sha):
                    next_sha = cand_sha.lower()
                    break
        chain_sha = next_sha

    # 2) Deployment backup metadata ($BACKUP_DIR/pre-release-*/image) sorted by mtime desc
    if BACKUP_DIR.is_dir():
        pre_dirs = []
        for entry in BACKUP_DIR.iterdir():
            if entry.is_dir() and entry.name.startswith("pre-release-"):
                img_file = entry / "image"
                if img_file.is_file():
                    try:
                        pre_dirs.append((entry.stat().st_mtime, img_file))
                    except OSError:
                        pass
        for _, img_file in sorted(pre_dirs, key=lambda x: x[0], reverse=True):
            try:
                iid = img_file.read_text(encoding="utf-8", errors="replace").strip()
                add_prev_candidate(iid)
            except OSError:
                pass

    # 3) .care-releases/<sha> directories sorted by mtime desc
    rel_dir = APP_DIR / ".care-releases"
    if rel_dir.is_dir():
        rel_entries = []
        for entry in rel_dir.iterdir():
            if entry.is_dir() and SHA_RE.match(entry.name):
                try:
                    rel_entries.append((entry.stat().st_mtime, entry.name.lower()))
                except OSError:
                    pass
        for _, rsha in sorted(rel_entries, key=lambda x: x[0], reverse=True):
            add_prev_candidate(tag_to_id.get(f"care-web:{rsha}"))

    # 4) Remaining Care release images sorted by build timestamp / Created desc
    care_release_objs = []
    for iid, tags in id_to_tags.items():
        if any(t.rsplit(":", 1)[0] in CARE_RELEASE_REPOS for t in tags):
            care_release_objs.append((image_timestamp(images_by_id[iid]), iid))
    for _, iid in sorted(care_release_objs, key=lambda x: x[0], reverse=True):
        add_prev_candidate(iid)

    kept_rollback_ids = ordered_prev_ids[:KEEP_RELEASES]
    rollback_incomplete = len(kept_rollback_ids) < KEEP_RELEASES
    if rollback_incomplete:
        warnings.append(
            f"Only {len(kept_rollback_ids)} previous usable rollback image(s) available "
            f"(required {KEEP_RELEASES}); refusing to delete any Care release images."
        )

    # Extra explicitly protected refs/IDs (e.g. candidate being built/deployed)
    extra_protected_ids = set()
    extra_protected_tags = set()
    for eref in EXTRA_PROTECT_REFS:
        if eref in images_by_id:
            extra_protected_ids.add(eref)
        elif eref in tag_to_id:
            extra_protected_ids.add(tag_to_id[eref])
            extra_protected_tags.add(eref)

    # Build full protected image ID set and protected tags set
    protected_ids = set(container_image_ids) | set(protected_base_ids) | set(unrelated_image_ids) | set(kept_rollback_ids) | extra_protected_ids
    if active_img_id:
        protected_ids.add(active_img_id)

    # Protect unknown dangling images (anything not proven Care-owned)
    for iid, obj in images_by_id.items():
        if not id_to_tags.get(iid) and not is_care_dangling(obj):
            protected_ids.add(iid)

    # Optionally retain newest Care deps stage image for fast legacy rebuilds
    kept_deps_ids = set()
    if KEEP_DEPS:
        deps_candidates = [
            (image_timestamp(obj), iid)
            for iid, obj in images_by_id.items()
            if iid not in protected_ids and is_care_deps_stage(obj)
        ]
        if deps_candidates:
            deps_candidates.sort(key=lambda x: x[0], reverse=True)
            kept_deps_ids.add(deps_candidates[0][1])
            protected_ids.add(deps_candidates[0][1])

    # Determine protected tags on protected release/base images
    protected_tags = set(protected_base_tags) | extra_protected_tags
    for eid in extra_protected_ids:
        for t in id_to_tags.get(eid, []):
            protected_tags.add(t)
    if active_img_id:
        for t in id_to_tags.get(active_img_id, []):
            protected_tags.add(t)
    for rb_id in kept_rollback_ids:
        for t in id_to_tags.get(rb_id, []):
            protected_tags.add(t)

    # Age cutoff
    age_cutoff = now_utc - datetime.timedelta(hours=MIN_AGE_HOURS)

    # Select deletion candidates
    tagged_candidates = []
    dangling_candidates = []

    for iid, obj in images_by_id.items():
        tags = id_to_tags.get(iid, [])
        created_dt = image_timestamp(obj)
        too_new = MIN_AGE_HOURS > 0 and created_dt > age_cutoff

        if tags:
            # Skip images with any non-Care tag or shared with unrelated containers
            if iid in unrelated_image_ids or iid in unrelated_container_image_ids:
                continue
            if iid in protected_ids:
                # Only consider strictly obsolete Care alias tags on protected base image
                # (never on active/rollback release images, and only if >=1 protected tag remains)
                if iid in protected_base_ids and iid != active_img_id and iid not in kept_rollback_ids and not rollback_incomplete and not too_new:
                    rem_protected = [t for t in tags if t in protected_tags]
                    if rem_protected:
                        for t in tags:
                            repo = t.rsplit(":", 1)[0]
                            if t not in protected_tags and (repo == "care-rollback" or repo in CARE_LEGACY_TAG_REPOS):
                                tagged_candidates.append({
                                    "ref": t,
                                    "imageId": iid,
                                    "created": obj.get("Created"),
                                    "sizeBytes": obj.get("Size", 0),
                                    "action": "untag_obsolete_alias",
                                })
                continue

            # Unprotected Care-owned tagged image
            if rollback_incomplete:
                continue
            if too_new:
                continue
            if all(is_care_repo(t.rsplit(":", 1)[0]) for t in tags):
                for t in tags:
                    tagged_candidates.append({
                        "ref": t,
                        "imageId": iid,
                        "created": obj.get("Created"),
                        "sizeBytes": obj.get("Size", 0),
                        "action": "remove_obsolete_release_tag",
                    })
        else:
            # Dangling image
            if iid in protected_ids:
                continue
            if not is_care_dangling(obj):
                continue
            if too_new:
                continue
            dangling_candidates.append({
                "ref": iid,
                "imageId": iid,
                "created": obj.get("Created"),
                "sizeBytes": obj.get("Size", 0),
                "action": "remove_obsolete_dangling_care_image",
            })

    host_isolated_for_cache = (
        len(unrelated_containers) == 0
        and len(unrelated_image_ids) == 0
    )

    return {
        "timestamp": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "mode": MODE,
        "releaseSha": release_sha,
        "active": active,
        "errors": errors,
        "warnings": warnings,
        "rollbackIncomplete": rollback_incomplete,
        "protected": {
            "activeImageId": active_img_id,
            "rollbackImageIds": kept_rollback_ids,
            "baseImageIds": sorted(protected_base_ids),
            "baseTags": sorted(protected_base_tags),
            "containerImageIds": sorted(container_image_ids),
            "keptDepsCacheIds": sorted(kept_deps_ids),
            "allProtectedImageIds": sorted(protected_ids),
            "protectedTags": sorted(protected_tags),
        },
        "candidates": {
            "tagged": tagged_candidates,
            "dangling": dangling_candidates,
        },
        "hostIsolatedForBuildCache": host_isolated_for_cache,
        "imagesCount": len(images_by_id),
        "containersCount": len(containers),
    }


def main():
    disk_before = get_disk_metrics()
    journal_before = get_journal_bytes()
    plan = build_plan()

    report = {
        "timestamp": plan["timestamp"],
        "mode": MODE,
        "diskBefore": disk_before,
        "diskAfter": disk_before,
        "journalBytes": journal_before,
        "releaseSha": plan["releaseSha"],
        "active": plan["active"],
        "protected": plan["protected"],
        "candidates": plan["candidates"],
        "errors": list(plan["errors"]),
        "warnings": list(plan["warnings"]),
        "applied": {
            "deletedRefs": [],
            "deletedIntermediateIds": [],
            "failedRefs": [],
            "buildCachePruned": False,
            "buildCacheOutput": None,
        },
        "exitCode": 0,
    }

    if MODE == "apply":
        if plan["errors"]:
            report["exitCode"] = 2
        else:
            exp_sha = plan["releaseSha"]
            exp_cid = plan["active"]["containerId"]
            exp_img = plan["active"]["imageId"]
            protected_ids = set(plan["protected"]["allProtectedImageIds"])
            protected_tags = set(plan["protected"]["protectedTags"])

            aborted = False
            removal_failed = False

            # Helper to execute single targeted docker image rm WITHOUT --force
            def safe_remove(ref, expected_iid, is_alias_untag=False):
                nonlocal aborted, removal_failed
                ok, reason = verify_live_state_unchanged(exp_sha, exp_cid, exp_img)
                if not ok:
                    report["errors"].append(reason)
                    aborted = True
                    return False

                # Re-resolve live image ID and container references immediately before removal
                live_containers = inspect_containers()
                live_c_imgs = {c.get("Image") for c in live_containers if c.get("Image")}
                insp = docker(["image", "inspect", ref], check=False)
                if insp.returncode != 0:
                    return True  # already gone (idempotent)
                live_obj = json.loads(insp.stdout)[0]
                live_iid = live_obj["Id"]
                live_tags = [t for t in (live_obj.get("RepoTags") or []) if t and t != "<none>:<none>"]
                if expected_iid and live_iid != expected_iid:
                    report["errors"].append(
                        f"Refused to remove {ref}: image ID changed concurrently ({expected_iid} -> {live_iid})"
                    )
                    aborted = True
                    return False

                if is_alias_untag:
                    # Must remain protected by at least one other protected tag
                    if ref in protected_tags:
                        report["errors"].append(f"Refused to remove protected tag {ref}")
                        aborted = True
                        return False
                    other_prot = [t for t in live_tags if t != ref and t in protected_tags]
                    if not other_prot:
                        report["errors"].append(f"Refused to untag {ref}: no remaining protected alias on {live_iid}")
                        aborted = True
                        return False
                else:
                    if live_iid in protected_ids or live_iid in live_c_imgs:
                        report["errors"].append(f"Refused to remove protected/in-use image {ref} ({live_iid})")
                        aborted = True
                        return False

                rm = docker(["image", "rm", ref], check=False)
                if rm.returncode != 0:
                    removal_failed = True
                    report["applied"]["failedRefs"].append({
                        "ref": ref,
                        "imageId": live_iid,
                        "stderr": (rm.stderr or "").strip(),
                    })
                    return False
                return True

            # 1) Remove obsolete tagged Care refs
            for item in plan["candidates"]["tagged"]:
                if aborted:
                    break
                is_alias = item["action"] == "untag_obsolete_alias"
                if safe_remove(item["ref"], item["imageId"], is_alias_untag=is_alias):
                    report["applied"]["deletedRefs"].append(item["ref"])

            # 2) Remove initial dangling Care build-stage images
            for item in plan["candidates"]["dangling"]:
                if aborted:
                    break
                if safe_remove(item["ref"], item["imageId"], is_alias_untag=False):
                    report["applied"]["deletedRefs"].append(item["ref"])

            # 3) Iteratively peel newly exposed Care-owned dangling intermediate images
            now_utc = datetime.datetime.now(datetime.timezone.utc)
            age_cutoff = now_utc - datetime.timedelta(hours=MIN_AGE_HOURS)
            for _ in range(20):
                if aborted:
                    break
                dangling_p = docker(["image", "ls", "--filter", "dangling=true", "--no-trunc", "-q"], check=False)
                if dangling_p.returncode != 0:
                    break
                cand_ids = [
                    i.strip() for i in dangling_p.stdout.splitlines()
                    if i.strip() and i.strip() not in protected_ids
                ]
                if not cand_ids:
                    break
                insp_p = docker(["image", "inspect", *cand_ids], check=False)
                if insp_p.returncode != 0:
                    break
                objs = json.loads(insp_p.stdout)
                round_targets = []
                for o in objs:
                    if not is_care_dangling(o):
                        continue
                    if MIN_AGE_HOURS > 0 and image_timestamp(o) > age_cutoff:
                        continue
                    round_targets.append(o["Id"])
                if not round_targets:
                    break
                round_deleted = 0
                for iid in round_targets:
                    if aborted:
                        break
                    if safe_remove(iid, iid, is_alias_untag=False):
                        report["applied"]["deletedIntermediateIds"].append(iid)
                        round_deleted += 1
                if round_deleted == 0:
                    break

            # 4) Optional conservative build cache prune (ONLY when isolated, NEVER -a)
            if not aborted and PRUNE_CACHE:
                if plan["hostIsolatedForBuildCache"]:
                    ok, reason = verify_live_state_unchanged(exp_sha, exp_cid, exp_img)
                    if not ok:
                        report["errors"].append(reason)
                        aborted = True
                    else:
                        prune_args = ["builder", "prune", "--filter", f"until={CACHE_AGE_HOURS}h", "--force"]
                        if CACHE_KEEP_STORAGE and CACHE_KEEP_STORAGE != "0":
                            prune_args = ["builder", "prune", "--filter", f"until={CACHE_AGE_HOURS}h", "--keep-storage", CACHE_KEEP_STORAGE, "--force"]
                        bp = docker(prune_args, check=False)
                        if bp.returncode == 0:
                            report["applied"]["buildCachePruned"] = True
                            report["applied"]["buildCacheOutput"] = (bp.stdout or "").strip()
                        else:
                            report["warnings"].append(
                                f"Conservative build cache prune skipped/failed: {(bp.stderr or '').strip()}"
                            )
                else:
                    report["warnings"].append(
                        "Skipped build cache prune because host contains unrelated containers or images."
                    )

            if aborted:
                report["exitCode"] = 4
            elif removal_failed:
                report["exitCode"] = 5

            report["diskAfter"] = get_disk_metrics()

    if report["exitCode"] == 0 and MIN_FREE_KB > 0:
        if report["diskAfter"]["availableKb"] < MIN_FREE_KB:
            report["errors"].append(
                f"Available disk space ({report['diskAfter']['availableKb']}KB) "
                f"is below required minimum ({MIN_FREE_KB}KB)"
            )
            report["exitCode"] = 6

    if OUTPUT_FORMAT == "dashboard-json":
        # Redacted read-only summary safe for a future authenticated admin health panel
        d = report["diskAfter"]
        dash = {
            "timestamp": report["timestamp"],
            "status": d["severity"],
            "disk": {
                "totalBytes": d["totalKb"] * 1024,
                "usedBytes": d["usedKb"] * 1024,
                "availableBytes": d["availableKb"] * 1024,
                "usedPercent": d["usedPercent"],
                "thresholds": d["thresholds"],
            },
            "journalBytes": report["journalBytes"],
            "releases": {
                "activeHealthy": bool(plan["active"] and plan["active"]["running"]),
                "rollbackAvailableCount": len(plan["protected"]["rollbackImageIds"]),
                "rollbackRequiredCount": KEEP_RELEASES,
                "obsoleteImageCandidates": (
                    len(plan["candidates"]["tagged"]) + len(plan["candidates"]["dangling"])
                ),
            },
            "warningsCount": len(report["warnings"]),
            "errorsCount": len(report["errors"]),
        }
        print(json.dumps(dash, indent=2))
    elif OUTPUT_FORMAT == "json":
        print(json.dumps(report, indent=2))
    else:
        d0 = report["diskBefore"]
        d1 = report["diskAfter"]
        print(f"=== Care Storage Maintenance ({MODE}) @ {report['timestamp']} ===")
        print(
            f"Disk before: {d0['usedPercent']}% used "
            f"({d0['usedKb']}KB used, {d0['availableKb']}KB free, status={d0['severity']})"
        )
        if MODE == "apply":
            print(
                f"Disk after:  {d1['usedPercent']}% used "
                f"({d1['usedKb']}KB used, {d1['availableKb']}KB free, status={d1['severity']})"
            )
        print(f"Active release SHA: {report['releaseSha'] or '<MISSING/INVALID>'}")
        print(f"Protected active image:   {report['protected']['activeImageId'] or '<NONE>'}")
        print(f"Protected rollbacks ({len(report['protected']['rollbackImageIds'])}/{KEEP_RELEASES}): "
              f"{', '.join(report['protected']['rollbackImageIds']) or '<NONE>'}")
        print(f"Protected base images:    {', '.join(report['protected']['baseTags']) or '<NONE>'}")
        print(f"Candidate tagged refs:    {len(report['candidates']['tagged'])}")
        for item in report["candidates"]["tagged"]:
            print(f"  - [{item['action']}] {item['ref']} ({item['imageId']})")
        print(f"Candidate dangling imgs:  {len(report['candidates']['dangling'])}")
        for item in report["candidates"]["dangling"]:
            print(f"  - [{item['action']}] {item['ref']}")
        if MODE == "apply":
            print(f"Deleted refs:             {len(report['applied']['deletedRefs'])}")
            print(f"Deleted intermediates:    {len(report['applied']['deletedIntermediateIds'])}")
            print(f"Failed removals:          {len(report['applied']['failedRefs'])}")
        for w in report["warnings"]:
            print(f"WARNING: {w}", file=sys.stderr)
        for e in report["errors"]:
            print(f"ERROR: {e}", file=sys.stderr)

    sys.exit(report["exitCode"])


if __name__ == "__main__":
    main()
PY
