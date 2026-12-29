#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# ///
"""Search past Claude Code sessions by keyword, date and project.

Reads the transcripts Claude Code keeps in $CLAUDE_CONFIG_DIR/projects (default
~/.claude/projects) and prints each matching session with its id and the
command that resumes it. The session-search skill (../SKILL.md) says how
agents use it. The transcript format is internal to Claude Code and changes
between versions, so every field is read defensively.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import subprocess
import sys
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path

EPOCH = datetime.fromtimestamp(0).astimezone()
# Entry types that name a session, by precedence, and the field with the name.
NAMES = {
    "custom-title": "customTitle",
    "agent-name": "agentName",
    "ai-title": "aiTitle",
    "summary": "summary",
}


def positive(text: str) -> int:
    if not text.isdigit() or int(text) < 1:
        raise argparse.ArgumentTypeError(f"not a positive whole number: {text!r}")
    return int(text)


def parse_when(text: str, end: bool = False) -> datetime:
    """YYYY-MM-DD (a local day), an ISO date-time, or Nd for N days ago."""
    if m := re.fullmatch(r"(\d+)d", text):
        return datetime.now().astimezone() - timedelta(days=int(m.group(1)))
    try:
        when = datetime.fromisoformat(text)
    except ValueError:
        raise argparse.ArgumentTypeError(f"not a date: {text!r} (use YYYY-MM-DD or 7d)")
    when = when.astimezone() if when.tzinfo is None else when
    if end and len(text) == 10:  # --until a day takes in the whole day
        when += timedelta(days=1)
    return when


def folder_key(text: str) -> str:
    """How Claude Code names a project folder: non-alphanumerics become '-'."""
    return re.sub(r"[^A-Za-z0-9]", "-", text).casefold()


def project_key(value: str) -> str:
    """--project as a folder-name fragment. '.' is this repo, worktrees included."""
    if value == ".":
        here = Path.cwd()
        try:
            common = subprocess.run(
                ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],
                capture_output=True,
                text=True,
                check=True,
            ).stdout.strip()
            value = str(Path(common).parent if Path(common).name == ".git" else here)
        except (OSError, subprocess.CalledProcessError):
            value = str(here)
    elif value.startswith(("~", "/", "./", "../")):
        value = str(Path(value).expanduser().resolve())
    return folder_key(value)


def when_of(entry: dict) -> datetime | None:
    try:
        return datetime.fromisoformat(entry["timestamp"]).astimezone()
    except (KeyError, TypeError, ValueError):
        return None


def flatten(content) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(b.get("text") or "" for b in content if isinstance(b, dict))
    return ""


def texts(entry: dict, everything: bool):
    """(role, text) pairs from a user or assistant entry."""
    content = (entry.get("message") or {}).get("content")
    role = "you" if entry.get("type") == "user" else "claude"
    if isinstance(content, str):
        yield role, content
        return
    for block in content if isinstance(content, list) else []:
        kind = block.get("type") if isinstance(block, dict) else None
        if kind == "text":
            yield role, block.get("text") or ""
        elif not everything:
            continue
        elif kind == "thinking":
            yield "claude", block.get("thinking") or ""
        elif kind == "tool_use":
            yield "tool", json.dumps(block.get("input"), ensure_ascii=False)
        elif kind == "tool_result":
            yield "tool", flatten(block.get("content"))


@dataclass
class Session:
    path: Path
    names: dict = field(default_factory=dict)
    prs: set = field(default_factory=set)
    cwd: str = ""
    branch: str = ""
    first: datetime | None = None
    last: datetime | None = None
    active: bool = False  # has a message inside --since/--until
    last_in_window: datetime = EPOCH
    prompts: int = 0
    first_prompt: str = ""
    found: set = field(default_factory=set)
    hits: list = field(default_factory=list)  # (terms matched, when, role, text)

    @property
    def title(self) -> str:
        for kind in NAMES:
            if self.names.get(kind):
                return " ".join(str(self.names[kind]).split())
        return self.first_prompt or "(no prompt)"


def read_session(
    path: Path, terms: list[str], since, until, everything: bool
) -> Session | None:
    try:
        data = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    # Cheap skip of files without the terms. JSON escapes quotes and
    # backslashes, so terms with those can't be checked on the raw text.
    raw = [t for t in terms if '"' not in t and "\\" not in t]
    if raw:
        low = data.casefold()
        if not all(t in low for t in raw):
            return None
    s = Session(path)
    for line in data.split("\n"):
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if not isinstance(e, dict):
            continue
        kind = e.get("type")
        if kind in NAMES:
            s.names[kind] = e.get(NAMES[kind])
        elif kind == "pr-link" and isinstance(e.get("prNumber"), int):
            s.prs.add(e["prNumber"])
        if kind not in ("user", "assistant") or e.get("isMeta"):
            continue
        s.cwd = e.get("cwd") or s.cwd
        s.branch = e.get("gitBranch") or s.branch
        when = when_of(e)
        if when:
            s.first = min(s.first or when, when)
            s.last = max(s.last or when, when)
        pairs = list(texts(e, everything))
        mine = [text for role, text in pairs if role == "you"]
        if kind == "user" and mine:
            s.prompts += 1
            if not s.first_prompt:
                prompt = " ".join(re.sub(r"<[^>]*>", " ", mine[0]).split())
                s.first_prompt = prompt[:70] + ("…" if len(prompt) > 70 else "")
        if when and ((since and when < since) or (until and when >= until)):
            continue
        s.active = True
        s.last_in_window = max(s.last_in_window, when or EPOCH)
        for role, text in pairs:
            low = text.casefold()
            matched = [t for t in terms if t in low]
            if matched:
                s.found.update(matched)
                s.hits.append((len(matched), when, role, text))
    names = " ".join(str(v) for v in s.names.values() if v).casefold()
    s.found.update(t for t in terms if t in names)  # titles count too
    if not s.active or len(s.found) < len(set(terms)):
        return None
    return s


def snippet(text: str, terms: list[str], width: int = 150) -> str:
    flat = " ".join(re.sub(r"</?[A-Za-z][\w-]*(?:\s[^<>]*)?>", " ", text).split())
    low = flat.casefold()
    pos = min((low.find(t) for t in terms if t in low), default=0)
    start = max(0, pos - 40)
    end = start + width
    return ("…" if start else "") + flat[start:end] + ("…" if end < len(flat) else "")


def short(path: str) -> str:
    home = str(Path.home())
    return (
        "~" + path[len(home) :] if path == home or path.startswith(home + "/") else path
    )


def show(s: Session, terms: list[str], matches: int) -> None:
    sid = s.path.stem
    stamp = "%Y-%m-%d %H:%M"
    span = f"{s.first:{stamp}} → {s.last:{stamp}}" if s.first and s.last else "unknown"
    print(f"{sid}  {s.title}")
    print(f"  when    {span} ({s.prompts} prompt{'s' if s.prompts != 1 else ''})")
    if s.cwd:
        print(f"  where   {s.cwd}" + (f" (branch {s.branch})" if s.branch else ""))
    # A worktree session whose worktree is gone resumes from the main checkout.
    repo = (
        s.cwd.split("/.claude/worktrees/")[0] if "/.claude/worktrees/" in s.cwd else ""
    )
    if s.cwd and Path(s.cwd).is_dir():
        print(f"  resume  cd {shlex.quote(s.cwd)} && claude --resume {sid}")
    elif repo and Path(repo).is_dir():
        print(
            f"  resume  cd {shlex.quote(repo)} && claude --resume {sid}   (its worktree is gone)"
        )
    else:
        print(
            f"  resume  claude --resume {sid}"
            + ("   (its folder is gone)" if s.cwd else "")
        )
    if s.prs:
        print("  PRs     " + ", ".join(f"#{n}" for n in sorted(s.prs)))
    print(f"  file    {short(str(s.path))}")
    best = sorted(s.hits, key=lambda h: (-h[0], h[1] or EPOCH))[:matches]
    for _, when, role, text in sorted(best, key=lambda h: h[1] or EPOCH):
        print(
            f"  {role:<7} {when:%m-%d %H:%M}  {snippet(text, terms)}"
            if when
            else f"  {role:<7} {snippet(text, terms)}"
        )
    print()


def main() -> int:
    ap = argparse.ArgumentParser(
        prog="session-search",
        description="Search past Claude Code sessions. Every TERM must appear in a "
        "session (case-insensitive); with no TERM, list sessions.",
    )
    ap.add_argument("terms", nargs="*", metavar="TERM")
    ap.add_argument(
        "--project",
        metavar="TEXT",
        help="part of the session's folder path; '.' is this repo and its worktrees",
    )
    ap.add_argument(
        "--since", type=parse_when, metavar="DATE", help="YYYY-MM-DD or Nd (N days ago)"
    )
    ap.add_argument(
        "--until",
        type=lambda t: parse_when(t, end=True),
        metavar="DATE",
        help="YYYY-MM-DD (that whole day) or Nd",
    )
    ap.add_argument(
        "--all",
        action="store_true",
        help="also search tool calls, tool output and thinking",
    )
    ap.add_argument(
        "--limit",
        type=positive,
        default=10,
        metavar="N",
        help="sessions to show (default 10)",
    )
    ap.add_argument(
        "--matches",
        type=positive,
        default=3,
        metavar="N",
        help="matching messages per session (default 3)",
    )
    args = ap.parse_args()

    terms = [t.casefold() for t in args.terms if t.strip()]
    root = (
        Path(os.environ.get("CLAUDE_CONFIG_DIR") or "~/.claude").expanduser()
        / "projects"
    )
    key = project_key(args.project) if args.project else ""
    current = os.environ.get("CLAUDE_CODE_SESSION_ID", "")
    files = []
    for folder in root.iterdir() if root.is_dir() else []:
        if not folder.is_dir() or key not in folder.name.casefold():
            continue
        for f in folder.glob("*.jsonl"):
            try:
                mtime = f.stat().st_mtime
            except OSError:
                continue
            if f.stem != current and not (
                args.since and mtime < args.since.timestamp()
            ):
                files.append((mtime, f))
    found = []
    for _, f in sorted(files, key=lambda x: x[0], reverse=True):
        if s := read_session(f, terms, args.since, args.until, args.all):
            found.append(s)
            if len(found) >= args.limit:
                break
    skipped = f" (skipping this session, {current[:8]})" if current else ""
    if not found:
        print(f"No sessions match in {short(str(root))}{skipped}.")
        return 1
    more = f"; stopped at --limit {args.limit}" if len(found) >= args.limit else ""
    print(
        f"{len(found)} session{'s' if len(found) != 1 else ''}, newest first{more}{skipped}:\n"
    )
    for s in sorted(found, key=lambda s: s.last_in_window, reverse=True):
        show(s, terms, args.matches)
    return 0


if __name__ == "__main__":
    sys.exit(main())
