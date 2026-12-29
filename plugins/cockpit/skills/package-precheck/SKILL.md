---
name: package-precheck
description: Vet a package before it becomes a dependency. Use before running npm, pnpm, yarn or bun add or install with a package name, uv add, uv pip install, pip install, or uv tool install or uvx with a new package, and before writing a new dependency into package.json, pyproject.toml or a requirements file. Checks for lookalike names, the release's age against a 7-day cooldown, maintainers, downloads, install scripts and known advisories. Not needed to install what a lockfile already pins.
---

# package-precheck

Check a package before it joins a project or this machine. A new major version
of an existing dependency counts too. Installing what a lockfile already pins
(`npm ci`, `bun install`, `uv sync`) needs no check.

A cooldown means taking only releases at least 7 days old, since most hijacked
releases are caught within days. The checks apply it even where no setting does.

Every command here only reads, and they need `jq` and `curl`. Below, `<pkg>` is
the package, `<ver>` the version that would be installed, and `<norm>` a PyPI
name normalized: lowercase, with each run of `-`, `_` and `.` turned into one
`-` (`PyYAML` is `pyyaml`).

## 1. Know exactly what would be installed

- **Where the name came from.** A name the user gave, or one taken from the
  project's own docs or repository, is the starting point. A name you came up
  with yourself is unverified until the checks pass: attackers register the
  package names that models tend to invent.
- **The version.** Ask the package manager, which applies the cooldown where
  one is set, without installing anything:
  - npm: `npm install <pkg> --dry-run --ignore-scripts` prints `add <pkg> <ver>`.
  - bun: `bun add <pkg> --dry-run` prints `installed <pkg>@<ver>`.
  - pnpm and yarn have no such dry run: use the version the user named, or the
    newest one the age check passes.
  - PyPI: `echo '<pkg>' | uv pip compile - --exclude-newer "7 days" --no-deps --no-header --no-annotate`
    prints `<pkg>==<ver>`. Drop `--exclude-newer` to see the newest release.

## 2. Run the checks

Run each block whole, in one shell call: `D` doesn't carry over to the next.
In it, `days` turns a registry timestamp into an age in days, and `mal` marks
an advisory that reports malware (an OpenSSF `MAL-` entry, or CWE-506,
embedded malicious code).

### npm (also pnpm, yarn and bun)

```bash
D='def days: sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601 | (now - .) / 86400 | floor;
   def mal: (.id | startswith("MAL-")) or ((.database_specific.cwe_ids // []) | index("CWE-506") != null);'
npm view <pkg>@<ver> name description repository.url homepage deprecated scripts maintainers --json |
  jq '.maintainers |= ((. // []) | map(sub(" <.*"; "")))'
npm view <pkg> time --json | jq -r --arg v '<ver>' "$D"'"package \(.created | days) days old", "\($v) \(.[$v] | days) days old"'
# Who published the last few versions, and whether each carries provenance
npm view <pkg>@'<=<ver>' version _npmUser dist.attestations.url --json |
  jq -c 'if type == "array" then . else [.] end | .[-5:][]
         | {version, publisher: (._npmUser // "" | sub(" <.*"; "")), provenance: (.["dist.attestations.url"] != null)}'
curl -fsS https://api.npmjs.org/downloads/point/last-week/<pkg> | jq .downloads
curl -fsS https://api.osv.dev/v1/query -d '{"package":{"name":"<pkg>","ecosystem":"npm"},"version":"<ver>"}' |
  jq "$D"'[.vulns[]? | {id, summary, malware: mal}]'
# Malware reported for any version of the name
curl -fsS https://api.osv.dev/v1/query -d '{"package":{"name":"<pkg>","ecosystem":"npm"}}' |
  jq "$D"'[.vulns[]? | select(mal) | .id]'
```

### PyPI (uv, pip)

