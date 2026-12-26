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
6. appends the tag and commit to `/srv/routiq/prod-deploys.log`.

A failure before step 5 leaves the previous release serving.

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

## Rolling back

- **No migration between the two releases:** run **Deploy production** with the
  previous tag.
- **A migration in between:** migrations only go forward. Restore the
  pre-deploy backup the failed release took (see `ops/backup/README.md`), then
  deploy the previous tag.

## Checking on it

```
docker compose -p routiq-prod -f docker-compose.prod.yml ps
docker compose -p routiq-prod -f docker-compose.prod.yml logs --tail 100 api
tail /srv/routiq/prod-deploys.log
```
