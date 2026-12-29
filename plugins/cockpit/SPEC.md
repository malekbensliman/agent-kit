# Cockpit: design spec

The cockpit is one Claude Code mod that shows what a session is really doing:
where its commands go, how far its work has got, what its agents are up to,
and what is live in its project. It was designed on
2026-12-24 from a one-by-one review of seven community mods. It borrows their
ideas, not their code, and keeps their polish.

## Principles

1. **Observed, not assumed.** Every value comes from something that happened,
   never from reading a config file and guessing:
   - an engine event (a tool call, an agent's loop, a plan-mode note);
   - a provider's API (a rollout, a Cloud Run service);
   - a record a command's own shell wrote.

   When the cockpit can't know, it says so in words ("no progress reported",
   "env unrecorded", "targets unknown"). It never fills the gap with a guess.
2. **One home per fact.** The status line shows the session itself. The band
   shows what's live and where commands go. The side panel's tabs show
   details. No fact appears in two places.
3. **Quiet unless it matters.** A band segment appears when it has something
   to say (usage climbing, a cache about to expire, a failed rollout) and
   leaves when it hasn't.
4. **Polished.** Motion, sound, hover details, folding, icons and a settings
   panel are part of the design, not extras. The one thing left out is
   translations.
5. **Ghostty first.** Pictures (Image) and fullscreen interactions are
   designed for Ghostty. Every element still reads where they don't exist: in
   tmux, in VS Code, on the phone.
6. **Read-only toward the world.** It never deploys, migrates or changes a
   cloud resource. The human gate (stage 5) asks before Claude does.
7. **Nothing to look up.** Whatever the cockpit has can be found on the screen,
   by a person who has read no word about it. `/cockpit` is the one command to
   know.

## Layout

| Layer | What it shows |
| --- | --- |
| Status line (`claude/statusline.sh`) | Branch, worktree, dirty counts, folder, model, output style, context %. No user@host (except over SSH), cost or timers. |
| Band, above the prompt | Progress bars with agent strips, while work runs. Then one targets row: GCP project and account, Firebase, AWS, DB host. Plus, only when relevant: plan usage (amber from 50%, red from 80%), the cache (expiring or expired), services (building or failing). |
| Sidebar, beside the chat | One pane. On top every tab's name; under it the tab it is turned to: Home, Files, View, Agents, Handoffs, Services, Timeline, Stack, or Cache and usage. |
| Chat | A diagram, a chart or a formula in Claude's answer, as a picture in its place. |

### The sidebar

It was eight panes at first, each behind a command of its own. The first evening
with it showed that nobody finds what they have to know by name, so now:

- **It opens by itself,** once a session, where the terminal is fullscreen and
  has room beside the chat (144 columns). Closed, it stays closed, and the band
  offers it: `☰ /cockpit`.
- **Home** has a line for each tab: its letter, icon and name, what it says right
  now ("2 changed", "1 running", "7-day 53% used"), and what it is for. A click
  or the letter opens it. A line comes from what the tab's area knows already;
  the page has only git and the stack read for it.
- **The strip** of names stays on top of every tab. Where the names don't fit,
  they become icons. ← and → turn to the next tab.
- **One look for all.** An area draws its tab as if it had a pane to itself. The
  sidebar does the rest: where the focus ring starts, a row to press as a card
  with its mark in the margin, and key hints only while the keys work.
- **Commands** all start with `/cockpit`, so that typing it lists them. The short
  names (`/files`) are aliases, which give way to another plugin's command.

### Pictures in the chat

A diagram made of characters is the first thing people see of Claude's drawing,
and it is poor. A terminal that shows pictures can do better, so:

- **Where Claude wrote it.** A `mermaid`, `dot`, `plot`, `chart`, `vega-lite` or
  `math` block is drawn in the block's place, and `$$…$$` is made such a block. A
  `latex`, `csv` or `json` block stays code: whoever asks for one wants its text.
- **Claude is told,** once a session, which of them this terminal and its tools
  can draw, and nothing where none can. The words never change within a session:
  the prompt's cache would break.
- **Asked, not guessed.** Whether the terminal draws pictures is its own answer,
  to one see-through pixel above the prompt.
