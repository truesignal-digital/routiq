# Production box

How ROUTIQ production is set up, released and rolled back. Production is one of
the three go-live gate items ([ADR-0014](../adr/0014-the-team-request-list-is-scope.md)).

## Decision

**Production runs on the demo's server, as a separate stack** (owner decision,
2026-12-14). It has its own database, storage, secrets and web address, and it
is deployed only when the owner starts a deploy and approves it. Moving it to
its own server later is a copy of `/srv/routiq/prod.env` plus a restore from
backup; nothing in the repository changes except the runner label.

What sharing the server means, accepted with the decision:

- One server failure takes down the demo and production together.
- The server's GitHub runner can reach production data, as it can reach the
  demo's: any workflow that runs on it can read `/srv/routiq/prod.env`. Only
  the owner and agents working under `AGENTS.md` push to this repository; keep
  it that way. The repository is public, so a pull request from a fork could
  carry a workflow aimed at that runner: set Settings → Actions → General →
  "Approval for running fork pull request workflows" to require approval for
  all external contributors, and never approve one that touches
  `.github/workflows`.
- The two stacks share memory and disk. Check `free -h` and `df -h` before the
  first deploy; a production image build runs while both stacks serve.

## What is where

| | Demo | Production |
|---|---|---|
| Compose file | `docker-compose.demo.yml` | `docker-compose.prod.yml` |
| Compose project | `routiq-demo` | `routiq-prod` |
| Env file on the box | `/srv/routiq/demo.env` | `/srv/routiq/prod.env` |
| Volumes | `routiq_demo_pgdata`, `routiq_demo_storagedata` | `routiq_prod_pgdata`, `routiq_prod_storagedata` |
| Web container (proxy upstream) | `routiq-demo-web`, loopback 8080 | `routiq-prod-web`, loopback 8081 |
| Our own Console | none | off unless `CONSOLE_URL` is set: `routiq-prod-console-web`, loopback 8082, `/srv/routiq/console.env` |
| Deploys | every green CI run on `main` | `Deploy production` workflow, a release tag, owner-approved |
| Demo seed | on request | never |

Both stacks use the box's existing reverse proxy for TLS, through the proxy
network named in each env file (`PROXY_NETWORK`).

## One-time setup (owner)

1. **Address.** Pick the production hostname (for example
   `app.truesignaldigital.com`) and point its DNS A record at the box, as the
   demo's is.
2. **Proxy site block.** In the box's reverse proxy, add a site block like the
   demo's, with the production upstream:

   ```
   app.truesignaldigital.com {
       reverse_proxy routiq-prod-web:80
   }
   ```

   The proxy belongs to another project on the box, so this edit is yours; the
   deploy never changes it.
3. **GitHub environment.** Do this before any deploy: a deploy run creates a missing
   environment with no protection. Settings → Environments → New
   environment `production`: add yourself as required reviewer, and limit deployment
   branches to `main`. Without the reviewer, anyone who can start a workflow
   can deploy.
4. **Env file.** On the box, as the runner user, from any checkout of this
   repository at or after this change:

   ```
   ops/prod/init-env.sh --url https://app.truesignaldigital.com \
     --proxy-network "$(grep '^PROXY_NETWORK=' /srv/routiq/demo.env | cut -d= -f2-)"
   ```

   It writes `/srv/routiq/prod.env` (mode 600) with fresh passwords and keys,
   and `/srv/routiq/backups`, and refuses to overwrite an existing file. Copy
   the env file into your password manager: a backup cannot be restored
   without its secrets. If the runner user cannot write in `/srv/routiq`,
   create the two paths with `sudo` and hand them to that user first.
   Optional: add `SENTRY_DSN` for API error reporting.

## Releasing

Only a version the testers have already used goes to production. How a version
is made and tested: [releasing.md](releasing.md).

1. The testers have finished with the version on their site, for example
   `v0.5.0`.
2. Actions → **Deploy production** → run from `main` with that version as the
   tag. Tick **first_deploy** only the first time. Approve the deploy job when
   GitHub asks.

The workflow refuses a tag that is not on `main`, has no green CI run or has
not deployed to the demo. On the box, `ops/prod/deploy.sh` then:

1. refuses to start if an env key is empty or still holds an example value;
2. builds the images while the current release keeps serving;
3. backs up the database with `ops/backup/routiq-backup` and stops if that
   fails. It migrates without a backup only on a first deploy, and only while
   the database has no table at all;
4. applies migrations, then sets the `routiq_app` role's password from the env
   file (migration 0004 creates that role with a well-known one);
5. switches containers, attaches the web container to the proxy network and
   smoke-tests `/health`, a deep link, the upload routes, storage and the
   public address;
6. appends the tag and commit to `/srv/routiq/prod-deploys.log`;
7. starts and smoke-tests our own Console, only when `CONSOLE_URL` is set (see
   below).

A failure before step 5 leaves the previous release serving. A failure in step
7 fails the deploy, but the company app is already on the new release and keeps
serving.

## First pilot workspace

Right after a successful deploy (a refused deploy leaves newer images built
than the database's migrations), provision the pilot company from a tenant file (the
format `apps/api/scripts/provision.ts` reads):

```
docker compose -p routiq-prod -f docker-compose.prod.yml run --rm \
  -v /path/to/tenant.json:/tmp/tenant.json:ro api pnpm provision --file /tmp/tenant.json
```

