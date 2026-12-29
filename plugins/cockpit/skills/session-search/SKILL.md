---
name: session-search
description: Use when the user wants to find or reopen a past Claude Code session, such as "which session did X", "find where we discussed Y", "resume the chat about Z" or "what did we decide last week about...", or when picking up work that another session or agent did on this machine.
---

# session-search

Searches the transcripts Claude Code keeps on this machine. For each matching
session it prints the id, title, dates, folder, linked PRs, the matching lines
and the command that resumes it. Run it as:

```bash
uv run --no-project --script "${CLAUDE_SKILL_DIR}/scripts/session-search.py" [TERM ...] [options]
```

## Examples

| The user asks | Arguments |
|---|---|
| where did we set up Ghostty? | `ghostty` |
| the zellij timeout, in this repo | `zellij timeout --project .` |
| last week's sessions in the webshop project | `--project webshop --since 7d` |
| when did a session run `brew bundle`? | `"brew bundle" --all` |

- Every TERM must appear in the session's title or text, in any case. Quote a
  phrase to keep it together. With no TERM it lists sessions.
- `--project` matches part of the session's folder path. `.` is the current
  repo, its worktrees included.
- `--since` and `--until` take `YYYY-MM-DD` (a whole local day) or `Nd` (N days
  ago).
- `--all` also searches tool calls, tool output and thinking. By default only
  what the user and Claude wrote is searched.
- `--limit` (default 10) caps the sessions, `--matches` (default 3) the lines
  shown for each.

## Then

Give the user the best matches: title, dates, session id, and the `resume` line
exactly as printed. To see more of one session, search again with narrower
terms or a higher `--matches`.

## Limits

- The session you are in is skipped, since it would match your own query.
- Claude Code deletes transcripts after 30 days by default
  (`cleanupPeriodDays`), so older sessions can't be found.
- Only main sessions are searched, not subagent transcripts, and not Codex
  sessions.
- The transcript format is internal to Claude Code and changes between
  versions. If results look wrong after an update, check the script against a
  current transcript.
