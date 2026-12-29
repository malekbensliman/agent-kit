#!/usr/bin/env bash
# worktree-clean: list a repo's git worktrees and local branches with their
# merged, gone, stale and PR state, and remove only the items named on the
# command line. The worktree-clean skill (../SKILL.md) says how agents use it.
# Bash 3.2 compatible (macOS /bin/bash): no associative arrays or mapfile.
set -u
unset CDPATH

usage() {
  cat <<'EOF'
Usage:
  worktree-clean.sh [list] [--base BRANCH] [--stale-days N] [--no-fetch]
  worktree-clean.sh remove [--force] BRANCH|WORKTREE-PATH...

list    Fetches (unless --no-fetch), then prints every worktree and local
        branch with a verdict: remove (merged, gone, stale or closed, and
        nothing would be lost), force (the same, but changes or commits would
        be lost) or keep. PR state comes from gh when it works.
remove  A branch name removes the branch and its worktree; a worktree path
        removes only the worktree. Refuses anything that would lose changes
        or commits unless --force (which covers every item in the call).
        Always refuses the base and default branches, the main or current
        checkout, a worktree holding another worktree, a branch with an open
        PR, and locked worktrees.
EOF
}

die() {
  printf 'worktree-clean: %s\n' "$*" >&2
  exit 2
}
# Field separator: git forbids it in ref names, and as it isn't whitespace,
# `read` keeps empty fields.
US=$'\x1f'
NL=$'\n'

cmd=list
case "${1:-}" in
list | remove)
  cmd="$1"
  shift
  ;;
esac
BASE="" STALE_DAYS=30 FETCH=1 FORCE=0 ITEMS=""
while [ $# -gt 0 ]; do
  case "$1" in
  --base)
    [ $# -ge 2 ] || die "--base needs a branch name"
    BASE="$2"
    shift 2
    ;;
  --stale-days)
    [ $# -ge 2 ] || die "--stale-days needs a number"
    STALE_DAYS="$2"
    shift 2
    ;;
  --no-fetch) FETCH=0 && shift ;;
  --force) FORCE=1 && shift ;;
  -h | --help) usage && exit 0 ;;
  -*) die "unknown option: $1 (see --help)" ;;
  *)
    ITEMS="${ITEMS}$1${NL}"
    shift
    ;;
  esac
done
case "${STALE_DAYS}" in '' | *[!0-9]*) die "--stale-days needs a whole number of days" ;; esac
[ "${cmd}" = list ] && [ -n "${ITEMS}" ] && die "list takes no arguments (did you mean remove?)"
[ "${cmd}" = remove ] && [ -z "${ITEMS}" ] && die "remove needs at least one branch or worktree path"

git rev-parse --git-dir >/dev/null 2>&1 || die "not inside a git repository"
NOW="$(date +%s)"
CUR="$(git rev-parse --show-toplevel 2>/dev/null)" && CUR="$(cd "${CUR}" && pwd -P)"

FETCH_NOTE=""
if [ "${cmd}" = list ] && [ "${FETCH}" = 1 ] && [ -n "$(git remote)" ]; then
  git fetch --all --prune --quiet </dev/null 2>/dev/null ||
    FETCH_NOTE="fetch failed, so gone and merged may be out of date"
fi

DEFAULT="$(git symbolic-ref --quiet refs/remotes/origin/HEAD 2>/dev/null)"
DEFAULT="${DEFAULT#refs/remotes/origin/}"
[ -n "${BASE}" ] || BASE="${DEFAULT}"
if [ -z "${BASE}" ]; then
  for b in main master trunk; do
    git show-ref --verify --quiet "refs/heads/${b}" && BASE="${b}" && break
  done
fi
[ -n "${BASE}" ] || die "can't tell the base branch; pass --base BRANCH"
if git show-ref --verify --quiet "refs/remotes/origin/${BASE}"; then
  BASE_REF="refs/remotes/origin/${BASE}"
elif git show-ref --verify --quiet "refs/heads/${BASE}"; then
  BASE_REF="refs/heads/${BASE}"
else
  die "base branch ${BASE} is neither a local branch nor on origin"
fi

# PR lines: P US branch US state US number US head-oid, newest first (gh's order).
PRS="" PR_SOURCE="no gh"
if command -v gh >/dev/null 2>&1; then
  if PRS="$(gh pr list --state all --limit 300 \
    --json headRefName,state,number,headRefOid,isCrossRepository \
    --jq '.[] | select(.isCrossRepository | not)
          | ["P", .headRefName, .state, (.number | tostring), .headRefOid] | join("\u001f")' \
    </dev/null 2>/dev/null)"; then
    PR_SOURCE="gh"
  else
    PRS="" PR_SOURCE="gh failed (not GitHub, not signed in, or offline)"
  fi
