#!/bin/bash
# The environment your terminal has in a folder, for a Claude Code session's
# Bash commands, and a record of it for the cockpit. It needs mise: without it,
# this does nothing and says nothing.
#
# A session keeps the environment of whatever launched it (a tab that sat in
# another repo, agent view, the Desktop app), and mise updates only interactive
# shells as they `cd`. So a session can carry another repo's GCP project or
# DATABASE_URL into this one. This runs mise's own shell hook instead, as your
# prompt does after a `cd`: it drops what the launching folder's mise config
# set and applies this folder's.
#
#   folder-env.sh install          SessionStart hook: Claude Code then runs the
#                                  line it writes before every Bash command, in
#                                  that command's folder. The line holds no
#                                  values, so no secret is written to disk.
#   folder-env.sh print [bash|zsh] the shell code that line evaluates
#   folder-env.sh observe <record> write the targets this shell holds now
#
# The line also runs `observe`, so each command's own shell records what it
# started with, in <state>/folder-env/sessions/<id> (see STATE_DIR below):
# one NAME=value line per target, DB_HOST= and DIR=. `parseRecord` in
# hooks/model.ts reads it.
#
# Another copy of this script may run in the same session. They share the
# line's guards, so mise still runs once for each command.
set -u

# What the cockpit shows. These are dropped even when mise did not set them, so
# a folder that sets none, or whose mise config is refused, gets no project at
# all rather than the launching folder's.
TARGETS="CLOUDSDK_ACTIVE_CONFIG_NAME CLOUDSDK_CORE_ACCOUNT CLOUDSDK_CORE_PROJECT GOOGLE_CLOUD_PROJECT GCLOUD_PROJECT FIREBASE_PROJECT AWS_PROFILE AWS_REGION AWS_DEFAULT_REGION DATABASE_URL"
# One record per session, holding names and hosts only: never a secret. It goes
# under $XDG_STATE_HOME when that is an absolute path (XDG says to ignore a
# relative one), else ~/.local/state; with neither, no record is kept.
case "${XDG_STATE_HOME:-}" in
/*) STATE_DIR="${XDG_STATE_HOME}/folder-env" ;;
*) STATE_DIR="${HOME:+${HOME}/.local/state/folder-env}" ;;
esac
# Letters by name: bash 3.2 reads A-Z by the locale, which lets é or Ａ through.
NAME_CHARS='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'

print_env() {
  local shell="${1:-bash}" out
  # Without mise nothing would put these back, so they are left as they are.
  command -v mise >/dev/null 2>&1 || return 0
  [ "${shell}" = "zsh" ] || shell=bash
  echo "unset ${TARGETS}"
  # Drop them here as well, so mise prints every value this folder sets, even
  # one equal to what the launching folder left behind.
  # shellcheck disable=SC2086 # the list is split on purpose
  unset ${TARGETS}
  # -f skips mise's early exit when the folder looks unchanged. An untrusted
  # config is skipped; a broken one fails, and then no folder's config loads,
  # which still drops what the launching folder's set. mise also runs a
  # config's [hooks] here, so a trusted repo that adds one runs it before every
  # command.
  if out="$(mise hook-env -f -q -s "${shell}" 2>/dev/null)"; then
    printf '%s\n' "${out}"
  else
    mise hook-env -f -q -s "${shell}" -C / 2>/dev/null || true
  fi
}

# The host of a connection URL and nothing else, or nothing where the URL could
# mean another: the gate judges a command by this host. The user part runs to
# the last @ before the path, so a password with an unescaped @ can't leak.
db_host() {
  local re='^[A-Za-z][A-Za-z0-9+.-]*://([^/?#]*@)?(\[[^]]*\]|[^:/?#]*)' host="" rest
  # Settings that name a host of their own, or a name spelled with escapes.
  local other='[?&](host|hostaddr|service|[^=&]*socket|[^=&]*%[^=&]*)='
  if [[ "$1" =~ ${re} ]]; then
    host="${BASH_REMATCH[2]}"
    host="${host#[}"
    host="${host%]}"
    rest="${1:${#BASH_REMATCH[0]}}"
    # An @ further on: the password held a / ? or #, and this is a piece of it.
    case "${rest}" in *@*) host="" ;; esac
    # A list of hosts, each with its port.
    case "${rest%%[/?#]*}" in *,*) host="" ;; esac
    [[ "${rest}" =~ ${other} ]] && host=""
  fi
  case "${host}" in *[!${NAME_CHARS}._:-]*) host="" ;; esac
  printf '%s' "${host}"
}

# Write the targets this process holds, as the shell that ran it holds them:
# names and values, the database URL as its host alone, and the folder. A
# record lands whole (written aside, then moved), is left alone when nothing
# changed, and stays silent on failure.
observe() {
  local file="$1" v out="" host="" old=""
  [ -n "${file}" ] || return 0
  # Literal names: the evaluated environment could set any variable, a list
  # of names held in one included. A value or folder holding a control
  # character (newline, CR, ESC) is left out: it could forge a line, or draw on
  # the terminal of whatever shows the record.
  for v in CLOUDSDK_ACTIVE_CONFIG_NAME CLOUDSDK_CORE_ACCOUNT CLOUDSDK_CORE_PROJECT GOOGLE_CLOUD_PROJECT GCLOUD_PROJECT FIREBASE_PROJECT AWS_PROFILE AWS_REGION AWS_DEFAULT_REGION; do
    case "${!v:-}" in '' | *[[:cntrl:]]*) continue ;; esac
    out="${out}${v}=${!v}"$'\n'
  done
  [ -z "${DATABASE_URL:-}" ] || host="$(db_host "${DATABASE_URL}")"
  [ -z "${host}" ] || out="${out}DB_HOST=${host}"$'\n'
  case "${PWD}" in *[[:cntrl:]]*) ;; *) out="${out}DIR=${PWD}"$'\n' ;; esac
  { IFS= read -r -d '' old <"${file}"; } 2>/dev/null || true
  [ "${old}" != "${out}" ] || return 0
  { printf '%s' "${out}" >"${file}.$$" && mv -f "${file}.$$" "${file}"; } 2>/dev/null || rm -f "${file}.$$" 2>/dev/null
  return 0
}

# A word in single quotes, which bash and zsh read the same under any options
# (bash's %q leaves a # inside a word bare: a pattern to zsh's extendedglob).
sq() {
  local q="'\\''"
  printf "'%s'" "${1//\'/${q}}"
}

# A path for the line to call that outlasts this session. An installed plugin's
# folder is named after its commit, so an update moves it, and the old one is
# cleaned up at some point: a copy in the state folder stays. It is moved into
# place whole, so a command never runs half a script.
stable_copy() {
  local self="$1" copy="${STATE_DIR}/folder-env.sh"
  if ! cmp -s "${self}" "${copy}" || [ ! -x "${copy}" ]; then
    if ! { cp "${self}" "${copy}.$$" && chmod 700 "${copy}.$$" && mv -f "${copy}.$$" "${copy}"; } 2>/dev/null; then
      rm -f "${copy}.$$" 2>/dev/null
      copy="${self}"
    fi
  fi
  printf '%s' "${copy}"
}

install_hook() {
  [ -n "${CLAUDE_ENV_FILE:-}" ] || return 0
  command -v mise >/dev/null 2>&1 || return 0
  local script="${BASH_SOURCE[0]}" input="" id="" file="" record="" s f
  # The hook's input names the session; a terminal on stdin means none came.
  # A quote inside a JSON string is escaped, so this finds only the real key.
  local re='"session_id"[[:space:]]*:[[:space:]]*"([^"]*)"'
  [ -t 0 ] || input="$(cat)"
  [[ "${input}" =~ ${re} ]] && id="${BASH_REMATCH[1]}"
  case "${id}" in '' | *[!${NAME_CHARS}_-]*) id="" ;; esac
  if [ -n "${STATE_DIR}" ] && mkdir -p "${STATE_DIR}/sessions" 2>/dev/null; then
    chmod 700 "${STATE_DIR}" "${STATE_DIR}/sessions" 2>/dev/null || true
    find "${STATE_DIR}/sessions" -type f -mtime +7 -delete 2>/dev/null || true
    script="$(stable_copy "${script}")"
    [ -z "${id}" ] || file="${STATE_DIR}/sessions/${id}"
  fi
  s="$(sq "${script}")"
  if [ -n "${file}" ]; then
    # What the first command will start with, recorded now so the cockpit has
    # a record before any command runs: the same code, from the same start.
    (eval "$(print_env bash)" && observe "${file}")
    # Keyed on its own record, so a copy for another session id, or one after
    # an older line that records nothing, still records.
    f="$(sq "${file}")"
    record=" [ \"\${__folder_env_rec:-}\" = ${f} ] || { __folder_env_rec=${f}; ${s} observe ${f} 2>/dev/null || :; };"
  fi
  # The guard keeps a second copy, from a later SessionStart, from running mise
  # twice per command. ${ZSH_VERSION:+zsh} names the shell that sources it.
  # Silent, so a script that is gone stays out of every command's output.
  # shellcheck disable=SC2016 # expanded by the shell that sources the line
  printf '[ -n "${__folder_env:-}" ] || { __folder_env=1; eval "$(%s print ${ZSH_VERSION:+zsh} 2>/dev/null)"; };%s\n' \
    "${s}" "${record}" >>"${CLAUDE_ENV_FILE}"
}

case "${1:-}" in
install) install_hook ;;
print) print_env "${2:-bash}" ;;
observe) observe "${2:-}" ;;
*)
  echo "usage: folder-env.sh install | print [bash|zsh] | observe <record>" >&2
  exit 2
  ;;
esac