```bash
D='def days: sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601 | (now - .) / 86400 | floor;
   def mal: (.id | startswith("MAL-")) or ((.database_specific.cwe_ids // []) | index("CWE-506") != null);'
curl -fsS https://pypi.org/pypi/<pkg>/<ver>/json | jq "$D"'{name: .info.name, summary: .info.summary,
  urls: .info.project_urls, yanked: .info.yanked, days_old: ([.urls[].upload_time_iso_8601] | min | days),
  files: ([.urls[].packagetype] | unique), vulnerabilities: [.vulnerabilities[] | {id, fixed_in}]}'
curl -fsS https://pypi.org/pypi/<pkg>/json | jq '.ownership'
curl -fsS -H 'Accept: application/vnd.pypi.simple.v1+json' https://pypi.org/simple/<norm>/ |
  jq -r "$D"'"project \([.files[]."upload-time"] | min | days) days old"'
curl -fsS https://pypistats.org/api/packages/<norm>/recent | jq .data.last_week
# Malware reported for any version of the name
curl -fsS https://api.osv.dev/v1/query -d '{"package":{"name":"<pkg>","ecosystem":"PyPI"}}' |
  jq "$D"'[.vulns[]? | select(mal) | .id]'
```

A 404 from the registry means no such package. If `api.osv.dev` can't be
reached, as in a cloud session, ask GitHub's advisory database instead:
`gh api -X GET /advisories -f ecosystem=npm -f affects=<pkg>@<ver>`, and again
with `-f type=malware` (`ecosystem=pip` for PyPI).

## 3. Read the results

**Stop** — don't install; tell the user why:

- No such package. Don't swap in a similar name: ask.
- Malware reported for `<ver>`, or npm's placeholder for a removed package (a
  `-security` version whose repository is `npm/security-holder`).
- The name is a near miss of a popular package (one letter swapped, added or
  dropped, a separator added or removed, `js`, `node`, `py` or `python`
  added) and has a tiny share of the original's downloads. npm treats
  `cross-env` and `crossenv` as different packages; the second one stole
  environment variables. On PyPI, a change of case, or one of `-`, `_` and `.`
  swapped for another, is the same package; adding or dropping a separator,
  like any other edit, makes a different one.

**Caution** — tell the user, one line each, and install only if they agree:

- `<ver>` is under 7 days old. Pick the newest release older than that.
- The package itself is under 90 days old, or has few downloads for what it
  claims to be.
- The repository link is missing or isn't the project the user meant.
- Malware was reported for another version of the name, as for `event-stream`
  3.3.6: say which, and why `<ver>` isn't one of them.
- `<ver>` was published by someone who isn't among the maintainers and didn't
  publish the versions before it, or it lost the provenance they had: the
  usual signs of a hijacked account.
- An install script (`preinstall`, `install`, `postinstall`) in a package with
  no reason to build anything. Tools like `esbuild` and `sharp` set up their
  own binaries this way, which is expected. npm runs these scripts unless
  `--ignore-scripts` is passed; pnpm 11 runs only those in `allowBuilds`, and
  bun only its built-in list and `trustedDependencies`.
- PyPI files are `sdist` only: installing runs the package's build code.
- An advisory affects `<ver>`: take the fixed version instead.
- The repo maps a scope or index to a private registry and this name could
  resolve from the public one instead. Look with `grep -E ':registry='
  .npmrc`, never by printing `.npmrc`, which can hold tokens, or for an extra
  index in `pyproject.toml`.

**Fine** — all of the above checked out. Install the version you checked
(`<pkg>@<ver>`, `'<pkg>==<ver>'`) and confirm the lockfile took it. Keep a
cooldown that is set: don't pass `--min-release-age=0` or
`--minimum-release-age 0` unless the user asks for a newer release.

## 4. Report

```text
package-precheck: <pkg>@<ver> (npm)
- name: fine, repository github.com/<owner>/<repo>, 2.1M downloads a week
- age: fine, version 41 days, package 9 years
- publishers: fine, the same CI publisher with provenance for the last 5 versions
- install scripts: none
- advisories: none for this version
verdict: fine
```
