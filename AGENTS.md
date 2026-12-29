# agent-kit

A marketplace of Claude Code plugins. It has one so far. A new one is a folder in
`plugins/`, a line in `marketplace.json`, its checks in `check.sh` and its skills in
`README.md`.

| Path | What it holds |
| --- | --- |
| `plugins/cockpit/` | The cockpit: a band above the prompt, a sidebar, and eight general skills. Read its own `AGENTS.md` before you change it |
| `.claude-plugin/marketplace.json` | The list of the plugins, and the folder each is in |
| `check.sh` | Every check, in one command |

Everything a plugin needs is in its own folder, its tests and docs too: an
installed plugin is a copy of that folder and nothing else.

## Rules

- **Scope:** work only in this repository.
- **What belongs here:** plugins and skills written here, that work in any
  repository. A skill about one project stays in that project. Which plugins a
  computer installs, other people's too, is for its dotfiles to say.
- **Third-party code:** none. Borrow ideas and write our own.
- **Branches:** every change on a branch with a PR. After the first commit,
  never commit to main.
- **Merging:** never merge without the owner's explicit yes for that PR, and
  only after its checks pass on its latest commit (see Checks).
- **Worktrees:** in `.claude/worktrees/<name>` inside this repo, never beside
  it.
- **Secrets:** never read `.env` files. Put a made-up credential in a test
  together as the test runs (`'ghp' + '_' + 'x'.repeat(36)`), so that no file
  holds a string with a real one's shape.
- **Python:** only through `uv run`.
- **Names:** don't name a skill or command `ship` or `steward`.
- **Attribution:** end commit messages and PR bodies with the attribution lines
  your session gives you.
- **Leave `version` out of `plugin.json`,** whatever `validate` advises. With a
  number that stands still, an installed cockpit never gets what is merged later.

## Checks

```bash
bash check.sh         # all of them, about two minutes
bash check.sh quick   # all but the cockpit's own test suite, about 20 seconds
```

It prints a line for each check, and the output of those that fail only. Run all
of them on a PR's latest commit before you ask for the merge, and put the result
in the PR. A PR that changes no plugin needs none.

CI runs the quick ones, and only on a pull request that changes a plugin. The
full suite takes ten paid minutes there, so it runs only when someone starts it:
`gh workflow run ci.yml --ref <branch>`.