Run it from a checkout of the deployed tag; the compose file reads
`/srv/routiq/prod.env` by default. Never run `seed:demo` against production.

## Our own Console

The Console is a separate web app for our own staff. It lists the companies on
this server and switches their modules on or off, and it can read nothing else
about them ([ADR-0020](../adr/0020-the-console-reads-setup-only.md)). It runs
as two more containers of the production stack: `console-api`, which is the API
image with another command, and `console-web`.

**It runs on our own server only. A company that runs ROUTIQ on its own server
never gets a Console** (owner decision). There, leave `CONSOLE_URL` empty: no
Console container starts, no `console.env` is written, and every deploy makes
sure that the database role `routiq_console` has no password. We set that
company's modules from the command line. The demo has no Console either.

### Turning it on

1. **Address.** Pick a hostname that is not the company app's (for example
   `console.truesignaldigital.com`) and point its DNS A record at the box.
2. **Proxy site block.** Add it in the box's reverse proxy, beside the company
   app's:

   ```
   console.truesignaldigital.com {
       header Strict-Transport-Security "max-age=31536000"
       reverse_proxy routiq-prod-console-web:80
   }
   ```

   TLS ends at the proxy, so the header that makes browsers insist on HTTPS
   belongs there too.
3. **Setting.** In `/srv/routiq/prod.env`, set `CONSOLE_URL` to that address,
   with `https://` and no path. An env file written before the Console existed
   has no such line; add it.
4. **Deploy.** Run **Deploy production** with a release tag that contains the
   Console. The tag already deployed will do. The deploy writes
   `/srv/routiq/console.env` (mode 600) with a fresh database password and
   two fresh keys, gives the password to `routiq_console` after migrating, starts the
   two containers and checks them. The runner user must be able to create files
   in `/srv/routiq`.
5. **Password manager.** Copy `/srv/routiq/console.env` next to `prod.env`. A
   database backup does not contain its keys, and without `CONSOLE_SECRET_KEY`
   nobody's authenticator works.

The deploy never overwrites the three secrets. It stops before building anything
if one of them is missing or still an example value. To change the address, edit
`CONSOLE_URL` in `prod.env` and deploy; the copy in `console.env` follows.

A `console.env` written before the Console could switch modules has no
`COMMAND_PAYLOAD_HMAC_KEY`, and the deploy stops with that name. Add the line with
a fresh value from `openssl rand -hex 32`, never the one in `prod.env`, copy the
file into the password manager again, and deploy.

### Accounts

Each person has a named account. Create, reset and disable them on the server,
from a checkout of the deployed tag. These commands run in a one-off `api`
container, never in the Console's:

```
docker compose -p routiq-prod -f docker-compose.prod.yml run --rm --no-deps \
  api pnpm operator create --username awa.7k --name "Awa Ndongo"
docker compose -p routiq-prod -f docker-compose.prod.yml run --rm --no-deps \
  api pnpm operator reset --username awa.7k
docker compose -p routiq-prod -f docker-compose.prod.yml run --rm --no-deps \
  api pnpm operator disable --username awa.7k
```

- Choose a username that nobody can guess from the person's name. Whoever knows it
  can keep the account locked by typing wrong passwords.
- `create` prints a setup link that works once and for one hour. Send it to that
  person only. They choose their password and scan the code with their
  authenticator app.
- `reset` ends the old password, authenticator and sessions at once and prints a
  new link. Use it for a lost phone, a forgotten password or an account that was
  closed after too many wrong codes.
- `disable` ends the account and its sessions at once.
- **The link expired, or was already used by mistake:** run `reset` for that
  person and send the new link.

### Checking on it

```
docker compose -p routiq-prod -f docker-compose.prod.yml --profile console ps
docker compose -p routiq-prod -f docker-compose.prod.yml --profile console logs --tail 100 console-api
curl -fsS http://127.0.0.1:8082/health
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8082/v1/session   # 401
```

Without `--profile console`, `docker compose` leaves these two containers out:
`ps` does not list them, and `down` leaves them running.

If a deploy fails at the Console, its output says so and shows the last log
lines. The company app is on the new release by then. Repair the cause and run
the same tag again, or turn the Console off.

### Turning it off

Empty `CONSOLE_URL` in `prod.env` and deploy. The deploy removes the two
containers and takes the password away from `routiq_console`. The accounts, the
sign-in log and `console.env` stay, so setting `CONSOLE_URL` again brings
everything back. To stop it at once, without a deploy, run
`docker stop routiq-prod-console-web`; the next deploy starts it again unless
`CONSOLE_URL` is empty.

## Rolling back

- **No migration between the two releases:** run **Deploy production** with the
  previous tag.
- **A migration in between:** migrations only go forward. Restore the
  pre-deploy backup the failed release took (see `ops/backup/README.md`), then
  deploy the previous tag.
- **To a release from before the Console:** its deploy removes the two Console
  containers, which it does not know. The migration that adds the
  `routiq_console` role and the `platform` schema changes no company data, so
  leave both in place; the older release runs with them and needs no restore on
  their account. The role keeps its password, but no container uses it.

## Checking on it

```
docker compose -p routiq-prod -f docker-compose.prod.yml ps
docker compose -p routiq-prod -f docker-compose.prod.yml logs --tail 100 api
tail /srv/routiq/prod-deploys.log
```
