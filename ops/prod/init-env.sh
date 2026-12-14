#!/usr/bin/env bash
# Writes /srv/routiq/prod.env with fresh secrets, once. Run it on the box as
# the GitHub runner user, from a checkout of the repository:
#
#   ops/prod/init-env.sh --url https://app.example.com --proxy-network <network>
#
# It never overwrites an existing file. Runbook: docs/howto/production-box.md.
set -euo pipefail
umask 077

HERE=$(cd "$(dirname "$0")" && pwd)
ENV_FILE=${ROUTIQ_ENV_FILE:-/srv/routiq/prod.env}
BACKUPS=/srv/routiq/backups

url=""
network=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --url) url=${2:?}; shift 2 ;;
    --proxy-network) network=${2:?}; shift 2 ;;
    *) echo "unknown argument $1" >&2; exit 64 ;;
  esac
done
[[ $url =~ ^https://[a-z0-9.-]+$ ]] || { echo "--url must be https://<hostname>, no path" >&2; exit 64; }
[[ -n $network ]] || { echo "--proxy-network is required (PROXY_NETWORK in the demo's env file)" >&2; exit 64; }

if [[ -e $ENV_FILE ]]; then
  echo "$ENV_FILE already exists; left untouched" >&2
  exit 1
fi

hex() { openssl rand -hex "$1"; }
owner_pw=$(hex 24)
app_pw=$(hex 24)
sed \
  -e "s|^PUBLIC_URL=.*|PUBLIC_URL=$url|" \
  -e "s|^PROXY_NETWORK=.*|PROXY_NETWORK=$network|" \
  -e "s|^S3_PUBLIC_ENDPOINT=.*|S3_PUBLIC_ENDPOINT=$url|" \
  -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$owner_pw|" \
  -e "s|^APP_DB_PASSWORD=.*|APP_DB_PASSWORD=$app_pw|" \
  -e "s|^DATABASE_URL=.*|DATABASE_URL=postgres://routiq_app:$app_pw@postgres:5432/routiq|" \
  -e "s|^AUTH_DATABASE_URL=.*|AUTH_DATABASE_URL=postgres://routiq:$owner_pw@postgres:5432/routiq|" \
  -e "s|^MIGRATION_DATABASE_URL=.*|MIGRATION_DATABASE_URL=postgres://routiq:$owner_pw@postgres:5432/routiq|" \
  -e "s|^COMMAND_PAYLOAD_HMAC_KEY=.*|COMMAND_PAYLOAD_HMAC_KEY=$(hex 32)|" \
  -e "s|^S3_ACCESS_KEY_ID=.*|S3_ACCESS_KEY_ID=$(hex 16)|" \
  -e "s|^S3_SECRET_ACCESS_KEY=.*|S3_SECRET_ACCESS_KEY=$(hex 32)|" \
  "$HERE/prod.env.example" >"$ENV_FILE"
chmod 600 "$ENV_FILE"
mkdir -p "$BACKUPS"
chmod 700 "$BACKUPS"

echo "wrote $ENV_FILE and $BACKUPS"
echo "Copy $ENV_FILE into your password manager now: a backup cannot be restored without these secrets."
