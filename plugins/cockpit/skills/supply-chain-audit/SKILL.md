---
name: supply-chain-audit
description: Read-only audit of a repository's software supply chain, for a weekly scheduled run or on request. Use when asked for a supply-chain, dependency or security audit of a repo, or when a scheduled task asks for the weekly audit. Checks known vulnerabilities, lockfile drift, settings for a 7-day release cooldown, install scripts, GitHub Actions pinning and the Dependabot setup, and reports ranked findings with fixes. Changes nothing.
---

# supply-chain-audit

Audit the repo you're in, or each repo of a scheduled run, and report.

**Read-only.** Install nothing, write no lockfile, and commit, push or open
nothing unless the prompt that started the run asks for it. Never set
`UV_EXCLUDE_NEWER`: it re-locks uv projects. When a scheduled task started
you, there's no one to ask: run every check you can, list the rest under
"Couldn't check", and end with the report.

**In a cloud session** (a scheduled task runs in one): `gh pr` and `gh issue`
are blocked, so everything here uses `gh api`. If `gh` can't tell which repo
this is, set `GH_REPO=<owner>/<repo>`. `api.osv.dev` isn't on the default
network allowlist, so nothing here depends on it.

## 1. Inventory

```bash
git log -1 --format='%h %cs'
git ls-files | grep -E '(^|/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|\.yarnrc\.yml|bun\.lockb?|bunfig\.toml|\.npmrc|pyproject\.toml|uv\.lock|requirements[^/]*\.txt|poetry\.lock|Pipfile\.lock|Dockerfile[^/]*|dependabot\.ya?ml)$'
git grep -l '^# /// script' -- '*.py'   # scripts with inline dependencies
```

Each directory with a manifest is a project, and its lockfile names its
manager. A missing tool (pnpm, yarn) goes under "Couldn't check", uninstalled.

## 2. Known vulnerabilities and malware

Run in each project directory. Run each block below whole, in one shell call:
its functions and variables don't carry over to the next call.

The package managers' audits read the lockfile only, and exit 1 when they
find something:

| Lockfile | Command |
|---|---|
| `package-lock.json` | `npm audit --package-lock-only --json`: counts in `.metadata.vulnerabilities`, details in `.vulnerabilities` |
| `pnpm-lock.yaml` | `pnpm audit --json` |
| `bun.lock` | `bun audit --json` |
| `yarn.lock` | `yarn npm audit --all --recursive --json` (Yarn 2+), `yarn audit --json` (Yarn 1) |
| `uv.lock`, `requirements*.txt` | PyPI's own data, below. An unpinned requirements line is a finding |

PyPI lists each release's advisories, whatever the name's spelling. A locked
release it answers 404 for was removed, often as malware: a finding. Any other
failure goes under "Couldn't check".

```bash
pypi_advisories() { # name==version lines on stdin
  sed -E 's/[ ;].*//; s/==/ /' | while read -r name ver; do
    out="$(curl -sS -w '\n%{http_code}' "https://pypi.org/pypi/${name}/${ver}/json")"
    case "${out##*$'\n'}" in
    200) printf '%s' "${out%$'\n'*}" | jq -r --arg p "${name}==${ver}" '.vulnerabilities[] | select(.withdrawn == null)
           | "\($p) \(.id) \((.aliases // []) | join(",")), fixed in \((.fixed_in // []) | join(", "))"' ;;
    404) echo "${name}==${ver}: not on PyPI" ;;
    *) echo "${name}==${ver}: couldn't check" ;;
    esac
  done
}
# In a uv project:
uv export --frozen --format requirements.txt --no-hashes --no-header --no-annotate \
    --no-emit-project --all-groups --all-extras --all-packages | grep -E '^[A-Za-z0-9._-]+==' | pypi_advisories
# Where there are requirements files:
git ls-files '*requirements*.txt' | xargs grep -hE '^[A-Za-z0-9._-]+==' | pypi_advisories
```

The npm audits miss malware that GitHub files as type `malware`, so ask its
advisory database about every package in `package-lock.json` and `bun.lock`.
For pnpm and Yarn lockfiles, put this check under "Couldn't check".

