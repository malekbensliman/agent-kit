# The cockpit in detail

The [README](../README.md) says what it is and how to install it. This page holds the
rest.

## The human gate

The gate reads each command and tool call before it runs. One that would deploy,
migrate a database, push to main or publish waits for your answer in Claude
Code's own prompt, in auto mode too. When its target is production, or can't be
known, the cockpit asks first, by the target's name: Yes, No or Chat about it.
After a Yes, Claude Code's own prompt follows. The gate itself never allows
anything. Approving a pull request is asked about too, by Claude Code's own
prompt alone.
A call nobody can be asked about, such as one from a background agent, is
refused.

It follows a command to the tasks and shell scripts it starts, in `package.json`,
a Makefile, a justfile or mise. It asks only where a deploy, a migration, a push
to main or a publish is named in what it read, so ordinary commands pass without
a question.

It reads what a command says, not what runs, so it is no sandbox: a deploy that
the text doesn't show gets past it. A script in another language is judged by
its name alone: `python deploy.py` asks, and `python sync.py` doesn't.

## The secret redactor

The redactor replaces credentials in tool output with a note of what it hid,
such as `[GitHub token hidden by the cockpit]`, and tells you in one line. Keys
that are public by design, such as Firebase web API keys, stay as they are.

It screens what tools, hooks and other sessions send Claude, not what you type
or what Claude writes. It knows credentials by their shape, by the names they
stand under, and by the command that prints them: `op read …`, `printenv
API_KEY`, `echo "$DB_PASSWORD"`, and the same from gcloud, Firebase, AWS,
kubectl, Vault, Doppler and the Mac's keychain. One with none of these gets
through, and so does a password made of plain words when other commands print
beside it. It can't tell a made-up password in a test from a real one. It hides
both, and an edit that needs that line may fail.

## Handoffs

The Handoffs tab shows this project's notes, from `.agents/handoffs/` in each of its
checkouts and from `~/.claude/handoffs/`, and its plans below them.

A handoff is a note with all that another session needs to go on with some work.
**Tell Claude "hand this off",** or press the button on top of the Handoffs tab.
Claude writes the note into `.agents/handoffs/` of the repository it is about, and
a button to start a session with it stands right under it in the chat. Any other
agent can write one there too. Whoever finishes the work deletes it.

**Start in a new tab** opens a tab in Ghostty, or a window in tmux, goes to the
folder the work is in, and starts Claude there with the note. It is a session of
your own, like any you start by hand, not a subagent. In another terminal the
button copies the command.

**Plans** stand below the notes: the repository's Markdown files with `plan`,
`todo` or `roadmap` in their name or folder, and boxes to tick (`- [ ] a step`).
Each shows how many are ticked and which step is next. **Carry on in a new tab**
starts a session that goes on with the plan and ticks each step once it is done,
so you see from here how far it is.

The first time, macOS may ask whether Ghostty may be controlled. If you said no,
it can be allowed in System Settings, Privacy & Security, Automation.

`/cockpit-handoff` has Claude write a note for this session's work, or for what you type
behind it. `/cockpit-handoff facts` writes one without Claude, from git and GitHub alone,
to `~/.claude/handoffs/`.

## Pictures in the chat

In Ghostty or kitty, ask Claude for a diagram, a chart or a formula, and a
picture stands in its answer. Click a picture to see its source, and once more
for the picture.

| Ask for | What you get |
| --- | --- |
| A diagram | A flowchart, or a sequence, state, class or entity diagram, as Mermaid writes them; a Graphviz graph too |
| A chart | Bars, lines, areas, points or a pie, from the numbers Claude has |
| A function | Its curve, with a range filled or a place marked |
| A formula | The formula, set by LaTeX; inside a sentence, in characters such as x² |

The cockpit tells Claude at the start of a session what is drawn here, in about
300 tokens. A kind it can't draw, such as a Gantt chart, stays its source with
the reason under it. In tmux, pictures need `allow-passthrough` and
`focus-events` switched on. Another terminal shows the source, and formulas in
characters.

Colors follow Claude Code's theme. With the theme on auto, pictures stand on a
light card, which reads on any background; choose the ink in `/config`.

## Tools it can use

It needs none of these. Without one, the part that would use it says so.

| Tool | What for |
| --- | --- |
| `gcloud` | The band's project and account, and the Google sections of the Services tab |
| `gh` | GitHub Actions runs in the Services tab |
| `vercel` | Vercel deployments in the Services tab |
| `latex` and `dvipng` (TeX Live or MacTeX) | Formulas, in the chat and the View tab |
| `typst` | Diagrams and charts, in the chat and the View tab |
| `pdftoppm` and `pdfinfo` (poppler) | PDF pages in the View tab |

## What it keeps, and what it sends

**On this computer:** the Timeline's snapshots, in a git store of its own for
each repository, and the pictures it drew. Both are under
`${XDG_STATE_HOME:-~/.local/state}/cockpit/`, closed to other users, and
never in your repository or its git data. Snapshots are removed after a week and
pictures after a month. Files that look like secrets never go into a snapshot.
A `claude -p` run makes none.

**Over the network:** the Services tab asks Google, GitHub and Vercel, read-only
and only while it shows. It asks Google with the account the session record
names, and the others with their tools' own sign-in. A health check visits a
service's own public address, when you ask for one or turn them on. A handoff note
asks GitHub for the branch's pull request. Nothing else leaves this computer,
except what a skill looks up: `package-precheck` asks the package registries,
their download counters and osv.dev about the package it checks, and
`dependabot-triage` and `supply-chain-audit` ask GitHub and the registries about
the project's dependencies.

## The session record

Claude Code runs each Bash command in a shell of its own, so the cockpit can't
see which cloud project a command really used. If you use
[mise](https://mise.jdx.dev), a hook that comes with the cockpit gives each
command its own folder's mise environment, not that of the folder you started
Claude in, and records it: one file per session, at

```text
${XDG_STATE_HOME:-~/.local/state}/folder-env/sessions/<session id>
```

| Line | What it holds |
| --- | --- |
| `NAME=value` | A cloud target variable, such as `CLOUDSDK_CORE_PROJECT` or `AWS_PROFILE`, as that session's commands started with it |
| `DB_HOST=` | The host of the database URL, never the URL itself |
| `DIR=` | The folder the command ran in |

The band only reads this file. It asks gcloud which project and account those
exact values give, and shows the answer. `parseRecord` in `hooks/model.ts`
documents the format.

A session with no record shows `env unrecorded`. That is the right answer, not a
fault: nothing has said where its commands go. Without mise the hook does nothing,
and your variables stay as you set them.

## Test it

`bash check.sh`, at the root of the repository, runs every check. For the
cockpit's own tests alone, from `plugins/cockpit/`:

```bash
claude plugin test .       # unit tests, and drawings on the terminal and desktop
```

None needs you to be signed in.

## Sounds

The three chimes are made from sine waves by a script in this plugin's folder:

```bash
uv run --script sounds/make.py
```
