# Delivery scorecard

Is the way we build ROUTIQ getting **cheaper, more reliable, better and faster**? `pnpm scorecard` answers from facts a script can read (GitHub PRs, issues and workflow runs, and the checkout), never from an agent's report of its own work.

```bash
pnpm scorecard take --days 30           # measure the last 30 days and print them
pnpm scorecard take --days 30 --write   # also save docs/scorecard/<date>.json
pnpm scorecard compare                  # what moved between the two newest snapshots
pnpm scorecard compare a.json b.json    # or between two named ones
```

It needs `gh` signed in (or `GH_TOKEN` in Actions). The `Scorecard` workflow takes a snapshot every Monday and writes it to the run summary and an artifact.

## The metrics

| Pillar | Metric | Better | What it catches |
|---|---|---|---|
| Speed | `speed.pr-lead-time-days` | lower | Work that waits: median days from opening a PR into develop to merging it |
| Speed | `speed.open-pr-age-days` | lower | The backlog: median age of PRs still open |
| Speed | `speed.prs-merged` | higher | Throughput into develop |
| Speed | `speed.ci-minutes-median` | lower | How long an agent waits for a verdict |
| Reliability | `reliability.ci-pass-rate` | higher | PRs that reach CI broken (cancelled runs left out) |
| Reliability | `reliability.develop-ci-pass-rate` | higher | Breakage that got past review onto develop |
| Reliability | `reliability.reverts` | lower | Merges that had to be undone |
| Quality | `quality.review-changes-share` | lower | Work the independent review sent back (`review:changes` ever applied) |
| Quality | `quality.bugs-opened` | lower | Issues labelled `bug` or `walkthrough-finding` |
| Quality | `quality.guard-baseline-total` | lower | Known guard violations still allowed |
| Quality | `quality.test-files` | higher | Test files in the repo |
| Cost | `cost.ci-minutes-total` | lower | Wall minutes of every workflow run |
| Cost | `cost.ci-minutes-per-merge` | lower | CI spent per PR that actually landed |
| Cost | `cost.commits-per-merge` | lower | Rework before merge |
| Cost | `cost.agent-usd` | lower | Agent spend, from `spend.json` (see below) |

Agent spend is the one number no script here can read: model usage lives in the Claude console, not in GitHub. Record it by hand in `docs/scorecard/spend.json` as `[{ "date": "2026-12-14", "usd": 42.1, "note": "week 50" }]`; until then `cost.agent-usd` stays empty rather than showing a guess.

## How to use it

1. Every change meant to improve how we build (a new guard, test technique, type, skill or rule) says in its PR which metrics it should move and in which direction.
2. After it has been live for a window, take a snapshot and run `pnpm scorecard compare`. Keep what moved the right way; question what did not.
3. A metric that a change adds (mutation score, property-test count, eval pass rate) joins `METRICS` in `tools/scorecard/scorecard.ts` in the same PR, with a test.

## Limits

- With few merges a window, medians swing: read trends over several snapshots, not one.
- Run minutes are wall time from start to last update, not billed minutes.
- `review:changes` comes from label events, so a PR reviewed before the label existed counts as never sent back.

## Baseline (2026-12-14, last 30 days)

The first snapshot is [`2026-12-14.json`](2026-12-14.json). What it says: one PR merged into develop in 30 days while ten waited a median 24 days; four in ten CI runs failed; four in ten PRs opened or merged in the window were sent back by review. Delivery speed and first-pass quality are where the room is.
