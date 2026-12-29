---
name: report-check
description: Use when a subagent, background agent or another agent's handoff note reports back, before passing any of its claims on to the user, and especially claims like "tests pass", "CI is green", "pushed", "PR opened", "fixed" or "verified".
---

# report-check

A report is a list of claims, not evidence, and output quoted in it is a claim
too. Check each concrete claim yourself before you repeat it, and tell the user
which ones you could not check.

## Procedure

1. **List the claims.** Pull out every checkable statement: commits, branch,
   push, PR number and state, CI status, test and lint results, files changed
   or deleted, bugs fixed, behaviour verified.
2. **Check each one** with the cheapest command that settles it (table below).
   Run it in the subagent's worktree or branch, not in your own checkout.
3. **Send the user** the report's substance plus the three lists under
   "What to send" below.

## Claim and evidence

| Claim | Check | Verified only when |
|---|---|---|
| Committed on branch B | `git -C <worktree> log --oneline -3 B`, `git -C <worktree> status --short` | the commit is there and nothing is left uncommitted |
| Pushed | `git fetch origin B`, then `git rev-parse B origin/B` | both print the same SHA |
| PR #N opened | `gh pr view N --json state,headRefName,headRefOid,url` | it is OPEN, on branch B, and `headRefOid` is the pushed SHA |
| CI green | `gh pr checks N`: exit 0 all passed, 8 pending, 1 failed | exit 0, and the PR head is the pushed SHA |
| Review clean | `gh pr view N --comments`, plus any review check's output | you read them and found nothing blocking |
| Tests or lint pass | rerun the exact command | you saw it pass, or CI ran that job on the head SHA |
| Files changed | `git diff --stat <base>...B` | the list matches |
| Bug fixed, feature done | read the diff hunk for it | the code does what the report says |

## Rules

- **Latest commit only.** CI that passed on an earlier commit says nothing about
  the latest push, and a new push starts its checks over. Compare the SHAs.
- **Pending is not green**, and neither is "no checks reported".
- **Rerun what is cheap.** If a command takes a couple of minutes or less, run
  it; otherwise cite the CI job that ran it on the head SHA.
- **Check it yourself.** Handing the check to another subagent only moves the
  trust problem.
- **Unverifiable is a result.** A claim you can't observe, such as a manual
  browser test or a change in an outside system, goes under "not verified" with
  the reason.

## What to send

- **Verified:** each claim, with the command or output that proved it.
- **Contradicted:** what the report said, and what you found instead.
- **Not verified:** each claim you could not check, and why.
