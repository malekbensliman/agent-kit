# cockpit

A plugin for [Claude Code](https://code.claude.com) that shows you what Claude is
really doing, asks you before anything risky, and adds eight skills.

![A session with the cockpit: the task list, two subagents, and the files as Claude changes them](docs/pictures/cockpit.gif)

*A real session on a made-up project, sped up, with the account details taken out. On the
left is the chat, on the right the cockpit's sidebar.*

- **See:** how far the work is, what each subagent does, which files change, and which
  cloud project or database your commands really use.
- **Stay in charge:** it asks you before Claude deploys, migrates a database, publishes or
  pushes to main, and it hides the passwords and keys it recognizes from Claude.
- **Skills:** check a package before you install it, clean up old branches, find a past
  session, and more.

## Install

In a terminal, once on each computer:

```bash
claude plugin marketplace add malekbensliman/agent-kit
claude plugin install cockpit@agent-kit
```

Then start Claude Code. In a fullscreen terminal at least 144 columns wide, the sidebar
opens by itself. If it doesn't, type `/cockpit`. The cockpit is built against Claude Code
2.1.358, so update Claude Code if yours is older.

**To update,** run these two and start a new session:

```bash
claude plugin marketplace update agent-kit
claude plugin update cockpit@agent-kit
```

## Find your way

**`/cockpit` is the one command to know.** It shows the sidebar, and hides it again.

- **By mouse:** click a line on the home page, or a tab's name at the top.
- **By keyboard:** ctrl+x tab goes to the sidebar, and Esc back to the prompt. In the
  sidebar, a letter opens its line, and ← and → turn to the next tab.
- **By name:** `/cockpit files` opens that tab, and so on for each one.

### The band, above the prompt

![The band: a progress bar at 25%, a line for each of two subagents, and the database host](docs/pictures/band.png)

From top to bottom: how far the tasks are, a line for each subagent at work, and where
your commands go. A failing deploy, a cache about to expire and your plan's usage join
them once they matter.

`/cockpit progress` hides or shows the progress part. `/cockpit targets` says how the
cockpit knows each target.

### The sidebar, beside the chat

| Tab | What it shows |
| --- | --- |
| Session | The questions Claude left with you, what was allowed or refused, what the last turn did and cost, the advisor, and a log |
| Files | The folder as a tree, with git's status and what Claude reads and edits as it happens |
| View | Claude's plan or its last answer, typeset. Also a picture, a PDF or a Markdown file: `/cockpit-view <path>` |
| Agents | A card for each subagent, and a timeline of those that ran side by side |
| Handoffs | Notes for work that another session should go on with, and your plans with how far each is |
| Services | This project's rollouts, functions, services, deployments and CI runs, read-only |
| Timeline | The files as they were at each prompt, to restore, and a conversation to fork from there |
| Stack | Every plugin, MCP server, skill, agent, command, hook, memory file and setting that is live here, and which come from this repo and which are global |
| Cache | What each request read from the prompt cache and wrote to it, and how much of your plan is used |

<table>
<tr>
<td width="50%"><img src="docs/pictures/files.png" alt="The Files tab: which files Claude just read and wrote"></td>
<td width="50%"><img src="docs/pictures/handoffs.png" alt="The Handoffs tab: a button to hand off the work, and a plan with 3 of 4 steps done"></td>
</tr>
<tr>
<td align="center">Files, while Claude works</td>
<td align="center">Handoffs, with a plan three quarters done</td>
</tr>
</table>

Most tabs also have a short command, such as `/files` or `/timeline`. It gives way where
another plugin has the name.

## It asks before anything risky

![The human gate stops "make deploy", which goes to production, and asks before it goes on](docs/pictures/gate.png)

**The human gate** reads each command before it runs. One that would deploy, migrate a
database, push to main or publish waits for your answer, in auto mode too. If it looks
like production, or the target can't be known, the cockpit asks first: Yes, No or Chat
about it. After a Yes, Claude Code asks as usual.

Above, Claude was asked to run `make deploy`. The gate looked inside the Makefile, saw
where it would deploy, and stopped.

It reads what a command says, not what runs, so it is a safety net and no sandbox: a
deploy that the text doesn't show gets past it.
[What it catches and what it can't](docs/details.md#the-human-gate).

**The secret redactor** replaces passwords and keys in what tools print, before Claude
reads it, and tells you in one line. It knows them by their shape, their name or the
command that prints them, so one with none of these gets through. [More on what it covers](docs/details.md#the-secret-redactor).

## Skills

Claude uses these by itself when they fit. You can also type their name.

| Skill | What it does |
| --- | --- |
| `/cockpit:package-precheck` | Vets a package before it becomes a dependency: lookalike names, the release's age, who published it, install scripts and known advisories. Needs `jq` |
| `/cockpit:dependabot-triage` | Sorts a repository's open Dependabot pull requests and proposes which to merge, in what order. It merges and comments on nothing. Needs `gh` and `jq` |
| `/cockpit:supply-chain-audit` | Audits a repository's dependencies, lockfiles, install scripts, GitHub Actions and Dependabot setup, and ranks what it finds with a fix for each. Changes nothing. Needs `gh`, `jq` and the project's package managers |
| `/cockpit:report-check` | Checks what a subagent claims, such as "tests pass" or "pushed", before Claude passes it on, and says what it couldn't check |
| `/cockpit:session-search` | Finds a past Claude Code session on this computer by what was said, when and where, with the command that resumes it. Needs `uv` |
| `/cockpit:worktree-clean` | Lists a repository's worktrees and local branches with what can go, and removes only what you confirm. Uses `gh`, if you have it, to see merged pull requests |
| `/cockpit:publication-audit` | Before a repository goes public: finds secrets in its whole history, personal data, large files, licence gaps and risky CI. Reports only. Needs `uv`, and `gitleaks` for the secrets |
| `/cockpit:plain-writing` | Finds text that sounds like AI wrote it, in anything from an email to a report, and rewrites it plainly or only reports |

## Hooks

These can change what happens. The setting, in `/config`, turns each off.

| Event | What the cockpit does there | Setting |
| --- | --- | --- |
| `SessionStart` | Has each Bash command start with its own folder's [mise](https://mise.jdx.dev) environment, and records its cloud targets. Without mise it does nothing | None |
| `tool.check` | The human gate: asks before a deploy, a migration, a push to main or a publish, and refuses where nobody can be asked | Human gate |
| `session.append` | The secret redactor: hides credentials in what tools, hooks and other sessions send Claude | Secret redactor |
| `tool.call` | Holds a turn's first tool, 8 seconds at most, until the files are saved, and any tool while a restore writes | Timeline tab |
| `prompt.submit` | Tells Claude where a handoff note goes, when you ask for one | Handoffs tab |
| `prompt.compose` | Tells Claude once a session what your terminal can draw, in about 300 tokens | Pictures in the chat |

On these and other events it also watches the tasks, subagents, files and usage, and hands them on as
they came. It draws the band, the sidebar and the pictures with `ui.render`.

## Hand work to another session

**Tell Claude "hand this off",** or press the button in the Handoffs tab. Claude writes a
note with all that another session needs, in `.agents/handoffs/`. A button then starts a
new session with it, in a Ghostty tab or a tmux window. Whoever finishes the work
deletes the note. [More on handoffs and plans](docs/details.md#handoffs).

## Pictures in the chat

In Ghostty or kitty, ask Claude for a diagram, a chart or a formula, and it stands in the
answer as a picture. Click it to see its source.
[What it can draw](docs/details.md#pictures-in-the-chat).

## Settings

They are in `/config`, each with a line on what it does. You can turn off every area, the
motion, and the sidebar opening by itself. Sounds are off until you turn them on.

## Your data

- **The cockpit changes nothing outside Claude Code.** It never deploys or approves
  anything.
- **It guesses nothing.** Each value comes from an event in Claude Code, a provider's API
  or a record that your commands wrote. When it can't know something, it says so.
- **It stays on your computer,** apart from what the Services tab, handoff notes and some
  skills ask Google, GitHub, Vercel and the package registries.
  [What it keeps and what it sends](docs/details.md#what-it-keeps-and-what-it-sends).

## Questions

**Why does it say `env unrecorded`?** Nothing has told the cockpit where your commands go,
so it says that instead of guessing. It learns it from [mise](https://mise.jdx.dev), once
a command has run. Without mise it stays that way, and all else works.
[How the record works](docs/details.md#the-session-record).

**Which terminal?** It is made for Ghostty first and tmux second. Others work, with plainer
marks and no pictures. If your font has Nerd Font icons, choose them in `/config`.

**What else must I install?** Nothing. Some parts use tools such as `gcloud`, `gh` or
`typst` if you have them, and say so if you don't. [The list](docs/details.md#tools-it-can-use).

## Work on it

[AGENTS.md](AGENTS.md) has the rules, [SPEC.md](SPEC.md) the design, and
[docs/details.md](docs/details.md#test-it) the tests. To try your changes:

```bash
claude --plugin-dir ~/src/agent-kit/plugins/cockpit
```

## License

[MIT](LICENSE).
