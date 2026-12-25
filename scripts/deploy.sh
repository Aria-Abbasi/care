#!/usr/bin/env bash
# Existing single-host Compose installation. Never sync working files or patient data.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
server=care
sha=$(git rev-parse HEAD)
expected_version=$(node -p "require('./package.json').version")
[[ "$(git ls-remote origin refs/heads/main | cut -f1)" == "$sha" ]] || { echo "Push main before release"; exit 1; }
if git ls-tree -r --name-only HEAD | grep -E '(^data/|^uploads/|^public/uploads/[^.]|^\.env$|\.db($|-))'; then
  echo "Remove private files from the Git index before deployment"; exit 1
fi
stage=$(ssh "$server" 'umask 077; mktemp -d /tmp/care-release.XXXXXXXX')
[[ "$stage" =~ ^/tmp/care-release\.[[:alnum:]]+$ ]]
git archive "$sha" | ssh "$server" "tar xf - -C '$stage'"
ssh -o ServerAliveInterval=15 -o ServerAliveCountMax=3 "$server" bash -s -- "$stage" "$sha" "$expected_version" <<'REMOTE'
set -euo pipefail
umask 077
stage=$1
sha=$2
expected_version=$3

deploy_t0=$(date +%s)
stage_t0=$deploy_t0
log_stage() {
  local now
  now=$(date +%s)
  printf '[DEPLOY +%ss | step %ss] %s\n' "$((now - deploy_t0))" "$((now - stage_t0))" "$1"
  stage_t0=$now
}

cleanup_stage() { rm -rf "$stage"; if [[ -n "${env_stage:-}" ]]; then rm -f "$env_stage"; fi; }
trap cleanup_stage EXIT

priv() {
  if [[ "$(id -u)" == 0 ]]; then "$@"; else sudo -n "$@"; fi
}
if [[ "$(id -u)" == 0 ]]; then
  run_uid=1001
  run_gid=1001
else
  run_uid=$(id -u)
  run_gid=$(id -g)
fi

log_stage "Inspecting running container and disk space"
lock_file="${CARE_LOCK_FILE:-}"
if [[ -z "$lock_file" ]]; then
  if [[ -d /run && -w /run ]]; then lock_file="/run/care-ops.lock"; else lock_file="$HOME/.care-ops.lock"; fi
fi
mkdir -p "$(dirname "$lock_file")"
exec 9>"$lock_file"
if ! flock -n 9; then
  echo "Another Care deployment or storage maintenance operation holds $lock_file" >&2
  exit 1
fi

app=$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' care-web-app)
[[ -n "$app" && "$app" != / ]]
cd "$app"
[[ -s data/care.db && -d uploads && -f docker-compose.yml ]]
[[ "$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Source}}{{end}}{{end}}' care-web-app)" == "$app/data" ]]
[[ "$(docker inspect -f '{{range .Mounts}}{{if or (eq .Destination "/app/uploads") (eq .Destination "/app/public/uploads")}}{{.Source}}{{end}}{{end}}' care-web-app)" == "$app/uploads" ]]

avail_kb=$(df -Pk / | awk 'NR==2 {print $4}')
data_kb=$(du -sk data uploads 2>/dev/null | awk '{s+=$1} END {print s+0}')
backup_need_kb=$(( data_kb * 2 ))
if [[ "$backup_need_kb" -lt 524288 ]]; then backup_need_kb=524288; fi
min_free_kb="${CARE_DEPLOY_MIN_FREE_KB:-2097152}"
target_free_kb="${CARE_DEPLOY_TARGET_FREE_KB:-$(( 3670016 + backup_need_kb ))}"
if [[ "$avail_kb" -lt "$target_free_kb" && -f "$stage/scripts/maintenance-storage.sh" ]]; then
  log_stage "Free space (${avail_kb}KB) below target headroom (${target_free_kb}KB); running safe targeted cleanup"
  bash "$stage/scripts/maintenance-storage.sh" --apply --app-dir "$app" --backup-dir "$HOME/care-backups" --keep-releases 2 --protect-image "care-web:$sha" --protect-image "care-rollback:$sha" --no-lock || true
  avail_kb=$(df -Pk / | awk 'NR==2 {print $4}')
fi
if [[ "$avail_kb" -lt "$min_free_kb" ]]; then
  echo "Insufficient disk space (< ${min_free_kb}KB free on / after safe cleanup): ${avail_kb}KB" >&2
  exit 1
