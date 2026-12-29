"""Check the session-search skill's script against fixture transcripts.

Builds a throwaway CLAUDE_CONFIG_DIR, so no real transcript is read.
Run: uv run --no-project --python '>=3.11' python -m unittest discover -s tests -p 'session_search_test.py'
"""

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

SCRIPT = (
    Path(__file__).resolve().parents[1]
    / "skills/session-search/scripts/session-search.py"
)
S1, S2, S3, S4, S6, CUR = (
    f"{d * 8}-{d * 4}-4{d * 3}-8{d * 3}-{d * 12}" for d in "12346c"
)


def user(when, text, **extra):
    return {
        "type": "user",
        "timestamp": when,
        "message": {"role": "user", "content": text},
        **extra,
    }


def claude(when, *blocks):
    return {
        "type": "assistant",
        "timestamp": when,
        "message": {"role": "assistant", "content": list(blocks)},
    }


class SessionSearchTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp()).resolve()
        cls.alpha = cls.tmp / "work/alpha"
        (cls.alpha / "sub").mkdir(parents=True)
        (cls.tmp / "work/beta").mkdir(parents=True)
        (cls.tmp / "home").mkdir()
        subprocess.run(["git", "init", "-q", str(cls.alpha)], check=True)
        gone = cls.alpha / ".claude/worktrees/wt1"  # a worktree since removed
        sessions = {
            (cls.alpha, S1): [
                {"type": "ai-title", "aiTitle": "Zellij timeout fix"},
                user("2026-12-01T12:00:00Z", "How do I fix the zellij timeout?"),
                claude(
                    "2026-12-01T12:01:00Z",
                    {"type": "thinking", "thinking": "maybe frobnicate the config"},
                    {"type": "text", "text": "Raise the timeout in config.kdl."},
                ),
                claude(
                    "2026-12-01T12:02:00Z",
                    {
                        "type": "tool_use",
                        "name": "Bash",
                        "input": {"command": "brew upgrade zellij"},
                    },
                ),
                user(
                    "2026-12-01T12:02:30Z",
                    [{"type": "tool_result", "content": "zellij 0.43 installed"}],
                ),
                user(
                    "2026-12-01T12:03:00Z", "Caveat: metaword was injected", isMeta=True
                ),
                {"type": "pr-link", "prNumber": 12},
                "{not json",
                user("2026-12-01T12:05:00Z", "<command-name>/doctor</command-name>"),
            ],
            (cls.alpha, S2): [
                {"type": "ai-title", "aiTitle": "Ghostty terminal"},
                {"type": "agent-name", "agentName": "ghostty setup"},
                user("2026-12-10T12:00:00Z", "Set up ghostty please"),
                claude(
                    "2026-12-10T12:01:00Z",
                    {"type": "text", "text": "Done: ghostty config written."},
                ),
            ],
            (cls.alpha, CUR): [
                user("2026-12-12T12:00:00Z", "find the session about zellij")
            ],
            (gone, S4): [
                {"type": "custom-title", "customTitle": "wt zellij"},
                user("2026-12-05T12:00:00Z", "zellij inside the worktree"),
            ],
            (cls.tmp / "work/beta", S3): [
                user("2026-11-20T12:00:00Z", "zellij layout question")
            ],
            (cls.tmp / "work/deleted", S6): [
                user("2026-11-15T12:00:00Z", "an old idea")
            ],
        }
        for (cwd, sid), entries in sessions.items():
            folder = (
                cls.tmp / "config/projects" / re.sub(r"[^A-Za-z0-9]", "-", str(cwd))
            )
            folder.mkdir(parents=True, exist_ok=True)
            lines = []
            for e in entries:
                if isinstance(e, dict):
                    e = {"sessionId": sid, **e}
                    if e["type"] in ("user", "assistant"):
                        e.update(cwd=str(cwd), gitBranch="main")
                lines.append(e if isinstance(e, str) else json.dumps(e))
            path = folder / f"{sid}.jsonl"
            path.write_text("\n".join(lines) + "\n")
            last = max(
                str(e["timestamp"])
                for e in entries
                if isinstance(e, dict) and "timestamp" in e
            )
            stamp = datetime.fromisoformat(last).timestamp()
            os.utime(path, (stamp, stamp))

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp)

    def run_search(self, *args, cwd=None, config="config"):
        env = {
            **os.environ,
            "CLAUDE_CONFIG_DIR": str(self.tmp / config),
            "CLAUDE_CODE_SESSION_ID": CUR,
            "HOME": str(self.tmp / "home"),
            "TZ": "UTC",
        }
        return subprocess.run(
            [sys.executable, str(SCRIPT), *args],
            check=False,
            capture_output=True,
            text=True,
            env=env,
            cwd=cwd or self.tmp,
        )

    def ids(self, *args, **kw):
        return re.findall(
            r"^(\S{36})  ", self.run_search(*args, **kw).stdout, re.MULTILINE
        )

    def test_keyword_newest_first_skipping_current(self):
        r = self.run_search("zellij")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(
            re.findall(r"^(\S{36})  ", r.stdout, re.MULTILINE), [S4, S1, S3]
        )
        self.assertIn(f"skipping this session, {CUR[:8]}", r.stdout)

    def test_every_term_must_appear(self):
        self.assertEqual(self.ids("zellij", "timeout"), [S1])
        self.assertEqual(self.ids("ZELLIJ", "Config.KDL"), [S1])
        self.assertEqual(
            self.ids("ghostty", "terminal"), [S2]
        )  # "terminal" is only in its title

    def test_project_filter(self):
        self.assertEqual(self.ids("zellij", "--project", "alpha"), [S4, S1])
        self.assertEqual(self.ids("zellij", "--project", str(self.alpha)), [S4, S1])
        self.assertEqual(self.ids("zellij", "--project", "work/beta"), [S3])

    def test_project_dot_is_this_repo_with_its_worktrees(self):
        self.assertEqual(
            self.ids("zellij", "--project", ".", cwd=self.alpha / "sub"), [S4, S1]
        )
        self.assertEqual(
            self.ids("zellij", "--project", ".", cwd=self.tmp / "work/beta"), [S3]
        )

    def test_tool_calls_thinking_and_meta(self):
        self.assertEqual(self.ids("brew"), [])
        self.assertEqual(self.ids("brew", "--all"), [S1])
        self.assertEqual(self.ids("0.43", "--all"), [S1])
        self.assertEqual(self.ids("frobnicate"), [])
        self.assertEqual(self.ids("frobnicate", "--all"), [S1])
        self.assertEqual(self.ids("metaword", "--all"), [])

    def test_dates(self):
        self.assertEqual(self.ids("--since", "2026-12-04"), [S2, S4])
        self.assertEqual(self.ids("--until", "2026-11-30"), [S3, S6])
        self.assertEqual(self.ids("--until", "2026-12-01"), [S1, S3, S6])
        self.assertEqual(
            self.ids("zellij", "--since", "2026-12-02", "--until", "2026-12-06"), [S4]
        )
        self.assertEqual(self.ids("--since", "20000d"), [S2, S4, S1, S3, S6])
        self.assertEqual(self.run_search("--since", "nope").returncode, 2)

    def test_titles_resume_and_details(self):
        out = self.run_search("--limit", "9").stdout
        self.assertIn(f"{S1}  Zellij timeout fix", out)
        self.assertIn(f"{S2}  ghostty setup", out)
        self.assertIn(f"{S3}  zellij layout question", out)
        self.assertIn(f"{S4}  wt zellij", out)
        self.assertIn(f"  resume  cd {self.alpha} && claude --resume {S1}", out)
        self.assertIn(
            f"  resume  cd {self.alpha} && claude --resume {S4}   (its worktree is gone)",
            out,
        )
        self.assertIn(f"  resume  claude --resume {S6}   (its folder is gone)", out)
        self.assertIn("  PRs     #12", out)
        self.assertIn("2026-12-01 12:00 → 2026-12-01 12:05 (2 prompts)", out)
        self.assertIn(f"  file    {self.tmp}/config/projects/", out)

    def test_matches_and_limit(self):
        out = self.run_search("zellij", "timeout").stdout
        self.assertRegex(
            out, r"  you     12-01 12:00  How do I fix the zellij timeout\?"
        )
        self.assertRegex(out, r"  claude  12-01 12:01  Raise the timeout")
        one = self.run_search("zellij", "timeout", "--matches", "1").stdout
        self.assertEqual(len(re.findall(r"^  (?:you|claude) ", one, re.MULTILINE)), 1)
        out = self.run_search("zellij", "--limit", "1").stdout
        self.assertEqual(re.findall(r"^(\S{36})  ", out, re.MULTILINE), [S4])
        self.assertIn("stopped at --limit 1", out)
        self.assertEqual(self.run_search("zellij", "--limit", "0").returncode, 2)
        doctor = self.run_search("doctor").stdout  # tags are dropped from snippets
        self.assertRegex(doctor, r"\n  you     12-01 12:05  /doctor\n")

    def test_nothing_found(self):
        r = self.run_search("no-such-words-anywhere")
        self.assertEqual(r.returncode, 1)
        self.assertIn("No sessions match", r.stdout)
        self.assertEqual(self.run_search("zellij", config="missing").returncode, 1)


if __name__ == "__main__":
    unittest.main()
