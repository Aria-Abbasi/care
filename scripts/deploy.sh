#!/usr/bin/env bash
# Existing single-host Compose installation. Never sync working files or patient data.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
server=care
sha=$(git rev-parse HEAD)
[[ "$(git ls-remote origin refs/heads/main | cut -f1)" == "$sha" ]] || { echo "Push main before release"; exit 1; }
if git ls-tree -r --name-only HEAD | grep -E '(^data/|^uploads/|^public/uploads/[^.]|^\.env$|\.db($|-))'; then
  echo "Remove private files from the Git index before deployment"; exit 1
fi
stage=$(ssh "$server" 'umask 077; mktemp -d /tmp/care-release.XXXXXXXX')
[[ "$stage" =~ ^/tmp/care-release\.[[:alnum:]]+$ ]]
git archive "$sha" | ssh "$server" "tar xf - -C '$stage'"
ssh "$server" bash -s -- "$stage" "$sha" <<'REMOTE'
set -euo pipefail
umask 077
stage=$1
sha=$2
cleanup_stage() { rm -rf "$stage"; }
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
app=$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' care-web-app)
[[ -n "$app" && "$app" != / ]]
cd "$app"
[[ -s data/care.db && -d uploads && -f docker-compose.yml ]]
[[ "$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Source}}{{end}}{{end}}' care-web-app)" == "$app/data" ]]
[[ "$(docker inspect -f '{{range .Mounts}}{{if or (eq .Destination "/app/uploads") (eq .Destination "/app/public/uploads")}}{{.Source}}{{end}}{{end}}' care-web-app)" == "$app/uploads" ]]
backup=$(mktemp -d "$HOME/care-pre-v2.XXXXXXXX")
echo "Backup: $backup"
cp -a docker-compose.yml "$backup/"
if [[ -f .env ]]; then cp -a .env "$backup/"; fi
previous=$(docker inspect -f '{{.Image}}' care-web-app)
docker tag "$previous" "care-rollback:$sha"
printf '%s\n' "$previous" > "$backup/image"
if docker image inspect node:22-alpine >/dev/null 2>&1; then
  docker build -t "care-web:$sha" "$stage"
elif docker image inspect care-app-care-app:latest >/dev/null 2>&1; then
  docker build --build-arg BASE_IMAGE="care-app-care-app:latest" -t "care-web:$sha" "$stage"
else
  docker build --build-arg BASE_IMAGE="care-rollback:$sha" -t "care-web:$sha" "$stage"
fi
python3 -B "$stage/scripts/verify_migration.py" data/care.db
# Check noninteractive privileges before touching the running service.
priv true
docker compose stop care-app
rollback() {
  trap - ERR
  cp "$backup/docker-compose.yml" docker-compose.yml
  if [[ -f "$backup/.env" ]]; then cp "$backup/.env" .env; else rm -f .env; fi
  printf 'services:\n  care-app:\n    image: care-rollback:%s\n    user: "%s:%s"\n' "$sha" "$run_uid" "$run_gid" > "$backup/rollback.yml"
  docker compose -f docker-compose.yml -f "$backup/rollback.yml" up -d --no-build care-app
  echo "Restored previous image with additive schema. Review $backup before further changes."
  exit 1
}
trap rollback ERR
priv cp -a data uploads "$backup/"
priv chown -R "$(id -u):$(id -g)" "$backup/data" "$backup/uploads"
cmp "$backup/data/care.db" data/care.db
diff -qr "$backup/uploads" uploads
python3 -c 'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); assert c.execute("PRAGMA integrity_check").fetchall()==[("ok",)]; c.close()' "$backup/data/care.db"

python3 -B "$stage/scripts/migrate_v2.py" data/care.db
# Limit private files to the container user. Do not follow links.
priv chown -R "$run_uid:$run_gid" data uploads
priv chmod -R u+rwX,go-rwx data uploads
touch .env
chmod 600 .env
existing_jwt=$(grep '^JWT_SECRET=' .env | tail -n1 | cut -d= -f2- | tr -d '\r\n' || true)
if [[ ${#existing_jwt} -lt 32 ]] || [[ "$existing_jwt" =~ super-secret-care-key|change-in-production ]]; then
  sed -i '/^JWT_SECRET=/d' .env
  printf '\nJWT_SECRET=%s\n' "$(openssl rand -hex 32)" >> .env
fi
sed -e "s|context: \.$|context: .care-releases/$sha|" -e "/^  care-app:$/a\\    image: care-web:$sha\\n    user: \"$run_uid:$run_gid\"" "$stage/docker-compose.yml" > docker-compose.yml
# Retain the exact source alongside its image for reproducible rebuilds.
mkdir -p ".care-releases/$sha"
cp -a "$stage/." ".care-releases/$sha/"
docker compose up -d --no-build --wait --wait-timeout 90 care-app
curl -fsS http://127.0.0.1:8080/api/health | python3 -c 'import json,sys; r=json.load(sys.stdin); assert r["version"]=="2.0.0" and r["status"]=="ok"'
printf '%s\n' "$sha" > .care-release
trap - ERR
echo "Healthy release $sha"
REMOTE
