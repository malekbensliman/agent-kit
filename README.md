# agent-kit

**Claude Code works fast, and most of it happens where you can't see it. agent-kit puts it on
screen, and asks you before anything risky.**

![A session with the cockpit: the task list, two subagents, and the files as Claude changes them](plugins/cockpit/docs/pictures/cockpit.gif)

*A real session on a made-up project, sped up. The chat is on the left, the cockpit on the right.*

Plugins for [Claude Code](https://code.claude.com). There is one so far:

| Plugin | In a sentence | Brings | Adds to each session |
| --- | --- | --- | --- |
| [**cockpit**](#cockpit) | See what Claude is doing, and stop it before it deploys | A sidebar, a band, 8 skills, hooks | About 800 tokens, and 300 more where your terminal shows pictures |

## Install

In a terminal, once on each computer:

```bash
claude plugin marketplace add malekbensliman/agent-kit
claude plugin install cockpit@agent-kit
```

Then start Claude Code, and type `/cockpit`.

The repository is private, so git must be able to read it. If the first line fails, run
`gh auth login`, then `gh auth setup-git`, and try again. The cockpit is built against Claude Code
2.1.358.

## cockpit

Ask Claude for something big and watch it happen: the tasks tick off, each subagent has its own
line, and files light up in the tree as they change.

![The human gate stops "make deploy" and asks for the name of the production project](plugins/cockpit/docs/pictures/gate.png)

*Claude tried `make deploy`. The cockpit read the Makefile, saw that it goes to production, and asked
first.*

- **Go back in time.** The Timeline keeps your files as they were at each prompt, to restore.
- **Hand work over.** Say "hand this off", and a button starts a new session where this one stopped.
- **See pictures in the chat.** Ask for a diagram, a chart or a formula, and in Ghostty or kitty it is
  drawn in the answer.
- **Know what is loaded.** The Stack tab lists every plugin, skill, hook, MCP server, agent and
  setting, and says which come from this repo and which are global.

### Its skills

Claude uses these by itself when they fit, or you type the name.

| Skill | What it does |
| --- | --- |
| `/cockpit:package-precheck` | Vets a package before you install it |
| `/cockpit:supply-chain-audit` | Audits a repo's dependencies, lockfiles and GitHub Actions |
| `/cockpit:dependabot-triage` | Says which Dependabot PRs to merge, and in what order |
| `/cockpit:publication-audit` | Finds secrets and personal data before a repo goes public |
| `/cockpit:report-check` | Checks a subagent's "tests pass" before you hear it |
| `/cockpit:session-search` | Finds that session from last week, and how to resume it |
| `/cockpit:worktree-clean` | Finds the branches and worktrees you can delete |
| `/cockpit:plain-writing` | Takes out what makes a text sound like AI |

### Its hooks

These can change what happens. `/config` turns off all but the first.

| When | What it does |
| --- | --- |
| A session starts | If you use [mise](https://mise.jdx.dev), gives each command its own folder's environment, and records which cloud project it used |
| Claude wants to run something | **Human gate:** asks you before a deploy, a migration, a push to main or a publish |
| A tool's output comes back | **Secret redactor:** hides the passwords and keys it recognizes from Claude |
| The first tool of a turn runs | **Timeline:** saves your files first, which can hold the tool for up to 8 seconds |
| You say "hand this off" | **Handoffs:** tells Claude where the note goes |
| Claude gets its instructions | **Pictures:** tells it what your terminal can draw |

The gate and the redactor are safety nets: a deploy that the command's text doesn't show, or a key with
no known shape or name, gets past them. The other hooks only watch, to draw the sidebar and the band.
[All about the cockpit](plugins/cockpit/README.md).

## Work on it

Each plugin has all it needs in its own folder in `plugins/`.
[AGENTS.md](AGENTS.md) has the rules, and `bash check.sh` runs every check.