- **Nothing jumps.** A block that is being written says what comes. A picture that
  is being made has its room kept.
- **The source is a click away,** and what is stored and copied stays the source.
- **It reads like the text around it.** Formulas are as large as the letters
  beside them. A picture takes whole cells and exactly their pixels. The ink
  follows the theme, and the colors of a chart were checked for color-blind eyes
  on dark and on light.
- **Drawn here.** The cockpit lays out graphs and charts itself. No line runs
  through a box, and a graph too wide for the chat turns to run down.

## Visual language

- **States and colors (theme keys, so light and dark both work):**
  - running `claude`, with ◐◓◑◒ turning while Claude works;
  - needs input `warning` ◆;
  - error `error` ✕;
  - done `success` ✓;
  - not started, or no progress reported: `inactive` ○.
- **Safe and unsafe targets:** a name with `staging`, `stage`, `stg`, `dev`,
  `test`, `sandbox`, `local` or `emulator` as a whole part of its own is
  `success`, so `kiosk-staging` is and `devops` isn't. Anything else is `error`
  and marked ✕, since most production projects don't say "prod". A `prod`,
  `production`, `prd` or `live` part makes a name `error` whatever else it
  says. A local database host is `success`.
- **Bars:** stages as capsules `⦗●●◉○⦘`, steps as dots (● done, ◉ current,
  ○ ahead), and a fill `━━━━━━╺━━━━` drawn in `claude` with an empty `subtle`
  track. The fill carries a moving sheen while Claude works.
- **Motion rules:** animate only while Claude works and only when the
  `effects` setting is on; draw still otherwise. About 6 frames a second for
  text-drawn motion. A finished bar turns `success`, shows its total time,
  and fades after `autoCloseSeconds`.
- **Interaction:** Buttons (`[▾]` fold, `[✕]` close) work everywhere through
  their keys. Hover details are fullscreen-terminal and desktop extras, never
  the only way to reach something.
- **Words to read** are `text` or `inactive`. `subtle` is for empty tracks and the
  like: in the dark theme it can hardly be read.
- **Icons** are Nerd Font ones where the terminal is known to have them (Ghostty
  carries its own copy), and plain marks elsewhere.

## Stage 1: the band

**Progress bars.** One bar per piece of work, built from what Claude Code
already tracks:
- **Main-loop tasks:** `TaskCreate`, `TaskUpdate` (create, start, complete,
  delete, rename) and `TodoWrite` (the whole list at once). A step's time runs
  from its in-progress to its completed.
- **Plans:** `prompt.attachment` with a `plan_mode_exit` row names the plan
  file once plan mode ends. The bar takes the plan's title (its first `#`
  heading) and stages (its `##` headings). Until Claude makes tasks, it shows
  the plan's steps with "no progress reported". Tasks are matched to plan
  steps by title to place them in stages.
- **Batches:** when every step is done, the bar is finished. Tasks created
  after that start a new bar.
- **Needs input:** a turn that ends on a question to the person (`classic.Stop`
  with a closing `?`) marks the running bar `warning` until the next prompt.
- **Failed:** a turn that dies on an API error or a refusal marks the running bar
  `error`.

**Agent strips.** One line per running subagent under the bars:
- name or description, type, model and effort;
- the tool it's running now, with a short masked summary (`Bash: npm test`,
  `Read: register.tsx`);
- elapsed time and tokens.

The data comes from `$.agent.list()` and the `tool.call` events that carry
the agent's id. The strips fold with the bar's `[▾]` and fold by themselves
above 4 agents.

**Targets, observed.** `hooks/env/folder-env.sh` writes the session's record,
for those who use mise: the line that runs before every Bash command also runs
`folder-env.sh observe <record>`. The record holds the target variables that
command started with (the database URL reduced to its host) and its folder.
The SessionStart hook writes the first record, so the band isn't blank before
a command runs. The cockpit reads that file itself, never the script, and asks
gcloud for the project and account those exact variables give. The row says:
- `env unrecorded` (red) when no command recorded anything, meaning the
  session predates the hook and needs a restart; dim, as a note, when mise
  isn't installed, since nothing records then. A session's first ten seconds
  say `reading targets…` instead, as its record may still be on its way;
