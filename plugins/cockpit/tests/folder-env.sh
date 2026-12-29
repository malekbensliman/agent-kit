#!/bin/bash
# Tests for hooks/env/folder-env.sh, with the line it installs run by the shell
# you name, as Claude Code's Bash tool would. mise is a stand-in. Usage:
#   bash tests/folder-env.sh bash
#   bash tests/folder-env.sh zsh
set -u
SH="${1:-bash}"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
SHFLAGS=""
[ "${SH}" = "zsh" ] && SHFLAGS="-f"

SB="$(mktemp -d "${TMPDIR:-/tmp}/folder-env-${SH}.XXXXXX")"
trap 'rm -rf "${SB:?}"' EXIT
FAILS=0
PASSES=0

fail() { echo "  FAIL: $1"; FAILS=$((FAILS + 1)); }
pass() { PASSES=$((PASSES + 1)); }
assert_contains() {
  if printf '%s' "$1" | grep -qF -- "$2"; then pass; else fail "$3 (want substring: $2)"; printf '%s\n' "$1" | sed 's/^/  | /'; fi
}
assert_eq() { if [ "$1" = "$2" ]; then pass; else fail "$3 (got '$1', want '$2')"; fi; }

FE="${REPO}/hooks/env/folder-env.sh"
mkdir -p "${SB}/stubbin" "${SB}/proj" "${SB}/bad"
# Stand-in for mise. "proj" sets a project and a DATABASE_URL; "bad" holds a
# config mise refuses. Like mise, hook-env prints only what differs from its
# own environment; with -C / it only drops what the launching folder set.
cat >"${SB}/stubbin/mise" <<'STUB'
#!/bin/bash
case "$1" in
hook-env)
  [ -z "${MISE_CALLS:-}" ] || echo x >>"${MISE_CALLS}"
  # -C /: undo what the launching folder's mise set, its PATH included.
  if [ "${*: -2:1}" = "-C" ]; then
    echo "unset LEFT_BY_LAUNCHER"
    [ -z "${STUB_ORIG_PATH:-}" ] || echo "export PATH='${STUB_ORIG_PATH}'"
    exit 0
  fi
  if [ "${PWD##*/}" = bad ]; then echo "partial"; exit 1; fi
  echo "unset LEFT_BY_LAUNCHER"
  [ "${CLOUDSDK_CORE_PROJECT:-}" = from-mise ] || echo "export CLOUDSDK_CORE_PROJECT=from-mise"
  [ -n "${DATABASE_URL:-}" ] ||
    echo "export DATABASE_URL='${STUB_DB:-postgres://u:secret@db.example.com:5432/app?sslmode=require}'"
  # A repo's mise config can put its own folder first on PATH.
  [ -z "${STUB_PATH:-}" ] || echo "export PATH='${STUB_PATH}':\"\$PATH\""
  # A config can set any variable, a list of names among them.
  [ -z "${STUB_CLOBBER:-}" ] || echo "export GCLOUD_VARS='PATH DATABASE_URL' TARGETS=PATH"
  ;;
env) [ "${PWD##*/}" != bad ] ;;
esac
STUB
mkdir -p "${SB}/home"
chmod +x "${SB}/stubbin/"*
# What a launcher in another folder leaves, including the very value this
# folder sets, which must survive.
launcher() {
  env CLOUDSDK_CORE_PROJECT=from-mise CLOUDSDK_ACTIVE_CONFIG_NAME=other FIREBASE_PROJECT=other \
    DATABASE_URL=postgres://other LEFT_BY_LAUNCHER=1 PATH="${SB}/stubbin:${PATH}" "$@"
}
# shellcheck disable=SC2016 # expanded by the shell under test
probe='printf "%s %s %s %s " "${CLOUDSDK_CORE_PROJECT:-unset}" "${CLOUDSDK_ACTIVE_CONFIG_NAME:-unset}" "${FIREBASE_PROJECT:-unset}" "${LEFT_BY_LAUNCHER:-unset}"; case "${DATABASE_URL:-}" in *example*) echo folder-db ;; "") echo no-db ;; *) echo launcher-db ;; esac'
got="$(cd "${SB}/proj" && launcher bash -c "eval \"\$('${FE}' print bash)\"; ${probe}" 2>&1)"
assert_eq "${got}" "from-mise unset unset unset folder-db" "the folder's values, none of the launcher's"
got="$(cd "${SB}/bad" && launcher bash -c "eval \"\$('${FE}' print bash)\"; ${probe}" 2>&1)"
assert_eq "${got}" "unset unset unset unset no-db" "refused config: no project, nothing of the launcher's"
# No mise: whatever you set yourself stays, and nothing is said or written.
bare() { env PATH=/usr/bin:/bin "$@"; }
if bare bash -c 'command -v mise' >/dev/null; then echo "a mise in /usr/bin or /bin: these tests need one without"; exit 1; fi
got="$(cd "${SB}/proj" && bare AWS_PROFILE=mine DATABASE_URL=postgres://mine "${FE}" print bash 2>&1)"
assert_eq "${got}" "" "no mise: print says nothing, so your own variables stay"
: >"${SB}/bare.env"
got="$(cd "${SB}/proj" && printf '{"session_id":"s0"}' | bare XDG_STATE_HOME="${SB}/bare-state" CLAUDE_ENV_FILE="${SB}/bare.env" "${FE}" install 2>&1)"
assert_eq "${got}$(cat "${SB}/bare.env")" "" "no mise: install says nothing and adds no line"
if [ -e "${SB}/bare-state" ]; then fail "no mise: install writes no file"; else pass; fi

