#!/bin/bash
# Sandbox test for the worktree-clean skill's script. Builds a throwaway repo
# and a bare "origin" under $TMPDIR, with a stub gh, then checks what `list`
# reports and what `remove` refuses or removes. Touches no real repo.
# Usage: bash tests/worktree_clean_test.sh
set -u

REPO="$(cd "$(dirname "$0")/.." && pwd -P)"
WC="${REPO}/skills/worktree-clean/scripts/worktree-clean.sh"
SB="$(mktemp -d "${TMPDIR:-/tmp}/worktree-clean-test.XXXXXX")" || exit 1
SB="$(cd "${SB:?}" && pwd -P)" || exit 1
case "${SB}" in */worktree-clean-test.??????) ;; *) echo "bad sandbox: ${SB}" >&2 && exit 1 ;; esac
trap 'rm -rf "${SB:?}"' EXIT
FAILS=0
PASSES=0

check() { # label command...
  local label="$1"
  shift
  if "$@"; then PASSES=$((PASSES + 1)); else
    echo "  FAIL: ${label}"
    FAILS=$((FAILS + 1))
  fi
}

# Git and gh see only the sandbox: no repo variables such as GIT_DIR (git sets
# them for hooks), no user config, a fixed identity, and a stub gh that answers
# `gh pr list --jq EXPR` by running EXPR over ${GH_JSON}.
# shellcheck disable=SC2046 # one variable name per word
unset $(git rev-parse --local-env-vars) CDPATH XDG_CONFIG_HOME
export GIT_CEILING_DIRECTORIES="${SB}"
export HOME="${SB}/home" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 \
  GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.com \
  GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.com
