---
name: publication-audit
description: Audits a git repository before it goes public or is shared, and reports what to fix without changing anything. Covers secrets in the tree and the whole history (gitleaks), personal data (emails, names, home paths, internal hostnames, document metadata), large and binary files, licences, committed .env and key files (found by name, never opened), private notes in CLAUDE.md or AGENTS.md, and how CI uses secrets. Use when the user is about to make a repo public, open-source it, share it with students or collaborators, or asks whether a repo is safe to publish.
---

# publication-audit

Find what a repository would expose if it went public or got shared, and say how to fix it. Report only.

## Rules

- Change nothing: no commits, `git rm`, history rewrites, settings or pushes. The user runs each fix.
- Never print a secret value. Never open, `cat`, grep or diff a `.env` or key file: they are judged by name. Any other file, logs included, may be read to judge it.
- The report says where secrets and personal data are. Keep it in this conversation, not in a PR, issue or channel.

## 1. Run the scan

```bash
uv run --no-project --script "${CLAUDE_SKILL_DIR}/scripts/audit.py" [repo] [--find TEXT ...]
```

`repo` defaults to the current directory.

The scan reads every commit reachable from any ref, so files deleted since still count. It needs no network and changes nothing, and it reads the history through a git directory of its own, so the repo's git config, attributes and hooks have no say. Lines starting `!` need a decision; `-` lines are context. It covers:

- secrets: gitleaks over the whole history, with rule, file, line and commit, and whether the line is still in HEAD (matches inside env or key files are only counted). The repo's own `.gitleaks.toml`, `.gitleaksignore` and `gitleaks:allow` comments are not applied, so findings they mark as false positives show up too;
- env and key files, by name: committed, deleted but still in history, untracked and not ignored, and whether `.gitignore` covers `.env`;
- personal data: commit identities, emails (masked), home-folder paths, internal hosts and private IPs, people named in Office and PDF metadata;
- large and binary files, in HEAD and in history: it lists files from 1 MiB, and marks `!` only those GitHub warns about (over 50 MiB) or rejects (over 100 MiB);
- licence: the root licence, package licence fields, licence files below the root, fonts;
- agent instruction files to read;
- CI workflows: secrets, risky triggers, self-hosted runners, untrusted input, token permissions.

If gitleaks is missing, the secrets check says NOT CHECKED. Suggest installing it, on a Mac with `brew install gitleaks`. Don't stand in for it with your own greps: they would print the secrets.

A partial clone (`--filter`) lacks files, so the scan refuses it, and a shallow one (`--depth`) lacks history, so the scan says so. It needs git 2.50 or later. To audit exactly what GitHub would publish, scan a mirror clone. It also holds the commits of closed pull requests, which GitHub keeps under `refs/pull/`:

```bash
git clone --mirror <url> "$TMPDIR/audit.git"
```

## 2. Ask about names

The scan finds emails, not names. Ask the user whose names might be in the repo (students, colleagues, clients, co-authors), then run it again with `--find "Name"` for each. Names from commit identities and document metadata are good candidates.

## 3. Read what the scan points to

- **Agent instruction files:** read each one listed, and the files in this repo it imports. An import written as a home path, such as `@~/src/<repo>/...`, may point back into this repo. Quote the lines that are private: people and what is said about them, students or clients, account emails and IDs, internal URLs, local paths, notes about other projects, anything marked personal.
- **CI and deploy files:** read each one. Secrets should reach only the steps that need them, and nothing should print them or put them in an artifact. Workflows run for pull requests from forks get no secrets, but `pull_request_target` and `workflow_run` workflows do.
- **Licence:** does it fit what is shared? Code often uses MIT or Apache-2.0; slides and course text often use a Creative Commons licence. The user decides.
- **Files the scan can't read:** PDFs, images and Office files can hold personal data or third-party material, such as cases, readings, textbook pages, paid fonts or logos. List the ones to check by hand.

A finding in a test fixture or a docs example may be fake. Say so, but still list it.

## 4. Report

Group the findings:

1. **Fix before publishing:** secrets, committed env or key files, other people's personal data, files GitHub would reject.
2. **Should fix:** the user's own personal data that they may not want public, internal hosts, licence gaps, CI risks, large files.
3. **Fine:** the checks that came back clean.
4. **Not checked:** what the scan lists, plus anything you couldn't read.

When a finding could go in either group, use the higher one and say why. For each finding, give where it is (path, and whether it is only in history), why it matters once public, and the fix as a command or step. Suggest it; don't run it.

## Fixes

| Finding | Fix to suggest |
| --- | --- |
| A secret, in HEAD or history | Revoke or rotate it first: that makes every copy harmless, so history rarely needs rewriting. Then take it out of the files, reading it from the environment or a CI secret instead. |
| A committed `.env` or key file | Rotate every value in it, all treated as leaked; don't open it to check. `git rm --cached <file>`, add it to `.gitignore`, and commit a `.env.example` that holds names only. |
| An env or key file that is untracked and not ignored, or a `.gitignore` that misses `.env` | Add the file, or `.env`, `.env.*` and `!.env.example`, to `.gitignore`. |
| A tracked file that `.gitignore` now ignores | `git rm --cached <file>`. It stays in history, so check what it holds. |
| A personal email in commit identities | For new commits, use GitHub's noreply address (`git config user.email`) and turn on "Keep my email addresses private". Past commits keep the old address unless history is rewritten. |
| Personal data in files | Remove it or use placeholders (`you@example.com`, `~/`). Clear author fields in Office and PDF files. Keep data files, such as rosters, out of the repo. |
| Something that can't be revoked and must leave history | `git filter-repo --sensitive-data-removal --invert-paths --path <file>` (git-filter-repo 2.47 or later), then push the rewritten history as GitHub's [removing sensitive data](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository) guide describes. It covers pull request refs, forks and GitHub Support. Copies already cloned or forked keep the data. |
| Large files | GitHub rejects files over 100 MiB and warns over 50 MiB; smaller ones only slow clones. Remove the ones not needed, from history too, or move them to Git LFS or a release. |
| No licence, or a package licence field that disagrees | Add a `LICENSE` at the root and make `pyproject.toml` or `package.json` match. Without one, others can view and fork the repo on GitHub but may not reuse it. Third-party fonts, logos, cases and readings need their own permission. |
| `refs/replace/` | `git replace -l` shows them. Remove what the user doesn't recognise. A push sends the original objects, not their replacements. |
| Private notes in agent files | Move them to the user's own instructions (`~/.claude/CLAUDE.md`) or a gitignored `CLAUDE.local.md`. An import of a file outside the repo publishes only its path: drop it if the path says too much. |
| CI risks | Set `permissions: contents: read` at the top of each workflow. Don't check out pull request code in `pull_request_target` or `workflow_run` jobs. Use GitHub-hosted runners for public repos. Pass untrusted input, such as pull request titles, through `env:`. Actions logs become public with the repo, so delete old runs that printed anything sensitive. |