fi

# ROOT is the main checkout. ROWS has one line per local branch, then one per
# worktree on no branch: branch US sha US upstream US track US commit-date US
# worktree US worktree-flags US pr-state US pr-number US pr-head US merged.
# Flags are detached, locked and prunable; a branch's PR is its open one, else
# its newest; merged is 1 or 0 for a branch (empty for a worktree alone).
load_rows() {
  local out porcelain
  porcelain="$(git worktree list --porcelain)"
  WT_PATHS="$(printf '%s\n' "${porcelain}" | sed -n 's/^worktree //p')"
  out="$({
    printf '%s\n' "${porcelain}"
    [ -z "${PRS}" ] || printf '%s\n' "${PRS}"
    git for-each-ref refs/heads --format="B${US}%(refname:lstrip=2)${US}%(objectname)${US}%(upstream)${US}%(upstream:track)${US}%(committerdate:unix)"
    git for-each-ref refs/heads --merged "${BASE_REF}" --format="M${US}%(refname:lstrip=2)"
  } | awk -v us="${US}" '
    function flush() {
      if (path == "") return
      if (root == "") root = path
      if (branch != "") { wt[branch] = path; wf[branch] = flags }
      else if (flags !~ /bare/) detached[++nd] = us head us us us us path us flags us us us us
      path = ""
    }
    BEGIN { FS = us }
    $1 == "P" { if (!($2 in pr) || ($3 == "OPEN" && !isopen[$2])) { pr[$2] = $3 us $4 us $5; if ($3 == "OPEN") isopen[$2] = 1 }; next }
    $1 == "B" { branches[++nb] = $0; next }
    $1 == "M" { merged[$2] = 1; next }
    /^worktree / { flush(); path = substr($0, 10); branch = ""; head = ""; flags = ""; next }
    /^HEAD /     { head = substr($0, 6); next }
    /^branch /   { branch = substr($0, 8); sub(/^refs\/heads\//, "", branch); next }
    /^(detached|bare|locked|prunable)/ { split($0, w, " "); flags = flags w[1] ","; next }
    END {
      flush()
      print root
      for (i = 1; i <= nb; i++) {
        split(branches[i], f, us)
        n = f[2]
        print n us f[3] us f[4] us f[5] us f[6] us wt[n] us wf[n] us ((n in pr) ? pr[n] : us us) us ((n in merged) ? 1 : 0)
      }
      for (i = 1; i <= nd; i++) print detached[i]
    }')"
  ROOT="${out%%"${NL}"*}"
  ROWS="${out#*"${NL}"}"
  [ "${ROWS}" != "${out}" ] || ROWS=""
}
load_rows

is_ancestor() { git merge-base --is-ancestor "$1" "$2" 2>/dev/null; }
contained_elsewhere() { # sha [branch]: does any other branch or remote ref have it?
  local refs r
  refs="$(git for-each-ref --contains "$1" --format='%(refname)' refs/heads refs/remotes 2>/dev/null)"
  while IFS= read -r r; do
    [ -z "${r}" ] || [ "${r}" = "refs/heads/${2:-}" ] || return 0
  done <<<"${refs}"
  return 1
}
is_dirty() { # worktree path; a status that fails counts as dirty
  local out
  out="$(git -C "$1" status --porcelain --untracked-files=normal --ignore-submodules=none 2>/dev/null)" || return 0
  [ -n "${out}" ]
}
note() { NOTES="${NOTES:+${NOTES}, }$1"; }

# classify ROW-FIELDS... (as in ROWS). Sets V (remove|force|keep), PROTECT (why
# it must stay), SAFE (1 when nothing would be lost), AGE, PRCOL and NOTES. An
# empty branch means the worktree alone.
classify() {
  local b="$1" sha="$2" up="$3" track="$4" cdate="$5" wt="$6" flags="$7" state="$8" num="$9" oid="${10}" merged="${11}"
  local candidate=0 open=0 kept=0 age p
  V="" PROTECT="" SAFE=1 NOTES="" PRCOL="-"
  if [ -z "${cdate}" ]; then cdate="$(git log -1 --format=%ct "${sha}" 2>/dev/null)" || cdate="${NOW}"; fi
  age=$(((NOW - cdate) / 86400))
  AGE="${age}d"
  if [ -n "${b}" ] && [ "${b}" = "${BASE}" ]; then
    PROTECT="base branch"
  elif [ -n "${b}" ] && [ "${b}" = "${DEFAULT}" ]; then
    PROTECT="default branch"
  fi
  if [ -n "${wt}" ]; then
    if [ "${wt}" = "${ROOT}" ]; then
      PROTECT="${PROTECT:-main checkout}"
    fi
    case "${CUR}/" in "${wt}/"*) PROTECT="${PROTECT:-you are in it}" ;; esac
    case ",${flags}" in *,locked,*) PROTECT="${PROTECT:-locked (in use)}" ;; esac
    while IFS= read -r p; do # removing the folder would delete that worktree too
      case "${p}" in "${wt}/"*) shown "${p}" && PROTECT="${PROTECT:-holds worktree ${SHOWN}}" && break ;; esac
    done <<<"${WT_PATHS}"
  fi
  case "${state}" in
  OPEN) PRCOL="#${num} open" open=1 PROTECT="${PROTECT:-open PR #${num}}" ;;
  MERGED)
    PRCOL="#${num} merged" candidate=1
    if [ "${sha}" = "${oid}" ] || is_ancestor "${sha}" "${oid}"; then
      kept=1
    else
      note "commits after PR #${num}"
    fi
    ;;
  CLOSED) PRCOL="#${num} closed" candidate=1 ;;
  esac
  if [ -n "${PROTECT}" ]; then
    V=keep NOTES="${PROTECT}"
    return 0
  fi
  case ",${flags}" in
  *,prunable,*) note "folder missing" && candidate=1 ;;
  *) if [ -n "${wt}" ] && is_dirty "${wt}"; then note "uncommitted changes" && SAFE=0; fi ;;
  esac
  if [ -z "${merged}" ]; then is_ancestor "${sha}" "${BASE_REF}" && merged=1; fi
  if [ "${merged}" = 1 ]; then note "merged" && candidate=1 kept=1; fi
  if [ "${track}" = "[gone]" ]; then note "remote branch deleted" && candidate=1; fi
  # Its upstream has every commit unless it is ahead (or gone).
  if [ -n "${up}" ]; then case "${track}" in "" | "[behind "*) kept=1 ;; esac; fi
  if [ "${kept}" = 0 ] && ! contained_elsewhere "${sha}" "${b}"; then
    if [ -n "${b}" ]; then note "commits only here"; else note "commits on no branch"; fi
    SAFE=0
  fi
  if [ "${candidate}" = 0 ] && [ "${open}" = 0 ] && [ "${age}" -ge "${STALE_DAYS}" ]; then
    note "stale" && candidate=1
  fi
  if [ "${candidate}" = 1 ] && [ "${SAFE}" = 1 ]; then
    V=remove
  elif [ "${candidate}" = 1 ]; then
    V=force
  else
    V=keep NOTES="active${NOTES:+, ${NOTES}}"
  fi
}