mkdir -p "${HOME}" "${SB}/bin"
cat >"${SB}/bin/gh" <<'EOF'
#!/bin/bash
[ "${GH_FAIL:-0}" = 1 ] && echo "stub gh: no GitHub remote" >&2 && exit 1
[ "$1 $2" = "pr list" ] || { echo "stub gh: unexpected: gh $*" >&2; exit 1; }
expr=.
while [ $# -gt 0 ]; do [ "$1" = --jq ] && expr="$2"; shift; done
jq -r "${expr}" "${GH_JSON}"
EOF
chmod +x "${SB}/bin/gh"
export PATH="${SB}/bin:${PATH}" GH_JSON="${SB}/prs.json"

NOW="$(date +%s)"
commit() { # dir file [days-ago]: commit a new file
  local when="$((NOW - ${3:-0} * 86400)) +0000"
  echo "$2" >"$1/$2" && git -C "$1" add "$2" &&
    GIT_AUTHOR_DATE="${when}" GIT_COMMITTER_DATE="${when}" git -C "$1" commit -q -m "$2"
}
push() { git -C "$1" push -q "${@:2}" 2>/dev/null; }

git init -q --bare -b main "${SB}/origin.git"
git init -q -b main "${SB}/repo"
R="${SB}/repo"
cd "${R}" || exit 1
git remote add origin "${SB}/origin.git"
git config status.showUntrackedFiles no
echo ".claude/worktrees/" >.gitignore # as the global git/ignore does
commit . README && git add .gitignore && git commit -q -m ignore
push . -u origin main && git remote set-head origin main

# Merged through a merge commit.
git worktree add -q .claude/worktrees/merged -b feat-merged
commit .claude/worktrees/merged merged.txt
git merge -q --no-ff -m "merge feat-merged" feat-merged
# Pushed, squash-merged as PR #5, remote branch deleted.
git worktree add -q .claude/worktrees/squashed -b feat-squashed
commit .claude/worktrees/squashed squashed.txt
push .claude/worktrees/squashed -u origin feat-squashed
SQUASHED="$(git rev-parse feat-squashed)"
git merge -q --squash feat-squashed && git commit -q -m "feat-squashed (#5)"
push . origin --delete feat-squashed
# PR #4 merged, then one more local commit that went nowhere.
git switch -q -c feat-after-merge && commit . after1.txt && push . -u origin feat-after-merge
AFTER_PR="$(git rev-parse HEAD)"
commit . after2.txt && push . origin --delete feat-after-merge && git switch -q main
# Open PR #6, in a worktree beside the repo instead of in .claude/worktrees/.
git worktree add -q "${SB}/outside-open" -b feat-open
commit "${SB}/outside-open" open.txt && push "${SB}/outside-open" -u origin feat-open
OPEN="$(git rev-parse feat-open)"
# Closed PR #3, still pushed.
git switch -q -c feat-closed && commit . closed.txt && push . -u origin feat-closed && git switch -q main
CLOSED="$(git rev-parse feat-closed)"
# No commits of its own, but an untracked file; locked by a running agent.
git worktree add -q .claude/worktrees/dirty -b feat-dirty
echo junk >.claude/worktrees/dirty/junk.txt
git worktree add -q .claude/worktrees/locked -b feat-locked
git worktree lock --reason "agent running" .claude/worktrees/locked
# 40 days old: local only, and pushed. Recent local work.
git switch -q -c old-local && commit . old-local.txt 40 && git switch -q main
git switch -q -c old-pushed && commit . old-pushed.txt 40 && push . -u origin old-pushed && git switch -q main
git switch -q -c fresh-work && commit . fresh.txt && git switch -q main && git tag fresh-work
git worktree add -q .claude/worktrees/parent -b feat-parent
git -C .claude/worktrees/parent worktree add -q .claude/worktrees/child -b feat-child
echo work >.claude/worktrees/parent/.claude/worktrees/child/work.txt
git worktree lock .claude/worktrees/parent/.claude/worktrees/child
# Detached; folder deleted by hand; one to run the script from.
git worktree add -q --detach .claude/worktrees/det
git worktree add -q .claude/worktrees/gonedir -b feat-gonedir && rm -rf .claude/worktrees/gonedir
git worktree add -q .claude/worktrees/current -b feat-current
push . origin main

# gh lists newest first. The fork's fresh-work PR must not count.
cat >"${GH_JSON}" <<EOF
[
  {"headRefName": "feat-open", "state": "OPEN", "number": 6, "headRefOid": "${OPEN}", "isCrossRepository": false},
  {"headRefName": "feat-squashed", "state": "MERGED", "number": 5, "headRefOid": "${SQUASHED}", "isCrossRepository": false},
  {"headRefName": "feat-after-merge", "state": "MERGED", "number": 4, "headRefOid": "${AFTER_PR}", "isCrossRepository": false},
  {"headRefName": "feat-closed", "state": "CLOSED", "number": 3, "headRefOid": "${CLOSED}", "isCrossRepository": false},
  {"headRefName": "fresh-work", "state": "MERGED", "number": 2, "headRefOid": "${SQUASHED}", "isCrossRepository": true}
]
EOF

state() { git worktree list --porcelain && git for-each-ref refs/heads; }
BEFORE="$(state)"
LIST="$(bash "${WC}" list 2>&1)"
check "list exits 0" test $? -eq 0
check "list changes no worktree or branch" test "$(state)" = "${BEFORE}"
verdict() { printf '%s\n' "${LIST}" | awk -v b="$1" '$2 == b { print $1; exit }'; }
is() { [ "$(verdict "$1")" = "$2" ]; }
line_has() { printf '%s\n' "${LIST}" | grep -E "^[a-z]+ +$1 " | grep -qF "$2"; }
check "header names the base and gh" grep -qF "base origin/main, PRs: gh," <<<"${LIST}"
check "base branch kept" is main keep
check "merge-committed branch: remove" is feat-merged remove
check "squash-merged PR branch: remove" is feat-squashed remove
check "squash-merged shows its PR" line_has feat-squashed "#5 merged"
check "commits after the merged PR: force" is feat-after-merge force
check "commits after the merged PR: says so" line_has feat-after-merge "commits after PR #4"
check "open PR kept" is feat-open keep
check "open PR worktree flagged outside" line_has feat-open "outside .claude/worktrees"
check "outside worktrees get a move hint" grep -qF "git worktree move <path> ${R}/.claude/worktrees/<name>" <<<"${LIST}"
check "closed PR, still pushed: remove" is feat-closed remove
check "dirty worktree: force" is feat-dirty force
check "dirty worktree: says so" line_has feat-dirty "uncommitted changes"
check "locked worktree kept" is feat-locked keep
check "stale local-only branch: force" is old-local force
check "stale pushed branch: remove" is old-pushed remove
check "recent local work kept" is fresh-work keep
check "a fork's PR with the same branch name is ignored" line_has fresh-work "active"
check "worktree with its folder deleted: remove" is feat-gonedir remove
check "a worktree holding another worktree is kept" line_has feat-parent "holds worktree .claude/worktrees/parent/.claude/worktrees/child"
check "a branch sharing a tag's name keeps its name" line_has fresh-work "active"
check "detached worktree on merged commits: remove" \
  test "$(printf '%s\n' "${LIST}" | awk '$3 == ".claude/worktrees/det" { print $1 }')" = remove

NOGH="$(GH_FAIL=1 bash "${WC}" list --no-fetch 2>&1)"
check "without gh, the header says so" grep -qF "PRs: gh failed" <<<"${NOGH}"
check "without gh, a squash-merged branch needs --force" \
  test "$(printf '%s\n' "${NOGH}" | awk '$2 == "feat-squashed" { print $1 }')" = force
if [ -x /bin/bash ] && /bin/bash -c '[ "${BASH_VERSINFO[0]}" -lt 4 ]'; then
  check "macOS /bin/bash 3.2 prints the same list" test "$(/bin/bash "${WC}" list --no-fetch 2>&1)" = "${LIST}"
fi
# shellcheck disable=SC2016 # the inner shell expands it
check "list works without HOME" sh -c 'env -u HOME bash "$1" list --no-fetch >/dev/null 2>&1' _ "${WC}"
check "list rejects arguments" test "$(bash "${WC}" list feat-merged >/dev/null 2>&1; echo $?)" = 2

has_branch() { git show-ref --verify --quiet "refs/heads/$1"; }
no_branches() { for b in "$@"; do ! has_branch "${b}" || return 1; done; }
OUT="$(bash "${WC}" remove main feat-open feat-locked feat-dirty feat-after-merge no-such-branch 2>&1)"
check "remove exits 1 when it keeps anything" test $? -eq 1
says() { grep -qF "$1" <<<"${OUT}"; }
check "remove refuses the base branch" says "main: kept (base branch)"
check "remove refuses an open PR" says "feat-open: kept (open PR #6)"
check "remove refuses a locked worktree" says "feat-locked: kept (locked (in use))"
check "remove refuses a dirty worktree" says "feat-dirty: kept (uncommitted changes, merged); add --force"
check "remove refuses commits after the PR" says "feat-after-merge: kept (commits after PR #4"
check "remove refuses what isn't a branch or worktree" says "no-such-branch: not a local branch or a worktree"
check "...and removes none of them" test -f .claude/worktrees/dirty/junk.txt -a -d .claude/worktrees/locked
mkdir noentry && chmod 000 noentry
BRANCHES="$(git for-each-ref refs/heads)"
OUT="$(bash "${WC}" remove --force noentry feat-parent .claude/worktrees/parent 2>&1)"
chmod 755 noentry && rmdir noentry
check "a path it can't resolve is refused" says "noentry: cannot resolve that path"
check "...and deletes no branch" test "$(git for-each-ref refs/heads)" = "${BRANCHES}"
check "even --force keeps a worktree holding another" test "$(grep -c 'kept (holds worktree' <<<"${OUT}")" = 2
check "...and the inner worktree's work" test -f .claude/worktrees/parent/.claude/worktrees/child/work.txt
OUT="$(bash "${WC}" remove --base feat-closed main 2>&1)"
check "--base doesn't unprotect the default branch" says "main: kept (default branch)"
OUT="$(cd .claude/worktrees/current && bash "${WC}" remove feat-current .claude/worktrees/current 2>&1)"
check "remove refuses the worktree it runs in, by branch and by path" \
  test "$(grep -c 'kept (you are in it)' <<<"${OUT}")" = 2
check "--force removes a dirty worktree and its branch" bash "${WC}" remove --force feat-dirty
check "...folder and branch gone" sh -c '[ ! -e .claude/worktrees/dirty ] && ! git show-ref --quiet --verify refs/heads/feat-dirty'
check "remove takes several items, --force after them too" \
  bash "${WC}" remove feat-merged feat-squashed old-pushed feat-after-merge --force
check "...folders gone" test ! -e .claude/worktrees/merged -a ! -e .claude/worktrees/squashed
check "...branches gone" no_branches feat-merged feat-squashed old-pushed feat-after-merge
check "worktree paths remove detached, folder-deleted and branch worktrees" \
  bash "${WC}" remove .claude/worktrees/det .claude/worktrees/gonedir .claude/worktrees/current
check "...no worktree entries left" sh -c '! git worktree list | grep -qE "/(det|gonedir|current) "'
check "...a worktree path keeps the branch" has_branch feat-current
check "...even when its folder was gone" has_branch feat-gonedir
check "untouched items stay" has_branch feat-open
check "...and their worktrees" test -d "${SB}/outside-open" -a -d .claude/worktrees/locked

echo "worktree_clean: ${PASSES} passed, ${FAILS} failed"
[ "${FAILS}" -eq 0 ]
