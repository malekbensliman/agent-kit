#!/usr/bin/env bash
# Every check of this repository, in one command. It prints one line for each
# check, and the output of those that fail only.
#
#   bash check.sh          all of them, about two minutes: before a merge
#   bash check.sh quick    all but the cockpit's own test suite: what CI runs
set -u
MODE="${1:-all}"
case "${MODE}" in all | quick) ;; *) echo "usage: bash check.sh [all|quick]" >&2 && exit 2 ;; esac
cd "$(dirname "$0")" || exit 1
OUT="$(mktemp -d "${TMPDIR:-/tmp}/agent-kit-check.XXXXXX")" || exit 1
trap 'rm -rf "${OUT:?}"' EXIT

check() { # name command...
  local name="$1" start="${SECONDS}"
  shift
  if "$@" >"${OUT}/${name}.log" 2>&1; then
    echo "ok    ${name} ($((SECONDS - start))s)"
  else
    echo "FAIL  ${name} ($((SECONDS - start))s)"
    mv "${OUT}/${name}.log" "${OUT}/${name}.failed"
  fi
}

PYTHON_TESTS=(uv run --no-project --python '>=3.11' python -m unittest discover -p '*_test.py' -s)

# The front page lists every skill that the plugins bring.
# shellcheck disable=SC2329 # check calls it
skills_in_readme() {
  local dir name missing=0
  for dir in plugins/*/skills/*/; do
    name="$(basename "$(dirname "$(dirname "${dir}")")"):$(basename "${dir}")"
    grep -qF "\`/${name}\`" README.md || { echo "README.md doesn't list /${name}" && missing=1; }
  done
  return "${missing}"
}

C=plugins/cockpit
check marketplace claude plugin validate . &
check skills-in-readme skills_in_readme &
check cockpit-manifest claude plugin validate "${C}" &
check cockpit-skills claude plugin validate "${C}/skills" --strict &
check shellcheck shellcheck check.sh "${C}"/hooks/env/*.sh "${C}"/skills/*/scripts/*.sh "${C}"/tests/*.sh &
check folder-env-bash bash "${C}/tests/folder-env.sh" bash &
check folder-env-zsh bash "${C}/tests/folder-env.sh" zsh &
check worktree-clean bash "${C}/tests/worktree_clean_test.sh" &
check cockpit-python "${PYTHON_TESTS[@]}" "${C}/tests" &
if [ -d "${C}/.claude-plugin/types" ] && command -v tsc >/dev/null; then
  check types tsc -p "${C}" &
else
  echo "skip  types (needs tsc, and the types that ${C}/AGENTS.md tells how to get)"
fi
wait

# Alone, after the others: some of its tests measure time.
if [ "${MODE}" = all ]; then check cockpit-tests claude plugin test "${C}"; fi

FAILED=0
for log in "${OUT}"/*.failed; do
  [ -e "${log}" ] || continue
  FAILED=1
  printf '\n== %s\n' "$(basename "${log}" .failed)"
  grep -v '^(pass)' "${log}" | tail -n 60
done
exit "${FAILED}"