fi

mkdir -p "$HOME/care-backups"
chmod 700 "$HOME/care-backups"
backup=$(mktemp -d "$HOME/care-backups/pre-release-${expected_version}-XXXXXXXX")
echo "Backup: $backup"
cp -a docker-compose.yml "$backup/"
previous=$(docker inspect -f '{{.Image}}' care-web-app)
docker tag "$previous" "care-rollback:$sha"
printf '%s\n' "$previous" > "$backup/image"

log_stage "Building Docker image care-web:$sha"
build_net=()
if [[ "${CARE_DOCKER_BUILD_HOST_NET:-1}" == "1" ]]; then
  build_net=(--network=host)
fi
if [[ -n "${CARE_ALPINE_MIRROR:-nl.alpinelinux.org}" ]]; then
  # Only the temporary release copy uses the faster Alpine mirror.
  sed -i "s|^USER root$|USER root\nRUN sed -i 's/dl-cdn.alpinelinux.org/${CARE_ALPINE_MIRROR:-nl.alpinelinux.org}/g' /etc/apk/repositories|" "$stage/Dockerfile"
fi
if docker buildx version >/dev/null 2>&1; then
  export DOCKER_BUILDKIT=1
  log_stage "Buildx detected; enabling BuildKit cache mounts (npm + Next.js)"
  # Only the temporary release copy uses BuildKit cache mounts; never silently fall back on build failure.
  sed -i 's|^RUN npm ci |RUN --mount=type=cache,id=care-npm-cache,target=/root/.npm,sharing=locked npm ci |' "$stage/Dockerfile"
  sed -i "s|^RUN npm run build$|RUN --mount=type=cache,id=care-next-cache,target=/build/.next/cache,sharing=locked npm run build|" "$stage/Dockerfile"
else
  echo "WARNING: docker buildx unavailable; falling back to legacy Docker builder." >&2
fi
build_meta=(
  --build-arg "CARE_RELEASE_SHA=$sha"
  --build-arg "CARE_RELEASE_VERSION=$expected_version"
  --build-arg "CARE_BUILD_TIMESTAMP=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
)
if [[ -n "${CARE_NODE_BUILD_HEAP_MB:-}" ]]; then
  build_meta+=(--build-arg "NODE_BUILD_HEAP_MB=${CARE_NODE_BUILD_HEAP_MB}")
fi
if docker image inspect care-base:node22 >/dev/null 2>&1; then
  docker build "${build_net[@]}" "${build_meta[@]}" --build-arg BASE_IMAGE="care-base:node22" -t "care-web:$sha" "$stage"
elif docker image inspect node:22-alpine >/dev/null 2>&1; then
  # Maintain a clean reusable local base tag so future offline deploys never chain rollback images.
  docker tag node:22-alpine care-base:node22 >/dev/null 2>&1 || true
  docker build "${build_net[@]}" "${build_meta[@]}" -t "care-web:$sha" "$stage"
elif docker image inspect care-app-care-app:latest >/dev/null 2>&1; then
  docker build "${build_net[@]}" "${build_meta[@]}" --build-arg BASE_IMAGE="care-app-care-app:latest" -t "care-web:$sha" "$stage"
else
  docker build "${build_net[@]}" "${build_meta[@]}" --build-arg BASE_IMAGE="care-rollback:$sha" -t "care-web:$sha" "$stage"
fi

docker run --rm --network none --entrypoint python3 "care-web:$sha" -B scripts/portable_backup.py --help >/dev/null
log_stage "Pre-flight migration rehearsal, banking key verification and uploads snapshot"
python3 -B "$stage/scripts/verify_migration.py" data/care.db

