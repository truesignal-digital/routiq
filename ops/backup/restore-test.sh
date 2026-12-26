#!/usr/bin/env bash
# End-to-end proof that a ROUTIQ backup restores: run by
# .github/workflows/backup-restore.yml, and by hand from the repo root.
#
#   1. Stack A (docker-compose.yml, appliance profile) gets the demo seed and
#      one real receipt object in its bucket.
#   2. routiq-backup takes a full backup, verifies it and drills it.
#   3. The failure paths fail: a flipped byte, a missing object, a restore
#      onto a database that already has tables.
#   4. Off-box: the backups go to an encrypted S3 remote and come back on a
#      "new box" (an empty backup root), where they still drill.
#   5. Stack A goes down; stack B starts with empty volumes, routiq-backup
#      restores into it, every table's row count matches stack A, the API
#      boots on the restored data, and the object's bytes match.
#
# Rows are counted while no API runs: a running one adds its own background
# jobs (ADR-0022), and any difference must mean a restore defect.
#
# Both stacks publish the same ports, so they never run at once. Set
# ROUTIQ_RESTORE_TEST_NO_BUILD=1 when the api images are already built.

set -Eeuo pipefail
cd "$(dirname "$0")/../.."

TOOL=ops/backup/routiq-backup
RCLONE="$(sed -n 's/^readonly RCLONE_IMAGE="\(.*\)"$/\1/p' "$TOOL")"
A=routiq-restore-test-a
B=routiq-restore-test-b
WORK="$(mktemp -d)"
DEST="$WORK/backups"
export ROUTIQ_BACKUP_DIR="$DEST" ROUTIQ_COMPOSE_FILE=docker-compose.yml

step() { printf '\n=== %s\n' "$*"; }
fail() { printf '\nFAILED: %s\n' "$*" >&2; exit 1; }
compose_a() { docker compose -p "$A" -f docker-compose.yml --profile appliance "$@"; }
compose_b() { docker compose -p "$B" -f docker-compose.yml --profile appliance "$@"; }
psql_in() { docker compose -p "$1" -f docker-compose.yml exec -T postgres psql -X -v ON_ERROR_STOP=1 -At -U routiq -d routiq_dev -c "$2"; }

