---
name: worktree-clean
description: Use when the user wants to clean up, prune or review a repo's git worktrees or local branches, such as "clean up worktrees", "delete merged branches", "which branches can go", "remove stale worktrees" or "what's left from old PRs", or when worktrees sit outside <repo>/.claude/worktrees/.
---

# worktree-clean

Lists every worktree and local branch of a repo with a verdict, then removes
only what the user confirms. The script is
`${CLAUDE_SKILL_DIR}/scripts/worktree-clean.sh`;
run it with `bash`, from anywhere inside the repo (`--help` lists the options).

## Procedure

1. Run `bash <script> list`. It fetches, asks `gh` for PR state, and prints a
   table.
2. Show the user the table as printed.
3. Ask which items to remove. Offer the `remove` rows, and name the `force`
   rows separately with what each would lose (its NOTES). Never choose for the
   user.
4. Run `bash <script> remove ITEM...` with exactly the confirmed `remove`
   rows. `--force` covers every item in its call, so give the confirmed `force`
   rows a call of their own: `bash <script> remove --force ITEM...`. `remove`
   trusts what `list` fetched, so if time has passed, run `list` again first.
5. Report what was removed. Each deleted branch prints its SHA, and
   `git branch <name> <sha>` brings it back.

## Reading the table

| Verdict | Means |
|---|---|
| `remove` | merged into the base branch, its PR merged or closed, its remote branch deleted, or stale, and removing it loses nothing |
| `force` | the same, but uncommitted changes or commits found nowhere else would be lost |
| `keep` | the base or default branch, the main or current checkout, a worktree holding another worktree, an open PR, a locked worktree (Claude Code locks the ones its agents are using), or active work |

- A branch name removes the branch and its worktree. A worktree path removes
  only the worktree and keeps the branch.
- `outside .claude/worktrees` marks a worktree that isn't in
  `<repo>/.claude/worktrees/<name>`, where Claude Code puts its own. That may be
  on purpose. Point these out, and offer the `git worktree move` line the script prints.
  A move needs the user's yes too.
- A worktree that a session just created has no commits yet, so it shows as
  `merged`. If its AGE is `0d`, ask whether a session is still using it.
- Without `gh` (not GitHub, signed out, offline) the header says
  `PRs: gh failed`: a squash-merged branch then shows as `force`, and open PRs
  are not protected.
- Removing a worktree also deletes its gitignored files, such as `.env` copies
  and build output.
