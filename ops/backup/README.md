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
| Database roles | `pg_dumpall --roles-only` | The runtime login (`routiq_app`) and our own Console's (`routiq_console`) that the grants and row rules point at; `pg_dump` leaves roles out. |
| Receipt photos and documents | `rclone copy` of the artifact bucket over the S3 API into one shared, grow-only mirror | Records point at these by `storage_key` and `sha256`. Objects never change, so the mirror is incremental. |
| `MANIFEST`, `SHA256SUMS` | Written at backup time | What the drill checks the restore against; detects a damaged file. |

Not included, on purpose: the stack's env file (`/srv/routiq/prod.env`). It
holds the secrets (`COMMAND_PAYLOAD_HMAC_KEY`, storage keys, database
passwords) and changes almost never. **Keep a copy in the owner's password
manager.** A restore without it still restores every record, but the API
needs the same `COMMAND_PAYLOAD_HMAC_KEY` to recognise retries of commands
sent before the restore.

The same goes for `/srv/routiq/console.env`, which exists only on our own
server and only when the Console is on (`docs/howto/production-box.md`, "Our own
Console"). **Keep it in the password manager too.** The backup holds our staff's
accounts, but their authenticator secrets are encrypted with
`CONSOLE_SECRET_KEY` from that file. Without it nobody can sign in to the
Console. The way out is to let the next deploy write a new file, then run
`pnpm operator reset` for each person. No company's data depends on it.

The database is dumped before the bucket is copied. An artifact row is
written only after its object is stored, and objects never change, so every
row in the dump finds its object in the mirror.

Layout, under the backup root (default `/srv/routiq/backups`):

```
routiq-prod/
  20261215T010000Z/              nightly, full
    database.dump roles.sql objects.txt MANIFEST SHA256SUMS
    DRILL                        "ok <time> ..." or "FAILED <time> ..." once drilled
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
  touched. `nightly` drills every backup it takes and records the result in
  the backup's `DRILL` file.
- **prune**: nightly backups keep the newest of each of the last 7 days, 4
  ISO weeks and 6 months; tagged backups keep the newest 5; the newest backup
  and the object mirror are never deleted. Only nightly backups that passed
  a drill fill a slot or go off-box: one that failed, or whose drill never
  finished, is deleted by the next good night (unless it is the newest), so
  bad nights cannot push proven backups out. Copy one aside first if you
  want to inspect it. A night whose drill fails skips prune and offsite
  altogether. An untagged backup taken by hand counts only once drilled.
- **status**: fails unless the newest nightly backup is under 26 hours old
  and passed its drill.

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

Production runs on the demo's server and deploys through its self-hosted
runner (`docs/howto/production-box.md`, `ops/prod/`,
`docker-compose.prod.yml`). Backups run as that runner's user,
which already has Docker access. `<runner>` below is that user.

1. `/srv/routiq/backups` exists, mode 700, owned by `<runner>`
   (`ops/prod/init-env.sh` creates it).
2. Give cron a checkout of its own: the runner's `_work` directory is
   rebuilt by every job. As `<runner>`:

   ```
   git clone https://github.com/truesignal-digital/routiq /srv/routiq/backup-src
   git -C /srv/routiq/backup-src checkout <the deployed release tag>
   ```

   Move it to each new release tag when production deploys one, so the
   compose file it reads matches the running stack.
3. Install the nightly run (02:00 in Douala, 01:00 UTC) as
   `/etc/cron.d/routiq-backup`:

   ```
   ROUTIQ_BACKUP_OFFSITE=offsite:
   ROUTIQ_BACKUP_OFFSITE_ENV=/srv/routiq/backup.env
   ROUTIQ_BACKUP_PING_URL=
   0 1 * * * <runner> cd /srv/routiq/backup-src && ops/backup/routiq-backup nightly -p routiq-prod -f docker-compose.prod.yml -d /srv/routiq/backups >>/srv/routiq/backups/nightly.log 2>&1
   ```

   The demo stack can be backed up the same way with
   `-p routiq-demo -f docker-compose.demo.yml`.

4. Off-box copies and the ping URL: see below. Until both are set the backup
   stays on the box and nobody is told when a night fails; `status` is the
   only check.

## Off-box copies

The off-box remote is any rclone remote, configured through environment
variables only, in `/srv/routiq/backup.env` (owner `<runner>`, mode 600). Wrap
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
the off-box copies, and backups that failed their drill are not sent. After
a successful copy it prunes the remote by the same retention policy as the
box, applied to what the remote holds, so the remote always keeps its newest
backup. The object mirror is never pruned.

`ROUTIQ_BACKUP_PING_URL` takes a dead man's switch such as a
healthchecks.io check: `nightly` pings it on success and `<url>/fail` on
failure, and the check alerts when a night passes without a ping.

## Restore

Restoring replaces nothing: `restore` refuses a database that already has
tables and refuses to run while the API is up (an API that starts against
an empty database migrates it, and the restore then has nowhere to go).
The database restores in one transaction, so a failed restore leaves the
database empty and can simply be run again. The target stack must use the
same `POSTGRES_USER` as the one backed up (the dump keeps object owners); with
the env file from the password manager it does.

If the Console is on, put `console.env` back first and run
`export COMPOSE_PROFILES=console` before the commands below. Without it, `down`
leaves the Console's containers running and `up` does not start them.

On the same box, after losing the database:

```
cd /srv/routiq/backup-src
docker compose -p routiq-prod -f docker-compose.prod.yml down        # keeps volumes
docker volume rm routiq_prod_pgdata                                  # only the damaged database
docker compose -p routiq-prod -f docker-compose.prod.yml up -d postgres storage
ops/backup/routiq-backup restore -p routiq-prod -f docker-compose.prod.yml   # newest backup
docker compose -p routiq-prod -f docker-compose.prod.yml up -d
```

**Then put production back on its public address.** The web container
reaches the reverse proxy only through `PROXY_NETWORK`, which the deploy
attaches (`ops/prod/deploy.sh`), not compose; after `down` and `up` it is
detached and the public URL fails while `127.0.0.1:8081` answers. Either run
the **Deploy production** workflow with the tag that is deployed (it takes a
pre-deploy backup, has nothing to migrate, re-attaches the network and runs
the smoke tests), or by hand:

```
network=$(sed -n 's/^PROXY_NETWORK=//p' /srv/routiq/prod.env)
docker network connect "$network" routiq-prod-web
curl -fsS "$(sed -n 's/^PUBLIC_URL=//p' /srv/routiq/prod.env)/health"
```

With the Console on, its web container needs the same (the deploy does this
too):

```
docker network connect "$network" routiq-prod-console-web
curl -fsS "$(sed -n 's/^CONSOLE_URL=//p' /srv/routiq/prod.env)/health"
```

A restored `routiq_console` has the password it had when the backup was taken.
If `console.env` was written again since, run the deploy instead: it gives the
role the password from the file.

The demo stack is the same, with `routiq-demo`, `docker-compose.demo.yml`,
`routiq-demo-web`, `/srv/routiq/demo.env` and loopback port 8080 (its
network re-attaches on the next demo deploy; if `demo.env` has no
`PUBLIC_URL`, check the demo's public address by hand).

On a new box: set it up as the production box runbook says, put the env file,
`/srv/routiq/backup.env` and, if the Console is on, `/srv/routiq/console.env`
back from the password manager, then `routiq-backup fetch -p routiq-prod`,
`routiq-backup drill -p routiq-prod`, the three commands above from
`up -d postgres storage`, and the step that
puts production back on its public address.

Pick an older backup with `--backup 20261214T010000Z`. Anything written
after that backup is lost; the command ledger and audit log restore with it,
so the history matches the records.