```bash
{ jq -r '.packages | to_entries[] | select(.key != "" and .value.version)
         | "\(.value.name // (.key | sub("^.*node_modules/"; "")))@\(.value.version)"' package-lock.json
  grep -oE '^[[:space:]]+"[^"]+": \["[^"]+"' bun.lock | sed -E 's/.*\["//; s/"$//' | grep -E '@[0-9][^@]*$'
} 2>/dev/null | sort -u | xargs -n 100 | tr ' ' ',' | while read -r batch; do
  gh api -X GET /advisories -f ecosystem=npm -f type=malware -f affects="${batch}" -f per_page=100 --paginate \
    --jq '.[] | "\(.ghsa_id) \(.summary)"'
done
```

Report each vulnerable package once, with its worst advisory and the version
that fixes it. `gh api /advisories/<GHSA id> --jq .severity` gives a PyPI
entry's severity.

## 3. Lockfile drift

Each project needs exactly one lockfile, committed, that matches its manifest.

| Manager | Read-only check: fails on drift |
|---|---|
| npm | `npm ls --package-lock-only --all >/dev/null`: lists `missing` and `invalid` packages |
| bun | `bun install --frozen-lockfile --dry-run` |
| uv | `uv lock --check` |
| pnpm | in a scratch copy, `pnpm install --lockfile-only --ignore-scripts --ignore-pnpmfile`, then diff its lockfile with the repo's |
| yarn | none: "Couldn't check", since Yarn 2+ runs the repo's committed Yarn release and plugins |

A scratch copy holds only committed files, and is deleted after:
`s="$(mktemp -d)"; git archive HEAD | tar -x -C "${s}"`.

Also look for:

- A manifest with no lockfile, a lockfile `git check-ignore` matches, or
  lockfiles of two managers in one directory.
- Packages from outside the registry, which a lockfile edit can slip in:

  ```bash
  jq -r '.packages | to_entries[] | select(.key != "" and .value.link != true and (.value.resolved // "" | startswith("https://registry.npmjs.org/") | not))
         | "\(.key) \(.value.resolved // "no resolved URL")"' package-lock.json
  grep -nE '^source = \{ (git|url) = ' uv.lock
  grep -nE '"[^"]+@(github:|git\+|git://|https?://)' bun.lock
  ```

- A lockfile changed this week in a commit that didn't touch its manifest.
  `git log --since='8 days ago' --format='%h %cs %an %s' -- <lockfile>`, then
  `git show --stat --format= <commit>` for each. Dependabot's own commits are
  expected. If `git rev-parse --is-shallow-repository` says `true`, the
  history isn't there: say so.

## 4. Cooldown settings

A cooldown means taking only releases at least 7 days old, since most hijacked
releases are caught within days. One set on this machine, as in `~/.npmrc` or
`~/.bunfig.toml`, doesn't reach CI, collaborators or cloud runs. Check what the
repo sets:

| Manager | Setting | Want |
|---|---|---|
| uv | `[tool.uv] exclude-newer` in `pyproject.toml`; `uv.lock` then has `exclude-newer-span` | `"7 days"` |
| uv scripts | `exclude-newer` under `[tool.uv]` in the `# /// script` block, for scripts with dependencies | 7 days |
| npm | `min-release-age` in `.npmrc`, in days (npm 11.10+; npm 10 ignores it) | `7` |
| pnpm | `minimumReleaseAge` in `pnpm-workspace.yaml`, in minutes; pnpm's default is 1440 | `10080` |
| bun | `minimumReleaseAge` under `[install]` in `bunfig.toml`, in seconds | `604800` |
| yarn | `npmMinimalAgeGate` in `.yarnrc.yml`; the default is `1d` | `7d` |
| Dependabot | `cooldown: default-days` in each `updates` entry; the default is 3, and security updates never wait | `7` |

`.npmrc` can hold registry tokens: read only the committed lines you need
(`git grep -nE '^[[:space:]]*min-release-age' -- '*.npmrc'`), never the whole
file. If `git grep -cE '_authToken=[^$]' -- '*.npmrc'` counts any line, a token
is committed: report that, without the token.

## 5. Install scripts

- What may run them depends on the manager and its version, which
  `packageManager` in `package.json` names. npm runs them all unless
  `--ignore-scripts` is passed. pnpm 11+ runs only what `allowBuilds` in
  `pnpm-workspace.yaml` allows (all of them with
  `dangerouslyAllowAllBuilds: true`), pnpm 10 only `onlyBuiltDependencies`,
  older pnpm all. bun runs its built-in list and `trustedDependencies`. Yarn 1
  runs all; Yarn 2+ follows `enableScripts`, which recent Yarn 4 defaults to
  `false`.
