<h1 align="center">agent-kit</h1>

<p align="center">
<b>See what Claude Code is doing, and get asked before it deploys.</b>
</p>

<p align="center">
<a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue"></a>
<a href="https://code.claude.com"><img alt="A plugin for Claude Code" src="https://img.shields.io/badge/Claude_Code-plugin-d97757"></a>
</p>

<p align="center">
<a href="#install">Install</a> ·
<a href="#what-you-see">What you see</a> ·
<a href="#it-asks-first">It asks first</a> ·
<a href="#skills">Skills</a> ·
<a href="#hooks">Hooks</a> ·
<a href="#good-to-know">Good to know</a>
</p>

![A session with the cockpit: the task list, two subagents, and the files as Claude changes them](plugins/cockpit/docs/pictures/cockpit.gif)

*A real session on a made-up project, sped up. The chat is on the left, the cockpit on the right.*

Claude Code works fast, and most of it happens where you can't see it. The **cockpit** is a plugin
that puts it on screen: how far the work is, what each subagent is doing, which files change, and
where your commands go. Before a deploy, a database migration, a publish or a push to main, it stops
and asks you.

It is the first plugin in agent-kit, and more may follow.

## Install

In a terminal:

```bash
claude plugin marketplace add malekbensliman/agent-kit
claude plugin install cockpit@agent-kit
```

Start Claude Code in a wide window and type `/cockpit`. That one command shows the sidebar and hides
it again.

It is built against Claude Code 2.1.358, and made for [Ghostty](https://ghostty.org) first and tmux
second. Other terminals work, with plainer marks and no pictures.

## What you see

**Above the prompt, a band:** how far the tasks are, a line for each subagent at work, and the
database or cloud project your commands use.

![The band: a progress bar at 25%, a line for each of two subagents, and the database host](plugins/cockpit/docs/pictures/band.png)

**Beside the chat, a sidebar** with nine tabs:

| Tab | What it shows |
| --- | --- |
| **Session** | The questions Claude left with you, what was allowed or refused, and what the last turn did and cost |
| **Files** | The folder as a tree, and what Claude reads and edits as it happens |
| **View** | Claude's plan or last answer, typeset, with its formulas and diagrams drawn |
| **Agents** | A card for each subagent, and a timeline of those that ran side by side |
| **Handoffs** | Work for another session to go on with. Say "hand this off", and a button starts that session |
| **Services** | Your project's rollouts, functions, deployments and CI runs |
| **Timeline** | Your files as they were at each prompt, to restore |
| **Stack** | Every plugin, skill, hook, MCP server and setting that is live, and which come from this repo |
| **Cache** | What each request read from the prompt cache, and how much of your plan is used |

<table>
<tr>
<td width="50%"><img src="plugins/cockpit/docs/pictures/files.png" alt="The Files tab: which files Claude just read and wrote"></td>
<td width="50%"><img src="plugins/cockpit/docs/pictures/handoffs.png" alt="The Handoffs tab: a button to hand off the work, and a plan with 3 of 4 steps done"></td>
</tr>
<tr>
<td align="center">Files, while Claude works</td>
<td align="center">Handoffs, with a plan three quarters done</td>
</tr>
</table>

**In the chat, pictures:** in Ghostty or kitty, ask for a diagram, a chart or a formula, and it is
drawn in the answer.

## It asks first

![The human gate stops "make deploy", which goes to production, and asks before it goes on](plugins/cockpit/docs/pictures/gate.png)

*Claude was asked to run `make deploy`. The cockpit looked inside the Makefile, saw that it goes to
production, and stopped.*

It works in auto mode too. What looks like production is asked about twice: here, then in
Claude Code's own prompt.

It also hides the passwords and keys it recognizes in what tools print, before Claude reads them.

Both are safety nets and no sandbox: a deploy that the command's text doesn't show, or a key with no
known shape or name, gets past them.
[What the gate catches and what it can't](plugins/cockpit/docs/details.md#the-human-gate).

## Skills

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

## Hooks

These can change what happens. `/config` turns off all but the first.

| When | What it does |
| --- | --- |
| A session starts | If you use [mise](https://mise.jdx.dev), gives each command its own folder's environment, and records which cloud project it used |
| Claude wants to run something | **Human gate:** asks you before a deploy, a migration, a push to main or a publish |
| A tool's output comes back | **Secret redactor:** hides the passwords and keys it recognizes from Claude |
| The first tool of a turn runs | **Timeline:** saves your files first, which can hold the tool for up to 8 seconds |
| You say "hand this off" | **Handoffs:** tells Claude where the note goes |
| Claude gets its instructions | **Pictures:** tells it what your terminal can draw |

The other hooks only watch, to draw the sidebar and the band.

## Good to know

- **It changes nothing outside Claude Code.** It shows and asks, and never deploys or approves
  anything itself.
- **It doesn't guess.** When it can't know where a command goes, it says so.
- **Your data stays on your computer,** apart from what some tabs and skills ask services such as
  GitHub and Google. [What it keeps and what it sends](plugins/cockpit/docs/details.md#what-it-keeps-and-what-it-sends).
- **It adds about 800 tokens to a session,** and 300 more where your terminal shows pictures.
- **You can turn off any part** in `/config`, or all of it with
  `claude plugin uninstall cockpit@agent-kit`.

[All about the cockpit](plugins/cockpit/README.md): keys, settings, and answers to common questions.

## Work on it

Each plugin has all it needs in its own folder in `plugins/`. [AGENTS.md](AGENTS.md) has the rules,
and `bash check.sh` runs every check.

## License

[MIT](LICENSE).
