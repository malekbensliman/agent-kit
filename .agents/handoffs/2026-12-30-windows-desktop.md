# Make the cockpit work in the Claude desktop app on Windows

## Goal

The cockpit works in a local session of the Claude desktop app on a Windows PC, as it
does in the one on a Mac. Nobody has run it on Windows yet.

## Where things stand

- Nothing is built. This branch, `windows-desktop`, holds this note alone, on top of
  `main` at `d0b8ad0` (#15).
- What follows comes from reading the code and Anthropic's docs on 30 December 2026,
  not from a run on Windows.
- In the Mac desktop app the owner has seen the sidebar and its cards work.

## What was decided, and why

- **Native Windows, not WSL.** The Windows desktop app can run a session in WSL 2, but
  plugins aren't available there: https://code.claude.com/docs/en/desktop-wsl.md. WSL
  stays the way for a terminal on Windows. It is Linux, which the checks already run on.
- **No Windows machine on GitHub as the first step.** That was the first idea, and it
  would prove little: the tests stand in for the disk, git and the engine, and their
  paths are all like `/work/repo`. They would pass there and say nothing about `C:\`.
- **One pull request where it can be,** and one question to the owner at the end. They
  prefer that to many small ones.

## What to do

1. **Find out how Claude Code spells paths on Windows:** `$.session.cwd()`, a tool's
   `file_path`, and what `$.fs` takes. The types don't say. git answers with `C:/…`.
   Which variable names the home folder there is open too: `HOME` may not be set, and
   `USERPROFILE` is Windows' own.
2. **Give the tests a Windows world:** the root and the home in `tests/timeline-world.ts`
   as `C:\…`, and the same for the Files tab. This runs on a Mac, and gives the real list
   of what breaks.
3. **Make one shared path helper** in `hooks/shared/` that knows both kinds, and use it
   where a full path is taken to start with `/`. 31 files in `hooks/` handle paths by `/`.
   These matter first:
   - `hooks/shared/engine.ts:194` (`folder`, under `stateHome`): no home folder is found,
     so no snapshots and no pictures.
   - `hooks/timeline/git.ts:199` and `:215`, `hooks/timeline/flow.ts:184`: the Timeline
     finds no repository and no place for its store.
   - `hooks/files/model.ts:31` and `:45`, `hooks/files/activity.ts:45`: the Files tab
     can't tell that a file Claude reads or edits is in the project.
   - `hooks/view/model.ts:13`, `:41` and `:51`, `hooks/view/typeset.ts:84`.
   - The gate's folders: `hooks/gate/calls.ts`, `resolve.ts` and `bodies.ts`.
4. **The startup script:** `hooks/hooks.json` runs `bash …/folder-env.sh` at each start.
   Without Git for Windows there may be no `bash`, so the hook would fail each time. It
   only helps where mise is installed, so doing nothing there is a fine answer.
5. **Opening a file:** `hooks/files/open.ts:61` runs the Mac's `open`.
6. **Skills:** `worktree-clean` is a bash script. Say so in its text, or leave it.
7. **The README:** add how to install on Windows, once somebody has seen it work.

Can wait: "Start in a new tab" (`hooks/handoffs/start.ts`) knows Ghostty and tmux, and
elsewhere it copies the command. Fork is for the terminal only.

## Watch out for

- The gate already reads PowerShell and `cmd /c`. When it can't read something it asks. A
  change to its paths must not let through what asks today.
- Read "What the engine refuses" in `plugins/cockpit/AGENTS.md` before you change a hook.
  One mistake there turns the whole plugin off.
- `$.state` starts over at a `/clear`, a resume and a fork (#15).
- This repository is public: no private project names or personal details in it.
- Run `bash check.sh` alone. Its suite has timing tests, and takes about two minutes.
- `.claude-plugin/types` isn't in git. It is copied into this worktree. A new worktree
  needs its own copy.

## How to tell that it is finished

- The tests with Windows paths pass, and so does all of `bash check.sh`.
- Somebody with a Windows PC has opened a local session in the desktop app and seen the
  sidebar, a file marked as Claude edits it, a restore from the Timeline, and the gate's
  question before a deploy. An empty project with a script that only prints will do.
- The README says how to install it there.
- The last pull request deletes this note.

## Also open: issue #4, "To try live"

Separate from Windows, and each needs a real screen:

- A new Ghostty tab from the Handoffs tab: `/cockpit-handoff facts`, then
  `/cockpit handoffs` and **Start in a new tab**.
- The Services tab in a project that uses Google or Vercel.
- The gate in bypass mode. Ask the owner first: they were asked twice and haven't said
  yes. Use a throwaway folder whose deploy script only prints.
- The phone. The plugin types name a "Mods sheet" in the mobile app, and the online docs
  don't. The drawing tests pass with `mobile` as the surface. Nobody has looked at a real
  one: `/remote-control`, then the session in the Claude app.