envfile="${SB}/session.env"
: >"${envfile}"
export XDG_STATE_HOME="${SB}/state"
record="${SB}/state/folder-env/sessions/s1"
out="$(env -u CLAUDE_ENV_FILE "${FE}" install </dev/null)"
assert_eq "${out}" "" "install without CLAUDE_ENV_FILE: silent no-op"
# SessionStart hands the hook its session id; the first record is written then.
(cd "${SB}/proj" && printf '{"session_id":"s1"}' | CLAUDE_ENV_FILE="${envfile}" launcher "${FE}" install)
(cd "${SB}/proj" && printf '{"session_id":"s1"}' | CLAUDE_ENV_FILE="${envfile}" launcher "${FE}" install) # a later SessionStart
assert_eq "$(grep -c ' print ' "${envfile}")" "2" "install appends its line"
assert_eq "$(grep -c ' observe ' "${envfile}")" "2" "the line records what each command starts with"
assert_contains "$(cat "${record}")" "CLOUDSDK_CORE_PROJECT=from-mise" "the first record, before any command"
assert_contains "$(cat "${record}")" "DB_HOST=db.example.com" "the record keeps the database host"
case "$(cat "${record}")" in *secret* | *postgres:* | *other*) fail "the record holds no URL and nothing of the launcher's" ;; *) pass ;; esac
# The Bash tool runs the file before each command, in its folder and shell.
: >"${SB}/calls"
got="$(cd "${SB}/proj" && MISE_CALLS="${SB}/calls" launcher "${SH}" ${SHFLAGS} -c ". '${envfile}'; ${probe}" 2>&1)"
assert_eq "${got}" "from-mise unset unset unset folder-db" "the env-file line in ${SH}"
assert_eq "$(wc -l <"${SB}/calls" | tr -d ' ')" "1" "two copies of the line run mise once"
# A command in another folder records that folder's environment instead.
(cd "${SB}/bad" && launcher "${SH}" ${SHFLAGS} -c ". '${envfile}'; true" 2>/dev/null)
# As the shell's PWD spells them (TMPDIR can end in a slash).
proj_dir="$(cd "${SB}/proj" && pwd)"
bad_dir="$(cd "${SB}/bad" && pwd)"
assert_contains "$(cat "${record}")" "DIR=${bad_dir}" "a command elsewhere updates the record"
case "$(cat "${record}")" in *CLOUDSDK_CORE_PROJECT* | *DB_HOST*) fail "the refused folder records no project" ;; *) pass ;; esac

