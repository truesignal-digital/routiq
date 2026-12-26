# Releasing a version

`develop` holds finished work. `main` holds released versions, and nothing else
goes into it. Each version has a number and a summary of what changed.

| Step | What happens | Who |
|---|---|---|
| 1. Prepare | A `release/vX.Y.Z` branch freezes `develop` with its summary, as a PR into `main` | An agent or a developer |
| 2. Release | The PR is merged, the testers' site updates itself, and the version and its summary appear under [Releases](https://github.com/truesignal-digital/routiq/releases) | The owner says yes |
| 3. Test | The testers use that version. The last line of **My settings** names it | The testers |
| 4. Go live | The same version goes to production ([production-box.md](production-box.md)) | The owner approves |

While a version is being tested, new work keeps going into `develop`. The
testers don't see it until the next version.

## Numbers

`v0.5.0` → `v0.6.0` for a release with new work. `v0.5.0` → `v0.5.1` for one
that only fixes the version being tested. `v1.0.0` is the owner's decision.

## 1. Prepare

```
git fetch origin
git switch -c release/v0.5.0 origin/develop
git merge origin/main
pnpm release draft v0.5.0
```

The merge brings back the summaries of earlier versions, which are written on
release branches. The draft is `docs/releases/v0.5.0.md`, with every merged PR
and database change since the last release. It asks GitHub for the merged PRs,
so `gh` must be signed in.

Write **What changed** at the top: one line for each thing a tester will notice,
in plain words, saying who it is for and where to find it. Leave out work nobody
sees in the app; the list below it already has it.

Then commit, run `pnpm release check`, push, and open the PR:

```
gh pr create --base main --title "Release v0.5.0" --body-file docs/releases/v0.5.0.md
```

`ci` refuses the PR if the branch is not `release/vX.Y.Z`, the number is not
newer than the last one, **What changed** is empty, or a merged PR or a
database change is missing from the summary. If `develop` has to be merged in
again, run `pnpm release draft` again: it refreshes the lists and keeps what
you wrote.

## 2. Release

1. If the summary lists database changes, back up the testers' database first.
   They only go forward, so this backup is the way back. On the box, from a
   checkout of `main`, as a user who can write `/srv/routiq/backups`:

   ```
   ops/backup/routiq-backup backup -p routiq-demo -f docker-compose.demo.yml --tag pre-v0-5-0
   ```
2. Merge the PR once the owner says so in words.
3. CI runs on `main`, then **Deploy demo** updates the testers' site, checks that
   its public address serves the new version, and publishes the tag and summary.
4. Send the testers the summary.

If only **Publish the version** fails, publish by hand, then re-run that job:
production refuses a version whose **Deploy demo** run did not finish.

```
gh release create v0.5.0 --target <commit on main> --title v0.5.0 --notes-file docs/releases/v0.5.0.md
```

## 3. Fix something the testers found

Merge the fix into `develop` like any other work, then release the next number,
`v0.5.1`, in one of two ways:

- **Everything on `develop` may go to the testers:** follow the steps above.
- **`develop` holds work that must wait:** start from the released version and
  take only the fix. `git switch -c release/v0.5.1 origin/main`, then
  `git cherry-pick -m 1 <merge commit on develop>`. Never do this with a fix that
  adds a database change: the ones it skips would never be applied afterwards.

## Go back to an earlier version

Actions → **Deploy demo** → run it on the earlier version's tag. This works only
when no database change lies between the two. Otherwise restore the backup from
step 2 first ([ops/backup/README.md](../../ops/backup/README.md)).