cleanup() {
  docker rm -f -v routiq-restore-test-offsite >/dev/null 2>&1 || true
  compose_a down -v --remove-orphans >/dev/null 2>&1 || true
  compose_b down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

wait_healthy() {
  local _
  for _ in $(seq 1 60); do
    curl -fsS --max-time 3 http://127.0.0.1:3001/health >/dev/null 2>&1 && return 0
    sleep 3
  done
  fail "API did not become healthy"
}

# Exact row count of every table, as "schema.table count" lines.
readonly COUNTS_SQL="select table_schema || '.' || table_name || ' ' ||
  (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text
  from information_schema.tables
  where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema')
  order by 1"

build_flag=(--build)
[ "${ROUTIQ_RESTORE_TEST_NO_BUILD:-}" = 1 ] && build_flag=()

# Every drill must clean up after itself, data volume included.
docker volume ls -q | sort >"$WORK/volumes-before.txt"

step "stack A: start, seed, add one receipt object"
compose_a up -d "${build_flag[@]}" --wait
wait_healthy
compose_a run --rm -T api pnpm seed:demo >/dev/null

ws="$(psql_in "$A" "select id from workspaces order by created_at limit 1")"
principal="$(psql_in "$A" "select principal_id from memberships where workspace_id = '$ws' limit 1")"
[ -n "$ws" ] && [ -n "$principal" ] || fail "the demo seed left no workspace or member"
artifact="$(cat /proc/sys/kernel/random/uuid)"
head -c 200000 /dev/urandom >"$WORK/receipt.jpg"
sum="$(sha256sum "$WORK/receipt.jpg" | cut -d' ' -f1)"
key="ws/$ws/finalized-artifacts/$artifact/$sum"
network="$(docker inspect -f '{{range $n, $_ := .NetworkSettings.Networks}}{{$n}}{{end}}' "$(compose_a ps -q storage)")"
rclone_a() {
  docker run --rm --network "$network" -v "$WORK:/work" \
    -e RCLONE_CONFIG_S_TYPE=s3 -e RCLONE_CONFIG_S_PROVIDER=Other -e RCLONE_CONFIG_S_ENDPOINT=http://storage:9000 \
    -e RCLONE_CONFIG_S_ACCESS_KEY_ID=appliance-demo-storage \
    -e RCLONE_CONFIG_S_SECRET_ACCESS_KEY=appliance-demo-storage-secret-change-me \
    -e RCLONE_CONFIG_S_FORCE_PATH_STYLE=true -e RCLONE_CONFIG=/dev/null \
    "$RCLONE" "$@"
}
rclone_a copyto /work/receipt.jpg "s:artifacts/$key"
psql_in "$A" "insert into source_artifacts (id, workspace_id, storage_key, sha256, mime_type, size_bytes, uploaded_by_principal_id)
  values ('$artifact', '$ws', '$key', '$sum', 'image/jpeg', 200000, '$principal')" >/dev/null
compose_a stop api >/dev/null 2>&1
psql_in "$A" "$COUNTS_SQL" >"$WORK/counts-a.txt"
grep -q '^public.source_artifacts [1-9]' "$WORK/counts-a.txt" || fail "no artifact row on stack A"

step "backup, verify, drill"
backup="$("$TOOL" backup -p "$A")"
compose_a start api >/dev/null 2>&1
wait_healthy
"$TOOL" verify -p "$A" --backup "$backup"
"$TOOL" drill -p "$A" --backup "$backup"
grep -q '^ok ' "$DEST/$A/last-drill.txt" || fail "drill left no ok report"
dbonly="$("$TOOL" backup -p "$A" --db-only --tag pre-deploy)"
"$TOOL" drill -p "$A" --backup "$dbonly"

step "failure paths"
cp -r "$backup" "$WORK/corrupt"
printf '\x00' | dd of="$WORK/corrupt/database.dump" bs=1 seek=4096 conv=notrunc status=none
if "$TOOL" verify -p "$A" --backup "$WORK/corrupt" 2>/dev/null; then fail "verify accepted a corrupted dump"; fi
echo "ok: verify refuses a flipped byte"

mv "$DEST/$A/objects/$key" "$WORK/held"
if "$TOOL" drill -p "$A" --backup "$backup" 2>/dev/null; then fail "drill passed with a receipt missing from the mirror"; fi
grep -q '^FAILED' "$backup/DRILL" || fail "the failed drill was not recorded on the backup"
mv "$WORK/held" "$DEST/$A/objects/$key"
"$TOOL" drill -p "$A" --backup "$backup" 2>/dev/null
grep -q '^ok' "$backup/DRILL" || fail "a passing re-drill did not clear the failure"
echo "ok: drill fails when a receipt is missing, and records it on the backup"

if "$TOOL" restore -p "$A" --backup "$backup" 2>/dev/null; then fail "restore ran while the api was up"; fi
compose_a stop api >/dev/null 2>&1
if "$TOOL" restore -p "$A" --backup "$backup" 2>/dev/null; then fail "restore ran onto a database that has tables"; fi
echo "ok: restore refuses a running api and a non-empty database"

step "off-box copy, encrypted, and fetch onto a new box"
docker run -d --name routiq-restore-test-offsite -p 9100:9000 \
  -e RUSTFS_ACCESS_KEY=offsite-key -e RUSTFS_SECRET_KEY=offsite-secret-offsite-secret \
  "$(sed -n 's/^    image: \(rustfs.*\)$/\1/p' docker-compose.yml | head -n1)" >/dev/null
gateway="$(docker network inspect bridge -f '{{(index .IPAM.Config 0).Gateway}}')"
cat >"$WORK/backup.env" <<ENV
RCLONE_CONFIG=/dev/null
RCLONE_CONFIG_OFFSITERAW_TYPE=s3
RCLONE_CONFIG_OFFSITERAW_PROVIDER=Other
RCLONE_CONFIG_OFFSITERAW_ENDPOINT=http://$gateway:9100
RCLONE_CONFIG_OFFSITERAW_ACCESS_KEY_ID=offsite-key
RCLONE_CONFIG_OFFSITERAW_SECRET_ACCESS_KEY=offsite-secret-offsite-secret
RCLONE_CONFIG_OFFSITERAW_FORCE_PATH_STYLE=true
RCLONE_CONFIG_OFFSITE_TYPE=crypt
RCLONE_CONFIG_OFFSITE_REMOTE=offsiteraw:routiq-backups
RCLONE_CONFIG_OFFSITE_PASSWORD=$(docker run --rm "$RCLONE" obscure restore-test-passphrase)
ENV
chmod 644 "$WORK/backup.env"
for _ in $(seq 1 30); do
  docker run --rm --env-file "$WORK/backup.env" "$RCLONE" mkdir offsiteraw:routiq-backups >/dev/null 2>&1 && break
  sleep 1
done
export ROUTIQ_BACKUP_OFFSITE=offsite: ROUTIQ_BACKUP_OFFSITE_ENV="$WORK/backup.env"
"$TOOL" offsite -p "$A"
if docker run --rm --env-file "$WORK/backup.env" "$RCLONE" lsf -R offsiteraw:routiq-backups | grep -q 'database.dump'; then
  fail "the off-box copy is not encrypted (a file name is readable)"
fi
"$TOOL" fetch -p "$A" -d "$WORK/new-box"
"$TOOL" drill -p "$A" -d "$WORK/new-box" --backup "$(basename "$backup")"
unset ROUTIQ_BACKUP_OFFSITE ROUTIQ_BACKUP_OFFSITE_ENV
docker rm -f -v routiq-restore-test-offsite >/dev/null
echo "ok: off-box copy is encrypted and drills after fetching onto an empty box"

step "stack B: empty volumes, restore, boot"
compose_a down >/dev/null 2>&1
mkdir -p "$DEST/$B"
ln -s "$backup" "$DEST/$B/$(basename "$backup")"
ln -s "$DEST/$A/objects" "$DEST/$B/objects"
[ ${#build_flag[@]} -eq 0 ] || compose_b build api >/dev/null
compose_b up -d --wait postgres storage
"$TOOL" restore -p "$B" --backup "$backup"
psql_in "$B" "$COUNTS_SQL" >"$WORK/counts-b.txt"
# Any difference is a restore defect.
diff -u "$WORK/counts-a.txt" "$WORK/counts-b.txt" || fail "row counts differ between the original and the restore"
echo "ok: $(wc -l <"$WORK/counts-b.txt") tables, identical row counts"

compose_b up -d --wait
wait_healthy
echo "ok: the api boots on the restored data"

network="$(docker inspect -f '{{range $n, $_ := .NetworkSettings.Networks}}{{$n}}{{end}}' "$(compose_b ps -q storage)")"
rclone_a copyto "s:artifacts/$key" /work/restored.jpg
[ "$(sha256sum "$WORK/restored.jpg" | cut -d' ' -f1)" = "$sum" ] || fail "the restored receipt's bytes differ"
echo "ok: the receipt is back in the bucket, byte for byte"

step "nightly on the restored stack, then status"
"$TOOL" nightly -p "$B"
"$TOOL" status -p "$B"

step "a night whose drill fails deletes nothing"
before="$(find "$DEST/$B" -mindepth 1 -maxdepth 1 -type d -name '2*' | sort)"
psql_in "$B" "insert into source_artifacts (id, workspace_id, storage_key, sha256, mime_type, size_bytes, uploaded_by_principal_id)
  values ('$(cat /proc/sys/kernel/random/uuid)', '$ws', 'ws/$ws/no-such-object', '$sum', 'image/jpeg', 1, '$principal')" >/dev/null
if "$TOOL" nightly -p "$B" --keep-daily 0 --keep-weekly 0 --keep-monthly 0 2>/dev/null; then fail "nightly passed with a receipt missing"; fi
after="$(find "$DEST/$B" -mindepth 1 -maxdepth 1 -type d -name '2*' | sort)"
[ "$(comm -23 <(printf '%s\n' "$before") <(printf '%s\n' "$after"))" = "" ] || fail "a failed night deleted a backup"
if "$TOOL" status -p "$B" 2>/dev/null; then fail "status passed after a failed drill"; fi
echo "ok: a failed drill skips prune and offsite, and status reports it"

# A drill that dies before its checks (here: the dump no longer matches its
# checksum) must still mark the backup FAILED.
hard="$(find "$DEST/$B" -mindepth 1 -maxdepth 1 -type d -name '2*' | sort | tail -n1)"
printf '\x00' | dd of="$hard/database.dump" bs=1 seek=4096 conv=notrunc status=none
if "$TOOL" drill -p "$B" --backup "$hard" 2>/dev/null; then fail "drill passed a corrupted dump"; fi
grep -q '^FAILED' "$hard/DRILL" || fail "a drill that died early left the backup unmarked"
echo "ok: a drill that dies early still marks the backup FAILED"

step "prune keeps the newest"
"$TOOL" prune -p "$A" --dry-run

step "no volume left behind"
leftover="$(docker volume ls -q | sort | comm -13 "$WORK/volumes-before.txt" - | grep -v "^routiq-restore-test-[ab]_" || true)"
[ -z "$leftover" ] || fail "volumes left behind (a drill did not remove its data): $leftover"
echo "ok: drills leave no volume behind"

printf '\nRESTORE TEST PASSED\n'