- npm's lockfile names the packages with install scripts. Name any you can't
  explain; native modules and tools like `esbuild` are expected:
  `jq -r '[.packages | to_entries[] | select(.value.hasInstallScript) | .key | sub("^.*node_modules/"; "")] | unique[]' package-lock.json`.
- uv: a locked package with an sdist and no wheels runs its build code at
  install:

  ```bash
  uv run --no-project --python '>=3.11' python -c 'import tomllib
  for p in tomllib.load(open("uv.lock", "rb")).get("package", []):
      if p.get("sdist") and not p.get("wheels"): print(p["name"], p.get("version", ""))'
  ```

## 6. GitHub Actions

```bash
git grep -nE '^[[:space:]]*(-[[:space:]]+)?uses:[[:space:]]' -- .github/workflows .github/actions |
  grep -vE '@[0-9a-f]{40}([[:space:]]|$)' | grep -vE 'uses:[[:space:]]*(\./|docker://)'
```

Each line is an action on a tag or branch, which its owner can move to other
code. The fix: pin the full commit SHA with the tag in a comment
(`uses: actions/checkout@<sha> # v4`), and let Dependabot's `github-actions`
updates move the pins.

## 7. Dependabot

- `.github/dependabot.yml` should have an `updates` entry for each ecosystem
  in use (`npm` covers npm, pnpm and yarn; `bun`, `uv`, `pip`,
  `github-actions`, `docker`), each pointing at the directories that hold the
  manifests, each with the 7-day cooldown.
- Alerts, security updates and open Dependabot PRs:

  ```bash
  gh api 'repos/{owner}/{repo}/dependabot/alerts?state=open&per_page=100' --paginate \
    --jq '.[] | "\(.security_advisory.severity) \(.dependency.package.name) \(.security_advisory.ghsa_id), fixed in \(.security_vulnerability.first_patched_version.identifier // "none")"'
  gh api 'repos/{owner}/{repo}/automated-security-fixes' --jq .enabled
  gh api 'repos/{owner}/{repo}/pulls?state=open&per_page=100' --paginate \
    --jq '.[] | select(.user.login == "dependabot[bot]") | "\(.created_at[:10]) #\(.number) \(.title)"' | sort
  ```

  A 403 saying alerts are disabled is a finding; another error means no
  access, so "Couldn't check". `false` means Dependabot opens no security PRs.
  Dependabot PRs over 14 days old: suggest the dependabot-triage skill.

## 8. Rank and report

| Severity | Findings |
|---|---|
| Critical | Malware in a locked package. A committed registry token. A high or critical advisory with a fix, in a dependency that ships. |
| High | Other high or critical advisories. A manifest without a lockfile, or a lockfile out of sync. Packages from outside the registry that nobody explained. Dependabot alerts off, or no Dependabot config, where there are package manifests. |
| Medium | Moderate advisories. No repo cooldown, or a Dependabot cooldown under 7 days. An ecosystem Dependabot skips. Third-party actions not pinned to a SHA. Every package allowed to run install scripts. Security updates off. Dependabot missing where the only dependencies are actions. |
| Low | Low advisories. GitHub's own actions (`actions/*`, `github/*`) on tags. Lockfiles of two managers in one directory. Dependabot PRs over 14 days old. |

```text
# Supply-chain audit: <owner>/<repo> at <commit> (<date>)

Verdict: 1 high, 2 medium. Most urgent: Dependabot alerts are off.

| Severity | Finding | Where | Fix |
|---|---|---|---|
| High | Dependabot alerts are off | repo settings | Settings > Code security > Dependabot alerts |
| Medium | 7 third-party actions on tags | .github/workflows/ci.yml:12, … | Pin each to its commit SHA, tag in a comment |

Checked and fine: npm audit (web/), uv lock --check (api/), …
Couldn't check: pnpm audit (pnpm not installed), …
```

One row per finding, with its file and line, and a fix that is a command or a
line to add. No findings: say so, and list what you checked. Several repos:
one report each, the most urgent first.