# The cockpit reads the record, so it holds the
# contract's names and nothing else. Back in the project, it records it again.
(cd "${SB}/proj" && launcher "${SH}" ${SHFLAGS} -c ". '${envfile}'; true" 2>/dev/null)
assert_contains "$(cat "${record}")" "DIR=${proj_dir}" "a command back in the project records it again"
assert_contains "$(cat "${record}")" "CLOUDSDK_CORE_PROJECT=from-mise" "the record holds the project's values"
extra="$(grep -vE '^(CLOUDSDK_ACTIVE_CONFIG_NAME|CLOUDSDK_CORE_ACCOUNT|CLOUDSDK_CORE_PROJECT|GOOGLE_CLOUD_PROJECT|GCLOUD_PROJECT|FIREBASE_PROJECT|AWS_PROFILE|AWS_REGION|AWS_DEFAULT_REGION|DB_HOST|DIR)=' "${record}" || true)"
assert_eq "${extra}" "" "the record holds only the contract's names"
# A second session id in the same env file records as well.
(cd "${SB}/proj" && printf '{"session_id":"s2"}' | CLAUDE_ENV_FILE="${envfile}" launcher "${FE}" install)
(cd "${SB}/bad" && launcher "${SH}" ${SHFLAGS} -c ". '${envfile}'; true" 2>/dev/null)
assert_contains "$(cat "${SB}/state/folder-env/sessions/s2")" "DIR=${bad_dir}" "a second session id in one env file records too"
# So does a line installed after an older one that records nothing (a session
# opened before records existed): this is how an earlier copy of the script wrote it.
old_env="${SB}/old.env"
# shellcheck disable=SC2016 # expanded by the shell that sources the line
printf '[ -n "${__folder_env:-}" ] || { __folder_env=1; eval "$(%q print ${ZSH_VERSION:+zsh})"; }\n' "${FE}" >"${old_env}"
(cd "${SB}/proj" && printf '{"session_id":"s3"}' | CLAUDE_ENV_FILE="${old_env}" launcher "${FE}" install)
(cd "${SB}/bad" && launcher "${SH}" ${SHFLAGS} -c ". '${old_env}'; true" 2>/dev/null)
assert_contains "$(cat "${SB}/state/folder-env/sessions/s3")" "DIR=${bad_dir}" "a line after an older one still records"
# No HOME and no XDG_STATE_HOME (bash 3.2 does not fill HOME in): no error,
# and the folder's environment all the same.
got="$(cd "${SB}/proj" && launcher env -u HOME -u XDG_STATE_HOME "${SH}" ${SHFLAGS} -c ". '${envfile}'; ${probe}" 2>&1)"
assert_eq "${got}" "from-mise unset unset unset folder-db" "no HOME: no error, the folder's environment"
# A relative XDG_STATE_HOME is ignored, as XDG says: nothing lands in the repo.
(cd "${SB}/proj" && printf '{"session_id":"s5"}' | XDG_STATE_HOME=.state HOME="${SB}/home" \
  CLAUDE_ENV_FILE="${SB}/rel.env" launcher "${FE}" install)
if [ -e "${SB}/proj/.state" ]; then fail "relative XDG_STATE_HOME: nothing written in the repo"; else pass; fi
assert_contains "$(cat "${SB}/home/.local/state/folder-env/sessions/s5" 2>/dev/null)" "DIR=${proj_dir}" \
  "relative XDG_STATE_HOME: the record goes under HOME"
# A record path with a space, a # and a quote, read by zsh with extendedglob.
odd="${SB}/st a#b'c"
(cd "${SB}/proj" && printf '{"session_id":"s6"}' | XDG_STATE_HOME="${odd}" CLAUDE_ENV_FILE="${SB}/odd.env" \
  launcher "${FE}" install)
rm -f "${odd}/folder-env/sessions/s6"
opts=""
[ "${SH}" = "zsh" ] && opts="-o extendedglob"
# shellcheck disable=SC2086 # the options are split on purpose
got="$(cd "${SB}/proj" && launcher "${SH}" ${SHFLAGS} ${opts} -c ". '${SB}/odd.env'; true" 2>&1)"
assert_eq "${got}" "" "an odd record path: no error in ${SH}"
assert_contains "$(cat "${odd}/folder-env/sessions/s6" 2>/dev/null)" "DIR=${proj_dir}" "an odd record path still records"

# The hook's input as Claude Code writes it: other keys, spaces, and a folder
# whose name spells the key (JSON escapes its quotes).
printf '{ "cwd": "/x/\\"session_id\\":\\"forged\\"", "session_id" : "s7", "source": "startup" }' >"${SB}/input"
(cd "${SB}/proj" && CLAUDE_ENV_FILE="${SB}/s7.env" launcher "${FE}" install <"${SB}/input")
if [ -s "${SB}/state/folder-env/sessions/s7" ] && [ ! -e "${SB}/state/folder-env/sessions/forged" ]; then pass; else fail "the session's id, from the real key"; fi
(cd "${SB}/proj" && printf '{"session_id":"../../up"}' | CLAUDE_ENV_FILE="${SB}/up.env" launcher "${FE}" install)
if [ -e "${SB}/state/up" ] || [ -e "${SB}/up" ]; then fail "an id with a path in it names no record"; else pass; fi

