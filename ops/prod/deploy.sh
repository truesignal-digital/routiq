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
#
# Our own Console (ADR-0020) comes last and only when prod.env has a
# CONSOLE_URL. If it fails, this script fails, but the company app is already
# on the new release and keeps serving.
set -euo pipefail

tag=${1:?tag}
sha=${2:?sha}
first=${3:-}

export ROUTIQ_ENV_FILE=${ROUTIQ_ENV_FILE:-/srv/routiq/prod.env}
export ROUTIQ_CONSOLE_ENV_FILE=${ROUTIQ_CONSOLE_ENV_FILE:-/srv/routiq/console.env}
export ROUTIQ_VERSION=$tag
# Only CONSOLE_URL decides whether the Console runs.
unset COMPOSE_PROFILES
BACKUPS=/srv/routiq/backups
COMPOSE=(docker compose -p routiq-prod -f docker-compose.prod.yml)

step() { printf '\n== %s\n' "$*"; }
die() { echo "deploy: $*" >&2; exit 1; }
envval() { grep -E "^$1=" "${2:-$ROUTIQ_ENV_FILE}" | tail -n 1 | cut -d= -f2- || true; }

# The proxy network belongs to another project on the box and is not in the
# compose file, which has to stay bootable on its own. Re-run every deploy
# because `up` may recreate the container.
attach_to_proxy() {
  docker network connect "$proxy_network" "$1" 2>/dev/null || echo "already attached to $proxy_network"
  docker network inspect -f '{{range .Containers}}{{.Name}}{{"\n"}}{{end}}' "$proxy_network" | grep -qx "$1" \
    || die "$1 is not on $proxy_network"
}

