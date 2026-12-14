# Backups

`ops/backup/routiq-backup` backs up one ROUTIQ compose stack (production or
demo), proves each backup restores, keeps a retention window, copies backups
off the box encrypted, and restores them. It needs only bash, Docker with
compose, coreutils and curl on the box. `restore-test.sh` proves the whole
cycle in CI (`.github/workflows/backup-restore.yml`, nightly and on PRs that
touch what a restore depends on).

## What a backup holds

| Part | How | Why |
|---|---|---|
| The database | `pg_dump --format=custom`, run inside the stack's own postgres container | Every record, command receipt and audit event. Same client and server version by construction. |
| Database roles | `pg_dumpall --roles-only` | The runtime login (`routiq_app`) that every grant points at; `pg_dump` leaves roles out. |
| Receipt photos and documents | `rclone copy` of the artifact bucket over the S3 API into one shared, grow-only mirror | Records point at these by `storage_key` and `sha256`. Objects never change, so the mirror is incremental. |
| `MANIFEST`, `SHA256SUMS` | Written at backup time | What the drill checks the restore against; detects a damaged file. |

Not included, on purpose: the stack's env file (`/srv/routiq/prod.env`). It
holds the secrets (`COMMAND_PAYLOAD_HMAC_KEY`, storage keys, database
passwords) and changes almost never. **Keep a copy in the owner's password
manager.** A restore without it still restores every record, but the API
needs the same `COMMAND_PAYLOAD_HMAC_KEY` to recognise retries of commands
sent before the restore.

The database is dumped before the bucket is copied. An artifact row is
written only after its object is stored, and objects never change, so every
row in the dump finds its object in the mirror.

Layout, under the backup root (default `/srv/routiq/backups`):

```
routiq-prod/
  20261215T010000Z/              nightly, full
    database.dump roles.sql objects.txt MANIFEST SHA256SUMS
  20261215T143000Z-pre-deploy/   before a deploy's migrations, database only
  objects/ws/<workspace>/...      the bucket mirror, shared by all backups
  last-drill.txt                 "ok <time> <backup>" or "FAILED ..."
```

## Commands

```
routiq-backup backup  -p routiq-prod -f docker-compose.prod.yml [--db-only] [--tag pre-deploy]
routiq-backup verify  -p routiq-prod [--backup NAME]
routiq-backup drill   -p routiq-prod [--backup NAME]
routiq-backup restore -p routiq-prod -f docker-compose.prod.yml [--backup NAME]
routiq-backup prune   -p routiq-prod [--dry-run]
routiq-backup offsite -p routiq-prod
routiq-backup fetch   -p routiq-prod
routiq-backup status  -p routiq-prod
routiq-backup nightly -p routiq-prod -f docker-compose.prod.yml
```

`-p`, `-f` and `-d` can come from `ROUTIQ_COMPOSE_PROJECT`,
`ROUTIQ_COMPOSE_FILE` and `ROUTIQ_BACKUP_DIR`. Every command exits non-zero
when it did not do what it says.

- **verify**: checksums match and `pg_restore` can read the dump.
- **drill**: restores into a throwaway Postgres (same image as the stack, no
  network), then checks: the same migrations, tables, forced row-level
  security and policies as the live database had; at least as many
  workspaces, commands, audit events and artifacts as it had when the backup
  started; every artifact the restored database points at is in the mirror,
  listed in this backup, with the bytes its `sha256` says. The stack is never
  touched. `nightly` drills every backup it takes.
- **prune**: nightly backups keep the newest of each of the last 7 days, 4
  ISO weeks and 6 months; tagged backups keep the newest 5; the newest backup
  and the object mirror are never deleted.
- **status**: fails unless the newest backup is under 26 hours old and the
  last drill passed.

## The pre-deploy backup

A deploy runs this after `up -d postgres` and before migrating, and stops if
it fails:

```
ops/backup/routiq-backup backup --project routiq-prod --file docker-compose.prod.yml \
  --dest /srv/routiq/backups --db-only --tag pre-deploy
```