# Validate CARE_BANK_KEY against any existing encrypted BankAccount rows BEFORE stopping the running service.
pre_jwt=$([[ -f .env ]] && grep '^JWT_SECRET=' .env | tail -n1 | cut -d= -f2- | tr -d '\r\n"'\'' ' || true)
pre_bank_key=$([[ -f .env ]] && grep '^CARE_BANK_KEY=' .env | tail -n1 | cut -d= -f2- | tr -d '\r\n"'\'' ' || true)
pre_has_bank_rows=$(python3 -c 'import sqlite3,sys; c=sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True); print(c.execute("SELECT EXISTS(SELECT 1 FROM BankAccount LIMIT 1)").fetchone()[0] if c.execute("SELECT 1 FROM sqlite_master WHERE type=\"table\" AND name=\"BankAccount\"").fetchone() else 0)' data/care.db)
if [[ "$pre_has_bank_rows" == "1" ]]; then
  if [[ ! "$pre_bank_key" =~ ^[a-fA-F0-9]{64}$ ]] || [[ -n "$pre_jwt" && "${pre_bank_key,,}" == "${pre_jwt,,}" ]]; then
    echo "Pre-flight aborted (service untouched): existing encrypted BankAccount rows require the original 64-hex CARE_BANK_KEY in .env (distinct from JWT_SECRET)." >&2
    exit 1
  fi
  if ! printf '%s\n' "$pre_bank_key" | docker run --rm -i --network none -v "$app/data:/data:ro" --entrypoint python3 "care-web:$sha" -c '
import base64, json, sqlite3, sys
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
key_hex = sys.stdin.readline().strip()
aes = AESGCM(bytes.fromhex(key_hex))
con = sqlite3.connect("file:/data/care.db?mode=ro", uri=True)
for row_id, person_id, sealed in con.execute("SELECT id, personId, sealed FROM BankAccount"):
    raw = base64.b64decode(sealed)
    assert len(raw) > 28
    iv, tag, ct = raw[:12], raw[12:28], raw[28:]
    plain = aes.decrypt(iv, ct + tag, f"{person_id}/{row_id}".encode("utf-8"))
    obj = json.loads(plain.decode("utf-8"))
    assert "iban" in obj and "card" in obj and "number" in obj
' ; then
    echo "Pre-flight aborted (service untouched): configured CARE_BANK_KEY failed to decrypt existing BankAccount records." >&2
    exit 1
  fi
fi

# Pre-copy immutable uploads and release archive BEFORE stopping container to minimize downtime.
mkdir -p "$backup/uploads"
rsync -a uploads/ "$backup/uploads/"
mkdir -p ".care-releases/$sha"
cp -a "$stage/." ".care-releases/$sha/"
priv true

log_stage "Stopping container for consistent DB backup and additive migration"
rollback() {
  trap cleanup_stage EXIT
  trap '' HUP INT TERM
  set +e
  echo "Deployment failed — initiating rollback to care-rollback:$sha" >&2
  cp "$backup/docker-compose.yml" docker-compose.yml
  # Retain the live .env, including any first-install key protecting new writes.
  printf 'services:\n  care-app:\n    image: care-rollback:%s\n    user: "%s:%s"\n' "$sha" "$run_uid" "$run_gid" > "$backup/rollback.yml"
  if docker compose -f docker-compose.yml -f "$backup/rollback.yml" up -d --no-build --wait --wait-timeout 90 care-app &&
     [[ "$(docker inspect -f '{{.Image}}' care-web-app)" == "$previous" ]] &&
     curl -fsS --max-time 10 http://127.0.0.1:8080/api/health | python3 -c 'import json,sys; sys.exit(json.load(sys.stdin).get("status")!="ok")'; then
    echo "Restored previous image with additive schema. Review $backup before further changes." >&2
  else
    echo "Rollback health or image verification failed. Manual intervention required. Backup: $backup" >&2
  fi
  exit 1
}
# Arm before stop, including partial stop failures and explicit exit paths.
trap rollback EXIT
trap 'exit 1' HUP INT TERM
docker compose stop care-app

# Sync any last-second upload delta and take clean SQLite backup OUTSIDE data/
rsync -a uploads/ "$backup/uploads/"
mkdir -p "$backup/data"
python3 - "$app/data/care.db" "$backup/data/care.db" <<'PY'
import sqlite3, sys
src = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
dst = sqlite3.connect(sys.argv[2])
src.backup(dst)
assert dst.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
assert dst.execute("PRAGMA foreign_key_check").fetchall() == []
src.close()
dst.close()
PY
diff -qr "$backup/uploads" uploads

python3 -B "$stage/scripts/migrate_v2.py" data/care.db --backup-dir "$backup/pre-migrate"
# Ensure private medical-documents directory exists inside mounted uploads volume.
mkdir -p uploads/medical-documents uploads/medical-documents/thumbs
# Limit private files to the container user. Do not follow links.
priv chown -R "$run_uid:$run_gid" data uploads
priv chmod -R u+rwX,go-rwx data uploads

env_stage=$(mktemp .env.release.XXXXXXXX)
if [[ -f .env ]]; then cat .env > "$env_stage"; fi
existing_jwt=$(grep '^JWT_SECRET=' "$env_stage" | tail -n1 | cut -d= -f2- | tr -d '\r\n"'\'' ' || true)
existing_jwt_lc=$(printf '%s' "$existing_jwt" | tr '[:upper:]' '[:lower:]')
if [[ ${#existing_jwt} -lt 32 ]] || [[ "$existing_jwt_lc" =~ super-secret-care-key|change-in-production ]]; then
  sed -i '/^JWT_SECRET=/d' "$env_stage"
  existing_jwt="$(openssl rand -hex 32)"
  printf '\nJWT_SECRET=%s\n' "$existing_jwt" >> "$env_stage"
fi
existing_bank_key=$(grep '^CARE_BANK_KEY=' "$env_stage" | tail -n1 | cut -d= -f2- | tr -d '\r\n"'\'' ' || true)
if [[ ! "$existing_bank_key" =~ ^[a-fA-F0-9]{64}$ ]] || [[ "${existing_bank_key,,}" == "${existing_jwt,,}" ]]; then
  has_bank_rows=$(python3 -c 'import sqlite3,sys; c=sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True); print(c.execute("SELECT EXISTS(SELECT 1 FROM BankAccount LIMIT 1)").fetchone()[0] if c.execute("SELECT 1 FROM sqlite_master WHERE type=\"table\" AND name=\"BankAccount\"").fetchone() else 0)' data/care.db)
  if [[ "$has_bank_rows" == "1" ]]; then
    echo "Existing encrypted BankAccount rows require the original 64-hex CARE_BANK_KEY in .env (distinct from JWT_SECRET)" >&2
    exit 1
  fi
  sed -i '/^CARE_BANK_KEY=/d' "$env_stage"
  new_bank_key="$(openssl rand -hex 32)"
  while [[ "${new_bank_key,,}" == "${existing_jwt,,}" ]]; do
    new_bank_key="$(openssl rand -hex 32)"
  done
  printf '\nCARE_BANK_KEY=%s\n' "$new_bank_key" >> "$env_stage"
  echo "Generated initial CARE_BANK_KEY in .env — escrow it securely outside backups."
fi

mv -f "$env_stage" .env

# Ensure host monitoring read-only mount directory exists without touching any existing metrics snapshot.
monitor_dir="${CARE_HOST_MONITOR_DIR:-/var/lib/care-monitor}"
priv mkdir -p "$monitor_dir"
priv chmod 755 "$monitor_dir"

sed -e "s|context: \.$|context: .care-releases/$sha|" -e "/^  care-app:$/a\\    image: care-web:$sha\\n    user: \"$run_uid:$run_gid\"" "$stage/docker-compose.yml" > docker-compose.yml

log_stage "Starting new container care-web:$sha"
docker compose up -d --no-build --wait --wait-timeout 90 care-app
curl -fsS --max-time 10 http://127.0.0.1:8080/api/health | python3 -c 'import json,sys; r=json.load(sys.stdin); exp=sys.argv[1]; assert r["version"]==exp and r["status"]=="ok" and r["hr"]["ready"] is True, f"Unexpected health: {r} vs {exp}"' "$expected_version"
printf '%s\n' "$sha" > .care-release
date -u +%Y-%m-%dT%H:%M:%SZ > .care-last-deploy
trap cleanup_stage EXIT
trap - HUP INT TERM
if [[ -f "$stage/scripts/maintenance-storage.sh" ]]; then
  log_stage "Post-release storage retention cleanup (retain active + 2 previous rollbacks)"
  if ! bash "$stage/scripts/maintenance-storage.sh" --apply --app-dir "$app" --backup-dir "$HOME/care-backups" --keep-releases 2 --protect-image "care-web:$sha" --protect-image "care-rollback:$sha" --prune-build-cache --cache-age-hours 336 --no-lock; then
    echo "WARNING: Post-release storage maintenance failed; healthy release $sha (v$expected_version) left untouched." >&2
  fi
fi
log_stage "Healthy release $sha (v$expected_version)"
REMOTE