shown() { # path -> SHOWN, relative to the repo or ~ where it can be
  # shellcheck disable=SC2088 # the ~ is a literal, for display only
  case "$1" in
  "") SHOWN="-" ;;
  "${ROOT}") SHOWN="(main checkout)" ;;
  "${ROOT}"/*) SHOWN="${1#"${ROOT}"/}" ;;
  "${HOME:-/nonexistent}"/*) SHOWN="~/${1#"${HOME:-}"/}" ;;
  *) SHOWN="$1" ;;
  esac
}
outside() { # worktree path: not the main checkout and not in .claude/worktrees/
  [ -n "$1" ] && [ "$1" != "${ROOT}" ] && case "$1/" in "${ROOT}/.claude/worktrees/"*) false ;; *) true ;; esac
}

cmd_list() {
  local table="" rank b sha up track cdate wt flags state num oid merged n_remove=0 n_force=0 n_out=0
  while IFS="${US}" read -r b sha up track cdate wt flags state num oid merged; do
    [ -n "${sha}" ] || continue
    classify "${b}" "${sha}" "${up}" "${track}" "${cdate}" "${wt}" "${flags}" "${state}" "${num}" "${oid}" "${merged}"
    case "${V}" in
    remove) rank=1 n_remove=$((n_remove + 1)) ;;
    force) rank=2 n_force=$((n_force + 1)) ;;
    *) rank=3 ;;
    esac
    if outside "${wt}"; then NOTES="${NOTES}, outside .claude/worktrees" n_out=$((n_out + 1)); fi
    shown "${wt}"
    table="${table}${rank}${US}${V}${US}${b:-(detached)}${US}${SHOWN}${US}${AGE}${US}${PRCOL}${US}${NOTES}${NL}"
  done <<<"${ROWS}"

  printf 'worktree-clean: %s\n' "${ROOT}"
  printf 'base %s, PRs: %s, stale after %s days\n' "${BASE_REF#refs/*/}" "${PR_SOURCE}" "${STALE_DAYS}"
  [ -z "${FETCH_NOTE}" ] || printf 'note: %s\n' "${FETCH_NOTE}"
  echo
  { printf '0%sVERDICT%sBRANCH%sWORKTREE%sAGE%sPR%sNOTES\n' "${US}" "${US}" "${US}" "${US}" "${US}" "${US}" &&
    printf '%s' "${table}" | sort -t "${US}" -k1,1n -k3,3; } |
    awk -F "${US}" '
      { for (i = 2; i <= NF; i++) { c[NR, i] = $i; if (length($i) > w[i]) w[i] = length($i) }
        if (NF > n) n = NF }
      END { for (r = 1; r <= NR; r++) { line = ""
              for (i = 2; i <= n; i++) line = line sprintf(i < n ? "%-" (w[i] + 2) "s" : "%s", c[r, i])
              print line } }'
  echo
  printf '%s to remove, %s need --force (changes or commits would be lost).\n' "${n_remove}" "${n_force}"
  echo "Remove: worktree-clean.sh remove [--force] BRANCH|WORKTREE-PATH..."
  echo "  (a branch takes its worktree with it; a worktree path keeps the branch)"
  if [ "${n_out}" -gt 0 ]; then
    printf '%s outside %s/.claude/worktrees/; move one with:\n' "${n_out}" "${ROOT}"
    printf '  git worktree move <path> %s/.claude/worktrees/<name>\n' "${ROOT}"
  fi
}