Exit 0 means a dump was written, checksummed and read back. It needs only the
postgres service running.

## Setting up a box

1. `sudo install -d -o routiq -g routiq -m 700 /srv/routiq/backups`
2. Install the nightly run (02:00 in Douala, 01:00 UTC) as
   `/etc/cron.d/routiq-backup`:

   ```
   ROUTIQ_BACKUP_OFFSITE=offsite:
   ROUTIQ_BACKUP_OFFSITE_ENV=/srv/routiq/backup.env
   ROUTIQ_BACKUP_PING_URL=
   0 1 * * * routiq cd /srv/routiq/src && ops/backup/routiq-backup nightly -p routiq-prod -f docker-compose.prod.yml >>/srv/routiq/backups/nightly.log 2>&1
   ```

3. Off-box copies and the ping URL: see below. Until both are set the backup
   stays on the box and nobody is told when a night fails; `status` is the
   only check.

## Off-box copies

The off-box remote is any rclone remote, configured through environment
variables only, in `/srv/routiq/backup.env` (owner `routiq`, mode 600). Wrap
it in rclone's `crypt` so the provider only ever sees encrypted names and
bytes. For an S3-compatible bucket (Backblaze B2, Cloudflare R2, Wasabi, AWS
S3, ...):

```
RCLONE_CONFIG=/dev/null
RCLONE_CONFIG_OFFSITERAW_TYPE=s3
RCLONE_CONFIG_OFFSITERAW_PROVIDER=Other
RCLONE_CONFIG_OFFSITERAW_ENDPOINT=https://<the provider's S3 endpoint>
RCLONE_CONFIG_OFFSITERAW_REGION=<region, if the provider wants one>
RCLONE_CONFIG_OFFSITERAW_ACCESS_KEY_ID=<key limited to that one bucket>
RCLONE_CONFIG_OFFSITERAW_SECRET_ACCESS_KEY=<secret>
RCLONE_CONFIG_OFFSITE_TYPE=crypt
RCLONE_CONFIG_OFFSITE_REMOTE=offsiteraw:<bucket name>
RCLONE_CONFIG_OFFSITE_PASSWORD=<output of: docker run --rm rclone/rclone:1.69.3 obscure '<passphrase>'>
```

**Store the passphrase in the password manager next to the env file.**
Without it the off-box copies cannot be read, by anyone.

`offsite` copies and never syncs, so a wiped or replaced box cannot delete
the off-box copies. After a successful copy it deletes off-box backups older
than `ROUTIQ_BACKUP_OFFSITE_KEEP_DAYS` (default 90); the object mirror is
never pruned.

`ROUTIQ_BACKUP_PING_URL` takes a dead man's switch such as a
healthchecks.io check: `nightly` pings it on success and `<url>/fail` on
failure, and the check alerts when a night passes without a ping.

## Restore

Restoring replaces nothing: `restore` refuses a database that already has
tables and refuses to run while the API is up (the API migrates at boot).

On the same box, after losing the database:

```
cd /srv/routiq/src
docker compose -p routiq-prod -f docker-compose.prod.yml down        # keeps volumes
docker volume rm routiq_prod_pgdata                                  # only the damaged database
docker compose -p routiq-prod -f docker-compose.prod.yml up -d postgres storage
ops/backup/routiq-backup restore -p routiq-prod -f docker-compose.prod.yml   # newest backup
docker compose -p routiq-prod -f docker-compose.prod.yml up -d
```

On a new box: set it up as the production box runbook says, put the env file
and `/srv/routiq/backup.env` back from the password manager, then
`routiq-backup fetch -p routiq-prod`, `routiq-backup drill -p routiq-prod`,
and the four commands above from `up -d postgres storage`.

Pick an older backup with `--backup 20261214T010000Z`. Anything written
after that backup is lost; the command ledger and audit log restore with it,
so the history matches the records.
