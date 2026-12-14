# Evals for agent judgment

Most mistakes here are stopped by code: types, guards, tests, CI. What is left to agent judgment (rules, skills, review) should prove that it helps. An eval is how it proves it.

## Review eval (`pnpm evals`)

The different-model code review is a merge gate (AGENTS.md, definition of done 6). This suite measures whether a review catches bugs.

Each case in `tools/evals/cases/<id>/` is a small change on a pinned base commit that looks like an ordinary commit but plants one bug the guards and type checker do not catch, plus a control that changes nothing meaningful:

| Case | Planted bug |
|---|---|
| `empty-scope-reads-all` | A member with no branches left reads every branch's entries |
| `driver-sees-revenue` | Drivers read revenue they recorded (#593) |
| `replay-ignores-version` | A retry under another command version replays instead of 409 |
| `postings-may-fall-short` | Postings below the entry amount pass the command check (§3.4) |
| `vehicle-finance-any-role` | Every role reads a vehicle's books |
| `control-rename` | Nothing: any finding is a false alarm |

A run stages each case in a throwaway worktree (which never contains the cases themselves), asks `claude -p` to review the one commit, and grades the `FINDING path:line` lines it ends with:

```bash
pnpm evals check                                          # every patch still applies (also in pnpm test)
pnpm evals run --model claude-fable-5-2 --variant skill   # review with .agents/skills/code-review/SKILL.md
pnpm evals run --model claude-fable-5-2 --variant plain   # same model, plain "review for bugs" prompt
```

It needs the `claude` CLI signed in, and spends about one review's tokens per case. Results go to `docs/evals/results/<date>-<time>-<model>-<variant>.json` (`-partial` when `--case` filters):

- **recall**: planted bugs caught / planted bugs.
- **controlsClean**: controls with no finding / controls.
- **costUsd** and **medianDurationMs**: what a review costs.

## How to use it

- Changing `code-review/SKILL.md`, the review prompt or the reviewer model: run both variants before and after, and put the numbers in the PR. A skill that does not beat `plain` on recall, at a similar false-alarm rate and cost, is a candidate for deletion.
- A bug that got past review in real life becomes a case: plant the same mistake on a recent base, describe it in `case.json`, add the patch with `git diff > change.patch`.
- Keep the cases few and sharp. Six cases give a rough signal: run each variant two or three times before trusting a difference.

No results are committed yet. The first run needs a machine where the `claude` CLI is signed in. A review that errors or does not end with FINDING lines or NO FINDINGS is graded `error`, left out of recall, and makes the run exit 1, so a broken run never reads as a clean one. The plain variant runs with the skills deleted from its worktree (hidden from `git diff`) and the Skill and sub-agent tools denied. It can still read the skill from history with `git show HEAD:<path>`; a transcript shows whether it did.