- `mise refused` (red) when mise didn't apply the folder's config;
- `from <folder>` (dim) when the record came from a command in another
  folder;
- `targets unknown` (red) when the record, or anything else the row rests on,
  can't be read. An error never looks like "no targets".

Firebase comes from the `.firebaserc` that firebase-tools itself would read, the
one beside the nearest `firebase.json`, with the alias that is active there.

**Usage.** The fullest of the plan's windows in `session.measure` (five hours, the
week, or a model's own week), by its name: shown amber from 50% and red from 80%,
with its reset time.

**What other areas add.** Services and the cache put a note of their own at the
end of the targets row: each answers `AbovePrompt` with a box whose key starts
with `segment-`, and the band places it.

**Keys.** With the keyboard in the band (ctrl+x tab) every button shows its key:
a bar's steps, its fold, its close, and the agents' line.

**Commands:** `/cockpit progress` shows or hides the progress part of the band;
`/cockpit targets` says what each target rests on.

**Settings (`/config`):**
- `opensAtStart` (on): the sidebar opens by itself;
- `icons` (`auto`): Nerd Font icons, plain marks, or whichever the terminal has;
- `effects` (on): motion;
- `sounds` (off): a chime for needs input, error and done;
- `autoCloseSeconds` (30);
- `agents` (on): agent strips.

**Sounds.** Three short chimes, generated (no samples from elsewhere), played
with `$.audio.play` on a state change, only when `sounds` is on.

## Later stages

Each stage says what it is for, then what building it decided.

2. **Files tab:** most of data-goblin/claude-code-filetree (MIT), built in
   three parts:
   - the tree, git status, Claude's activity shimmer, "touched only",
     auto-collapse, open and preview;
   - name and content search, jump, diff, treemap;
   - multi-select as context, `file:line` links in answers, keys, settings.

   It never moves Claude's working folder by itself. Guards show the files the
   permission rules already protect.

   *Decided (the first part, `/files`):* a guarded file, or a link that leads to
   one, is named and never opened. The tab reads again when a tool or a command
   ends while it shows, when a turn starts or ends while it is open, and when it
   is drawn again after being hidden. In a repository that isn't the session's
   own, the filters its config names are switched off, and the tab says so.
3. **View/Plan tab:** the plan typeset beside the chat in plan mode, and
   `/view` for the last answer: markdown and tables natively; LaTeX, diagrams
   and plots as pictures in Ghostty; images and PDF pages (pdftoppm).

   *Decided:* formulas are set by `latex` and `dvipng`. The cockpit lays out
   diagrams and charts itself, and `typst` paints them. Only commands known to
   be harmless reach TeX. Whatever can't be drawn shows its source. A Markdown
   file may be a stranger's, so its links to files are shown as text.
4. **Agents tab:** cards (current tool with a masked input, status, time,
   tokens in and out, last message) folding to one line, and a timeline of
   agents in parallel. The permission log went to the Session tab (stage 11).

   *Decided:* the short command is `/subagents`, since `/agents` is Claude Code's
   own. A card says what its figures cover: the requests the cockpit saw, or the
   engine's own count for an agent that began before it.
5. **Human gate:** ask before deploys (`firebase deploy`, App Hosting
   rollouts, `gcloud run deploy`), migrations (drizzle-kit, alembic), pushes to
   main and publishes, hardest when the target is production. Auto mode can't
   approve a mod's ask. Plus the **secret redactor**: credential-shaped strings
   are masked in tool output before the model reads them (Firebase web keys
   are public by design).

   *Decided:* the gate never answers "allow". When the target is production, or
   isn't known, the cockpit asks before Claude Code's own prompt does, by the
   target's name: Yes, No or Chat about it. Typing the name, or going down to the
   choice that held it, was a chore at every merge. Yes stands first, and a stray
   Enter there still meets Claude Code's own prompt. A call nobody can be asked
   about is refused. A task (`npm run …`, `make …`) or a shell script is judged by
   what it runs, a script in another language by its name.
   Text the gate can't follow is asked about only when it names an act: a gate
   that stops ordinary commands gets turned off. A gate that breaks denies; a
   redactor that breaks hides the whole output. The redactor doesn't screen what
   the person types or what Claude writes.