# Writes the Console's env file once, then only keeps its address equal to
# prod.env's. Nothing here prints a secret or puts one in an argument.
prepare_console_env() {
  local file=$ROUTIQ_CONSOLE_ENV_FILE db_url key new
  db_url="@postgres:5432/$(envval POSTGRES_DB)"
  if [[ ! -e $file ]]; then
    new=$(mktemp "$file.XXXXXX") || die "cannot create $file: let this user write in $(dirname "$file")"
    console_pw=$(openssl rand -hex 24)
    key=$(openssl rand -hex 32)
    cat >"$new" <<EOF
# Written by ops/prod/deploy.sh; keys documented in ops/prod/console.env.example.
CONSOLE_DATABASE_URL=postgres://routiq_console:$console_pw$db_url
CONSOLE_SECRET_KEY=$key
COMMAND_PAYLOAD_HMAC_KEY=$(openssl rand -hex 32)
CONSOLE_URL=$console_url
EOF
    mv "$new" "$file"
    echo "wrote $file with fresh secrets: copy it into the password manager now"
    echo "if the Console ran here before, put the old file back instead, or reset every account"
  fi

  [[ -r $file ]] || die "$file is unreadable"
  for key in CONSOLE_DATABASE_URL CONSOLE_SECRET_KEY COMMAND_PAYLOAD_HMAC_KEY; do
    [[ -n $(envval "$key" "$file") ]] || die "$key is missing or empty in $file"
    [[ $(envval "$key" "$file") != *change-me* ]] || die "$key still holds the example value in $file"
  done
  [[ $(envval CONSOLE_SECRET_KEY "$file") =~ ^[0-9a-fA-F]{64}$ ]] \
    || die "CONSOLE_SECRET_KEY in $file must be 64 hexadecimal characters"
  console_pw=$(envval CONSOLE_DATABASE_URL "$file")
  [[ $console_pw == "postgres://routiq_console:"*"$db_url" ]] \
    || die "CONSOLE_DATABASE_URL in $file must connect as routiq_console to ...$db_url"
  console_pw=${console_pw#postgres://routiq_console:}
  console_pw=${console_pw%"$db_url"}
  [[ $console_pw =~ ^[A-Za-z0-9_-]{24,}$ ]] \
    || die "the password in CONSOLE_DATABASE_URL must be at least 24 letters, digits, - or _"

  if [[ $(envval CONSOLE_URL "$file") != "$console_url" ]]; then
    new=$(mktemp "$file.XXXXXX") || die "cannot update $file: let this user write in $(dirname "$file")"
    { grep -v '^CONSOLE_URL=' "$file"; echo "CONSOLE_URL=$console_url"; } >"$new"
    mv "$new" "$file"
    echo "CONSOLE_URL in $file now follows $ROUTIQ_ENV_FILE"
  fi
  chmod 600 "$file"
}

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

console_url=$(envval CONSOLE_URL)
WITH_CONSOLE=("${COMPOSE[@]}")
if [[ -n $console_url ]]; then
  step "Check the Console's settings"
  [[ $console_url =~ ^https://[a-z0-9.-]+$ && $console_url != *change-me* && $console_url != *example.com ]] \
    || die "CONSOLE_URL must be https://<hostname>, no path and not the example, or empty for no Console"
  [[ $console_url != "$public_url" ]] || die "CONSOLE_URL must be another address than PUBLIC_URL"
  prepare_console_env
  WITH_CONSOLE+=(--profile console)
fi

step "Build images for $tag"
"${WITH_CONSOLE[@]}" build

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

if [[ -n $console_url ]]; then
  # `\set` on standard input: this password is in no argument, and the two
  # settings keep the statement out of the database log even if it fails.
  step "Set the Console role's password"
  psql_owner <<EOF
SET log_statement = 'none';
SET log_min_error_statement = 'panic';
\\set pw '$console_pw'
ALTER ROLE routiq_console PASSWORD :'pw';
EOF
else
  # Compose leaves the containers of an inactive profile running, even with
  # --remove-orphans, and could only name them if console.env still existed.
  step "No CONSOLE_URL: make sure no Console runs"
  for service in console-web console-api; do
    for id in $(docker ps -aq --filter label=com.docker.compose.project=routiq-prod \
      --filter "label=com.docker.compose.service=$service"); do
      docker stop "$id" >/dev/null
      docker rm "$id" >/dev/null
      echo "removed $service"
    done
  done
  echo "ALTER ROLE routiq_console PASSWORD NULL;" | psql_owner
  echo "nobody can sign in to the database as routiq_console"
fi

step "Switch containers"
"${COMPOSE[@]}" up -d --wait --wait-timeout 180 --remove-orphans

step "Attach web to the reverse-proxy network"
attach_to_proxy routiq-prod-web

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

step "Record the release"
printf '%s\t%s\t%s\n' "$(date -u +%FT%TZ)" "$tag" "$sha" >>/srv/routiq/prod-deploys.log \
  || echo "could not append to /srv/routiq/prod-deploys.log"

console_failed() {
  "${WITH_CONSOLE[@]}" logs --tail 40 console-api console-web >&2 || true
  die "the Console failed: $*. The company app is on $tag and serving; only the Console needs repair"
}

if [[ -n $console_url ]]; then
  # After the company app, so that a Console that does not start cannot leave
  # the company app off its public address.
  step "Start the Console"
  "${WITH_CONSOLE[@]}" up -d --wait --wait-timeout 180 console-api console-web \
    || console_failed "its containers did not become healthy"
  (attach_to_proxy routiq-prod-console-web) \
    || console_failed "routiq-prod-console-web could not join the reverse-proxy network"

  step "Smoke test (Console)"
  curl -fsS --retry 10 --retry-delay 3 --retry-all-errors --max-time 5 http://127.0.0.1:8082/health \
    || console_failed "it does not answer /health"
  echo
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:8082/v1/session || true)
  [[ $code == 401 ]] || console_failed "/v1/session without a session answered $code, not 401"
  body=$(curl -fsS --max-time 5 http://127.0.0.1:8082/sign-in) || console_failed "/sign-in does not answer"
  grep -q '<div id="root"' <<<"$body" || console_failed "/sign-in did not return the app"

  step "Smoke test (Console, public URL)"
  curl -fsS --retry 24 --retry-delay 5 --retry-all-errors --max-time 10 "$console_url/health" \
    || console_failed "$console_url/health unreachable: check the DNS record and the reverse proxy's site block"
  echo
  # The company app answers /health too, so this one tells the two apart.
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$console_url/v1/session" || true)
  [[ $code == 401 ]] \
    || console_failed "$console_url/v1/session answered $code, not 401: does the proxy send this address to routiq-prod-console-web?"
fi

step "Prune"
docker image prune -f >/dev/null
echo "deployed $tag ($sha) to $public_url${console_url:+, Console on $console_url}"
