#!/usr/bin/env bash
# Deploys the checked-out release as the production stack. Called by
# .github/workflows/deploy-prod.yml on the box's runner, from a checkout of a
# release tag that the workflow checked is on main. Runbook:
# docs/howto/production-box.md.
#
#   ops/prod/deploy.sh <tag> <sha> [--first-deploy]
#
# Order matters (same as the demo, deployment spec §3): build while the old
# containers still serve, back up, migrate, then switch. Any failure before
# the switch leaves the previous release serving.
set -euo pipefail

tag=${1:?tag}
sha=${2:?sha}
first=${3:-}

export ROUTIQ_ENV_FILE=${ROUTIQ_ENV_FILE:-/srv/routiq/prod.env}
export ROUTIQ_VERSION=$tag
BACKUPS=/srv/routiq/backups
COMPOSE=(docker compose -p routiq-prod -f docker-compose.prod.yml)

step() { printf '\n== %s\n' "$*"; }
die() { echo "deploy: $*" >&2; exit 1; }
envval() { grep -E "^$1=" "$ROUTIQ_ENV_FILE" | tail -n 1 | cut -d= -f2- || true; }

step "Check $ROUTIQ_ENV_FILE"
[[ -r $ROUTIQ_ENV_FILE ]] || die "$ROUTIQ_ENV_FILE is missing or unreadable"
for key in PUBLIC_URL PROXY_NETWORK POSTGRES_USER POSTGRES_PASSWORD POSTGRES_DB APP_DB_PASSWORD \
  DATABASE_URL AUTH_DATABASE_URL MIGRATION_DATABASE_URL COMMAND_PAYLOAD_HMAC_KEY \
  S3_ENDPOINT S3_PUBLIC_ENDPOINT S3_BUCKET S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY; do
  value=$(envval "$key")
  [[ -n $value ]] || die "$key is empty in $ROUTIQ_ENV_FILE"
  [[ $value != *change-me* && $value != *example.com* ]] || die "$key still holds the example value"
done
public_url=$(envval PUBLIC_URL)
[[ $(envval S3_PUBLIC_ENDPOINT) == "$public_url" ]] \
  || die "S3_PUBLIC_ENDPOINT must equal PUBLIC_URL: presigned uploads go through the web container"
[[ $(envval DATABASE_URL) == "postgres://routiq_app:$(envval APP_DB_PASSWORD)@"* ]] \
  || die "DATABASE_URL must connect as routiq_app with APP_DB_PASSWORD"
proxy_network=$(envval PROXY_NETWORK)

step "Build images for $tag"
"${COMPOSE[@]}" build

step "Start the database"
"${COMPOSE[@]}" up -d --wait postgres

psql_owner() {
  # The variables expand inside the postgres container, from its env file.
  # shellcheck disable=SC2016
  "${COMPOSE[@]}" exec -T postgres sh -c \
    'exec psql -v ON_ERROR_STOP=1 -qtA -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v pw="$APP_DB_PASSWORD"'
}

# Nothing migrates without a backup it can be restored from. The one exception
# is the first deploy, and only while the database holds no table at all.
step "Back up before migrating"
tables=$(echo "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public';" | psql_owner)
if [[ $first == --first-deploy && $tables == 0 ]]; then
  echo "first deploy onto an empty database: nothing to back up"
elif [[ $first == --first-deploy ]]; then
  die "--first-deploy refused: the database already has $tables tables"
elif [[ -x ops/backup/routiq-backup ]]; then
  ops/backup/routiq-backup backup --project routiq-prod --file docker-compose.prod.yml \
    --dest "$BACKUPS" --db-only --tag pre-deploy \
    || die "pre-deploy backup failed; nothing was migrated"
else
  die "ops/backup/routiq-backup is not in $tag; refusing to migrate a database that has data"
fi

step "Apply migrations"
"${COMPOSE[@]}" run --rm --no-deps api pnpm db:migrate

# Migration 0004 creates routiq_app with a well-known password. Set this box's
# own after every migration run, before the API connects as it. The password
# is a psql variable, so it is never written into SQL text or a log; it does
# appear in psql's arguments inside the postgres container while it runs.
step "Set the application role's password"
echo "ALTER ROLE routiq_app PASSWORD :'pw';" | psql_owner

step "Switch containers"
"${COMPOSE[@]}" up -d --wait --wait-timeout 180 --remove-orphans

# The proxy network belongs to another project on the box and is not in the
# compose file, which has to stay bootable on its own. Re-run every deploy
# because `up` may recreate the container.
step "Attach web to the reverse-proxy network"
docker network connect "$proxy_network" routiq-prod-web 2>/dev/null || echo "already attached to $proxy_network"
docker network inspect -f '{{range .Containers}}{{.Name}} {{end}}' "$proxy_network" | grep -qw routiq-prod-web \
  || die "routiq-prod-web is not on $proxy_network"

step "Smoke test (container)"
curl -fsS --retry 10 --retry-delay 3 --retry-all-errors --max-time 5 http://127.0.0.1:8081/health
echo

step "Smoke test (deep link)"
# A truck URL must load the app shell on a direct visit (#124).
body=$(curl -fsS --max-time 5 http://127.0.0.1:8081/assets/00000000-0000-4000-8000-000000000000)
grep -q '<div id="root"' <<<"$body" || die "/assets/<id> did not return the app shell"

step "Smoke test (uploads)"
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -X POST \
  -H 'content-type: application/json' -d '{}' http://127.0.0.1:8081/v1/artifacts/presign)
[[ $code == 401 ]] || die "presign answered $code, not 401: is S3_ENDPOINT set?"
storage=$(curl -s -w '\n%{http_code}' --max-time 5 http://127.0.0.1:8081/artifacts/ || true)
status=${storage##*$'\n'}
if [[ $status != 403 ]] || ! grep -q '<Code>AccessDenied</Code>' <<<"$storage"; then
  die "/artifacts/ answered $status without an S3 AccessDenied: storage is not reachable through nginx"
fi

step "Smoke test (public URL)"
# The first deploy waits for the proxy's certificate, hence the long retry.
curl -fsS --retry 24 --retry-delay 5 --retry-all-errors --max-time 10 "$public_url/health" \
  || die "$public_url/health unreachable: check the DNS record and the reverse proxy's site block"
echo

step "Record and prune"
printf '%s\t%s\t%s\n' "$(date -u +%FT%TZ)" "$tag" "$sha" >>/srv/routiq/prod-deploys.log \
  || echo "could not append to /srv/routiq/prod-deploys.log"
docker image prune -f >/dev/null
echo "deployed $tag ($sha) to $public_url"