6. **Services tab:** the current project only. App Hosting backends and
   rollouts, Cloud Functions (triggers, next runs), Cloud Run services, Hosting
   releases and channels, Vercel deployments, and GitHub Actions runs (Enter
   on a failure starts Claude on it), with health checks. It reads with the
   folder's own account; prod is marked; it polls every minute when idle,
   every 10 s while building, and not at all when hidden.

   *Decided:* health checks are off until asked for, since a request wakes a
   service scaled to zero, and functions are never checked. A read that fails
   keeps its last answer, with its age and the reason, and waits longer each
   time. Any failure can be handed to Claude, not only a CI run. The project and
   account are read again each minute while the tab shows, and CI runs are those
   of the folder's `origin`.
7. **Timeline tab:** each point offers "restore files to here" (snapshots in
   a separate git store under `~/.local/state`, never in the repo's refs;
   untracked secret-looking files skipped) and "fork the conversation from
   here".

   *Decided:* secret-looking files are left out whether git tracks them or not.
   A restore lists what it would change, saves what is there as a point of its
   own, reads everything back, and tells Claude which files changed. It refuses
   while Claude, a subagent or a background command could still write. `/clear`
   and `/resume` start a list of their own. A turn's first tool waits for the
   snapshot, 8 seconds at most. A `claude -p` run takes none. Empty folders aren't
   kept.
8. **Stack tab:** what's live in the repo (skills, agents, hooks, MCP servers,
   plugins, settings, memory, output style) by scope and precedence, marked
   active, shadowed or off.

   *Decided:* the engine's word comes first. Definition files only show what it
   passed over, and where a thing is defined. A command is shown only as far as
   it is known to be harmless.
   Each row says whether it is from this repo or global, and what a plugin brings
   counts as from where that plugin is set on. A title counts the repo's own.
9. **Cache and usage tab:** cache read, write and new per request, and a
   countdown to expiry from the reported usage.

   *Decided:* a request lost the cache when it read less than half of what the
   one before had cached. Subagents' requests are counted apart. The band warns
   only while Claude is idle, and only about a cache large enough to miss.
10. **Handoffs tab:** the work left for another session, each piece a note that
    any agent can write and read.

    *Decided:* a note in `.agents/handoffs/` of any of the project's checkouts
    is open until it is deleted, which the change that finishes its work does.
    Nothing else says that it is done, so the tab doesn't either. The notes that
    `/cockpit-handoff facts` writes to
    `~/.claude/handoffs/`, for when Claude can't be asked, are folded away after
    a week. Claude is told what a handoff is only where the person's own words
    ask for one, so it costs no other prompt anything.

    A session is started only by the person's press, and it is theirs: the
    command is typed into their own shell, in a new tab of Ghostty or a window of
    tmux. Where neither is there, it is copied.

    Below the notes stand the repository's plans, with a bar and the next step.
    *Decided:* how far a plan is, is how many of its boxes are ticked in this
    checkout's file, and nothing else. Git finds the files, so what it ignores
    stays out. One without boxes can't say how far it is, and isn't listed.
11. **Session tab:** what the session runs on, the questions that wait for the
    person, what was allowed, asked and refused, the advisor, the last turn and
    a log. The idea of one card with boxes joined by moving dots is
    scasella/claude-flightdeck's (MIT); the code is ours.

    *Decided:* a question is taken from the end of Claude's message: any in its
    last paragraph, and before that only one that a paragraph or a list item
    ends on. Nobody can tell whether it was answered, so one stays until the
    person ticks it off, and says when they have written since. Nothing is sent
    to Claude but by a press.

    The log of verdicts stands above the gate, reads the answer on its way up
    and never changes it. It names who settled an ask only where the engine told.
    The advisor that the API runs is told of once its request has ended, so only
    an advisor agent shows while it works. The cost of a turn is the session's
    after it less the session's before, so work of an agent that goes on in the
    background counts for the turn it was priced in.

## Testing

`claude plugin test .` (unit tests of the pure logic, plus mounted tests on the
terminal and desktop surfaces), `claude plugin validate .`, and a `tsc` type
check. `tests/folder-env.sh` tests the script that writes the session
record, in bash and in zsh.