canon_path() { # worktree path as typed (maybe relative, maybe missing) -> real path
  local p="$1"
  case "${p}" in /*) ;; *) [ -e "${p}" ] || [ -e "$(dirname "${p}")" ] || p="${ROOT}/${p}" ;; esac
  if [ -d "${p}" ]; then
    (cd "${p}" && pwd -P)
  elif [ -d "$(dirname "${p}")" ]; then
    local d
    d="$(cd "$(dirname "${p}")" && pwd -P)" || return 1
    printf '%s/%s\n' "${d}" "$(basename "${p}")"
  else
    printf '%s\n' "${p}"
  fi
}

remove_item() {
  local item="$1" row="" path="" b sha up track cdate wt flags state num oid merged
  while IFS= read -r row; do # a branch first, then a worktree path
    case "${row}" in "${item}${US}"*) break ;; esac
    row=""
  done <<<"${ROWS}"
  if [ -z "${row}" ]; then
    if ! path="$(canon_path "${item}")" || [ -z "${path}" ]; then
      printf '%s: cannot resolve that path\n' "${item}" >&2
      return 1
    fi
    while IFS= read -r row; do
      IFS="${US}" read -r b sha up track cdate wt flags state num oid merged <<<"${row}"
      [ -n "${wt}" ] && [ "${wt}" = "${path}" ] && break
      row=""
    done <<<"${ROWS}"
  fi
  if [ -z "${row}" ]; then
    printf '%s: not a local branch or a worktree of this repo\n' "${item}" >&2
    return 1
  fi
  IFS="${US}" read -r b sha up track cdate wt flags state num oid merged <<<"${row}"
  if [ -n "${path}" ]; then # the worktree alone: its branch (and PR) stay
    classify "" "${sha}" "" "" "" "${wt}" "${flags}" "" "" "" ""
    b=""
  else
    classify "${b}" "${sha}" "${up}" "${track}" "${cdate}" "${wt}" "${flags}" "${state}" "${num}" "${oid}" "${merged}"
  fi
  if [ -n "${PROTECT}" ]; then
    printf '%s: kept (%s)\n' "${item}" "${PROTECT}" >&2
    return 1
  fi
  if [ "${SAFE}" != 1 ] && [ "${FORCE}" != 1 ]; then
    printf '%s: kept (%s); add --force to remove it anyway\n' "${item}" "${NOTES}" >&2
    return 1
  fi
  if [ -n "${wt}" ]; then
    shown "${wt}"
    if [ "${FORCE}" = 1 ]; then
      git worktree remove --force "${wt}" || return 1
    else
      git worktree remove "${wt}" || return 1
    fi
    printf 'Removed worktree %s\n' "${SHOWN}"
  fi
  [ -z "${b}" ] || git branch -D "${b}" || return 1
  load_rows
}

cmd_remove() {
  local item status=0
  [ "${PR_SOURCE}" = gh ] || printf 'note: PR state unknown (%s), so open PRs are not protected\n' "${PR_SOURCE}" >&2
  while IFS= read -r item <&3; do
    [ -n "${item}" ] || continue
    remove_item "${item}" </dev/null || status=1
  done 3<<EOF
${ITEMS}
EOF
  return "${status}"
}

if [ "${cmd}" = list ]; then cmd_list; else cmd_remove; fi