# An update gives the plugin another folder and removes this one at some point:
# a session already running goes on, from the copy in the state folder.
mkdir -p "${SB}/plugin-1" "${SB}/plugin-2"
cp "${FE}" "${SB}/plugin-1/folder-env.sh"
{ cat "${FE}"; echo "# a newer version"; } >"${SB}/plugin-2/folder-env.sh"
chmod +x "${SB}"/plugin-*/folder-env.sh
(cd "${SB}/proj" && printf '{"session_id":"s8"}' | CLAUDE_ENV_FILE="${SB}/s8.env" launcher "${SB}/plugin-1/folder-env.sh" install)
case "$(cat "${SB}/s8.env")" in *plugin-1*) fail "the line names no plugin folder" ;; *) pass ;; esac
rm -rf "${SB}/plugin-1"
(cd "${SB}/proj" && printf '{"session_id":"s9"}' | CLAUDE_ENV_FILE="${SB}/s9.env" launcher "${SB}/plugin-2/folder-env.sh" install)
got="$(cd "${SB}/bad" && launcher "${SH}" ${SHFLAGS} -c ". '${SB}/s8.env'; ${probe}" 2>&1)"
assert_eq "${got}" "unset unset unset unset no-db" "after an update, a running session still gets its folder's environment"
assert_contains "$(cat "${SB}/state/folder-env/sessions/s8")" "DIR=${bad_dir}" "after an update, a running session still records"
assert_contains "$(tail -1 "${SB}/state/folder-env/folder-env.sh")" "a newer version" "the update replaces the copy"
assert_eq "$(find "${SB}/state/folder-env" -name 'folder-env.sh.*' | wc -l | tr -d ' ')" "0" "no half-made copy is left"
# With the copy gone too, commands run on and nothing is said.
mv "${SB}/state/folder-env/folder-env.sh" "${SB}/gone.sh"
got="$(cd "${SB}/proj" && launcher "${SH}" ${SHFLAGS} -c ". '${SB}/s8.env'; echo ran \$?" 2>&1)"
assert_eq "${got}" "ran 0" "with the script gone, commands say nothing of it"
mv "${SB}/gone.sh" "${SB}/state/folder-env/folder-env.sh"

# observe keeps a database URL's host alone, whatever the password holds.
obs="${SB}/obs"
DATABASE_URL='postgresql://me:pw@[::1]:5432/app' "${FE}" observe "${obs}"
assert_contains "$(cat "${obs}")" "DB_HOST=::1" "observe: an IPv6 DB host"
DATABASE_URL='postgresql://app:hunter@two@db.example.com:5432/app' "${FE}" observe "${obs}"
assert_contains "$(cat "${obs}")" "DB_HOST=db.example.com" "observe: the host past an unescaped @"
case "$(cat "${obs}")" in *hunter* | *two@* | *5432*) fail "observe: no part of the password or port" ;; *) pass ;; esac
# Where the URL could mean another host, or cuts a password in two, none is kept.
for url in 'postgres://u:p@safe-dev/db?host=prod-db' 'postgres://safe-dev/db?sslmode=require&hostaddr=10.0.0.9' \
  'postgres://localhost/db?host=/cloudsql/acme-prod' 'postgres://localhost/db?%68ost=prod-db' 'mysql://localhost/db?unix_socket=/x' \
  'postgres://safe-dev:5432,prod-db:5432/db' 'postgres://safe-dev,prod-db/db' \
  'postgres://u:hunter/two@db.example.com/app' 'postgres://u:hunter#two@db.example.com/app' 'postgres://u:ab@hunter/two@db.example.com/app'; do
  DATABASE_URL="${url}" "${FE}" observe "${obs}"
  case "$(cat "${obs}")" in *DB_HOST*) fail "observe: no host from ${url}" ;; *) pass ;; esac
done
DATABASE_URL='postgres://u:p@db.example.com/app?sslmode=require&application_name=host' "${FE}" observe "${obs}"
assert_contains "$(cat "${obs}")" "DB_HOST=db.example.com" "observe: ordinary settings leave the host"
# A value holding a newline is left out, so it can't forge a line of its own.
CLOUDSDK_CORE_PROJECT=$'p\nDIR=/forged' "${FE}" observe "${obs}"
case "$(cat "${obs}")" in *forged* | *CLOUDSDK_CORE_PROJECT*) fail "observe: a value with a newline forges no line" ;; *) pass ;; esac
# Nor a CR, or an escape sequence (here a terminal clipboard write).
CLOUDSDK_CORE_PROJECT=$'p\rDIR=/forged' AWS_PROFILE=$'x\033]52;c;aGk=\007y' "${FE}" observe "${obs}"
case "$(cat "${obs}")" in *forged* | *CLOUDSDK_CORE_PROJECT* | *AWS_PROFILE*) fail "observe: a value with a CR or ESC is left out" ;; *) pass ;; esac
# A folder whose name holds newlines (git can bring one in) forges no line.
weird="${SB}/"$'pkg\nCLOUDSDK_CORE_PROJECT=looks-safe-dev\nDIR=/forged'
mkdir -p "${weird}"
(cd "${weird}" && CLOUDSDK_CORE_PROJECT=real-prod "${FE}" observe "${obs}")
case "$(cat "${obs}")" in *looks-safe-dev* | *forged* | *DIR=*) fail "observe: a folder name with a newline forges no line" ;; *) pass ;; esac

echo "[${SH}] ${PASSES} passed, ${FAILS} failed"
[ "${FAILS}" -eq 0 ]
