"""Check the publication-audit scan against tricky repositories, in a sandbox.

Run: uv run --no-project --python '>=3.11' python -m unittest discover -s tests -p 'publication_audit_test.py'
"""

import contextlib
import importlib.util
import io
import os
import secrets
import shutil
import string
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

REPO = Path(__file__).resolve().parents[1]
SCRIPT = REPO / "skills/publication-audit/scripts/audit.py"
SPEC = importlib.util.spec_from_file_location("audit", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
sys.dont_write_bytecode = True  # no __pycache__ in the skill's folder
AUDIT = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(AUDIT)
ISOLATED = {"GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
AUDIT.GIT_ENV.update(ISOLATED)  # the user's git config stays out of the results
HAS_GITLEAKS = shutil.which("gitleaks") is not None


def email(user):
    """Built at run time, so this file itself holds no address for an audit to find."""
    return f"{user}@school.edu"


def git(repo, *args, data=None):
    env = {**os.environ, **ISOLATED, "GIT_OPTIONAL_LOCKS": "0"}  # status won't write
    env |= {"GIT_AUTHOR_NAME": "Test", "GIT_COMMITTER_NAME": "Test"}
    env |= {"GIT_AUTHOR_EMAIL": "1+test@users.noreply.github.com"}
    env |= {"GIT_COMMITTER_EMAIL": "1+test@users.noreply.github.com"}
    cmd = ["git", "-C", str(repo), *args]
    return subprocess.run(
        cmd, input=data, capture_output=True, check=True, env=env
    ).stdout


def new_repo(path):
    git(path.parent, "init", "-q", "-b", "main", path.name)
    return path


def write(repo, name, data):
    path = repo / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data if isinstance(data, bytes) else data.encode())


def commit(repo, message):
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", message)


def token():
    return (
        "ghp"
        + "_"
        + "".join(
            secrets.choice(string.ascii_letters + string.digits) for _ in range(36)
        )
    )


def office(members, method=zipfile.ZIP_DEFLATED):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", method) as z:
        for name, data in members:
            z.writestr(name, data)
    return buf.getvalue()


def audit(repo, *args):
    out = io.StringIO()
    argv = ["audit.py", str(repo), *args]
    with patch.object(sys, "argv", argv), contextlib.redirect_stdout(out):
        AUDIT.main()
    return out.getvalue()


class TrickyRepoTests(unittest.TestCase):
    """One repository built to fool the scan; the audit runs on it once."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        repo = cls.repo = new_repo(Path(cls.tmp.name) / "tricky")
        # Secrets the repository's own gitleaks allowlists would hide.
        write(repo, "a.py", f'TOKEN = "{token()}"\n')
        write(repo, "b.py", f'TOKEN = "{token()}"  # gitleaks:allow\n')
        write(repo, "c.py", f'TOKEN = "{token()}"\n')
        write(
            repo,
            ".gitleaks.toml",
            "[extend]\nuseDefault = true\n[allowlist]\npaths = ['''^a\\.py$''']\n",
        )
        # A file name whose line break spells out the .env blob's ID: asked for
        # by name, git would answer with the .env, for the next file read.
        write(repo, ".env", f"EMAIL={email('leak')}\n@~/env-was-read\n")
        env_blob = cls.env_blob = git(repo, "hash-object", ".env").decode().strip()
        write(repo, f".claude/x\n{env_blob}", f"contact {email('inj')}\n")
        write(repo, ".claude/y.md", "# notes\n")
        # Secret-named files where agent files live, and twins under other names.
        write(repo, ".claude/.env", "@~/claude-env-was-read\n")
        write(repo, "secrets.yml", f"contact {email('twin')}\n")
        write(repo, "!notes.txt", f"contact {email('twin')}\n")
        write(repo, "data.zip", f"contact {email('bin')}\n")  # sorts after data.txt
        write(repo, "data.txt", f"contact {email('bin')}\n")
        # Terminal escapes in a file name and in Office metadata, and a long name.
        write(repo, "\x1b[31mred.txt", f"contact {email('ansi')}\n")
        core = "<cp:coreProperties><dc:creator>Eve\x1b]0;pwned\x07</dc:creator></cp:coreProperties>"
        write(repo, "deck.pptx", office([("docProps/core.xml", core)]))
        write(repo, "n" * 200 + ".txt", f"contact {email('long')}\n")
        # An Office file with more zip members than the scan reads.
        parts = [
            (f"ppt/slides/slide{i}.xml", "<a/>") for i in range(AUDIT.MAX_PARTS + 1)
        ]
        write(repo, "many.pptx", office(parts))
        commit(repo, "tricky")
        head = git(repo, "rev-parse", "HEAD").decode().strip()
        write(repo, ".gitleaksignore", f"{head}:c.py:github-pat:1\n")
        git(repo, "rm", "-q", ".env")  # its blob now lives only in history
        commit(repo, "ignore c.py, drop .env")
        cls.before = cls.snapshot()
        cls.out = audit(repo)
        cls.after = cls.snapshot()

    @classmethod
    def snapshot(cls):
        index = (cls.repo / ".git" / "index").read_bytes()
        return (
            git(cls.repo, "status", "--porcelain"),
            git(cls.repo, "for-each-ref"),
            index,
        )

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    @unittest.skipUnless(HAS_GITLEAKS, "gitleaks isn't installed")
    def test_repo_allowlists_do_not_hide_secrets(self):
        for name in ("a.py", "b.py", "c.py"):
            self.assertIn(f"github-pat: {name} line 1", self.out)
        self.assertIn("were not applied", self.out)

    def test_file_names_cannot_reroute_blobs(self):
        self.assertNotIn("env-was-read", self.out)  # the .env stayed unopened
        self.assertNotIn("le…@school.edu", self.out)
        self.assertIn("in…@school.edu: .claude/x\\n", self.out)
        lines = self.out.splitlines()
        self.assertFalse([line for line in lines if line.startswith(self.env_blob)])

    def test_secret_named_files_are_never_read(self):
        self.assertNotIn("claude-env-was-read", self.out)
        self.assertIn("committed: .claude/.env", self.out)
        self.assertNotIn("- .claude/.env (", self.out)  # not listed as an agent file
        self.assertNotIn("tw…@school.edu", self.out)  # same blob as secrets.yml
        self.assertIn(
            "!notes.txt (same content as secrets.yml, never opened)", self.out
        )

    def test_binary_name_needs_every_path(self):
        self.assertIn("bi…@school.edu", self.out)  # also committed as data.txt

    def test_control_characters_are_escaped(self):
        self.assertNotIn("\x1b", self.out)
        self.assertNotIn("\x07", self.out)
        self.assertIn("\\x1b[31mred.txt", self.out)
        self.assertIn("Eve\\x1b]0;pwned\\x07", self.out)

    def test_long_values_are_cut(self):
        self.assertIn("lo…@school.edu", self.out)
        self.assertNotIn("n" * 200, self.out)

    def test_office_limit_is_reported(self):
        self.assertIn("many.pptx (Office file over the read limits)", self.out)

    def test_audit_changes_nothing(self):
        self.assertEqual(self.before, self.after)


class IsolationTests(unittest.TestCase):
    """Nothing in the repository's git directory runs a program or hides a file."""

    def test_replace_refs_show_the_real_objects(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = new_repo(Path(tmp) / "r")
            write(repo, "t.py", f"contact {email('real')}\n")
            commit(repo, "one")
            real = git(repo, "rev-parse", "HEAD:t.py").decode().strip()
            clean = git(repo, "hash-object", "-w", "--stdin", data=b"clean\n")
            git(repo, "replace", real, clean.decode().strip())
            out = audit(repo)
        self.assertIn("refs/replace/ hides objects", out)
        self.assertIn("re…@school.edu", out)

    @unittest.skipUnless(HAS_GITLEAKS, "gitleaks isn't installed")
    def test_config_attributes_and_ignore_files_have_no_say(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo, ran = new_repo(Path(tmp) / "r"), Path(tmp) / "ran"
            program = Path(tmp) / "run.sh"
            program.write_text(f"#!/bin/sh\ntouch '{ran}'\n")
            program.chmod(0o755)
            write(repo, "old.py", f'TOKEN = "{token()}"\n')
            commit(repo, "one")
            write(repo, "old.py", "TOKEN = None\n")
            write(repo, "new.py", f'TOKEN = "{token()}"\n')
            write(repo, ".gitattributes", "*.py binary\n")
            commit(repo, "two")
            tip = git(repo, "rev-parse", "HEAD").decode().strip()
            for key in ("diff.x.textconv", "diff.x.command", "diff.external"):
                git(repo, "config", key, str(program))
            for key in ("gpg.program", "core.fsmonitor", "core.pager"):
                git(repo, "config", key, str(program))
            git(repo, "config", "log.showSignature", "true")
            git(repo, "config", "color.ui", "always")
            git(repo, "config", "diff.submodule", "diff")
            write(repo, ".git/info/attributes", "*.py diff=x\n")
            write(repo, ".git/info/grafts", f"{tip}\n")  # hides the first commit
            write(repo, ".git/.gitleaksignore", f"{tip}:new.py:github-pat:1\n")
            allow = "[allowlist]\npaths = ['.*']\n"
            write(repo, ".git/.gitleaks.toml", allow)
            out = audit(repo)
            self.assertFalse(ran.exists())
        self.assertIn("github-pat: old.py line 1", out)
        self.assertIn("github-pat: new.py line 1", out)
        self.assertIn("2 commits", out)

    @unittest.skipUnless(HAS_GITLEAKS, "gitleaks isn't installed")
    def test_secret_added_by_a_merge(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = new_repo(Path(tmp) / "r")
            write(repo, "a.txt", "a\n")
            commit(repo, "one")
            git(repo, "switch", "-q", "-c", "side")
            write(repo, "b.txt", "b\n")
            commit(repo, "side")
            git(repo, "switch", "-q", "main")
            git(repo, "merge", "-q", "--no-ff", "--no-commit", "side")
            write(repo, "a.txt", f'TOKEN = "{token()}"\n')
            commit(repo, "merge")
            self.assertIn("github-pat: a.txt line 1", audit(repo))

    def test_sha256_and_linked_worktree(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "r"
            git(repo.parent, "init", "-q", "--object-format=sha256", "r")
            write(repo, "a.txt", f"contact {email('long')}\n")
            commit(repo, "one")
            git(repo, "worktree", "add", "-q", str(Path(tmp) / "wt"))
            for path in (repo, Path(tmp) / "wt"):
                self.assertIn("lo…@school.edu: a.txt:1", audit(path))

    def test_partial_clone_never_fetches(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = new_repo(Path(tmp) / "r")
            write(repo, "a.txt", "a\n")
            commit(repo, "one")
            git(repo, "config", "uploadpack.allowFilter", "true")
            part = Path(tmp) / "p.git"
            url = f"file://{repo}"
            git(repo, "clone", "-q", "--bare", "--filter=blob:none", url, str(part))
            ran, program = Path(tmp) / "ran", Path(tmp) / "up.sh"
            program.write_text(f"#!/bin/sh\ntouch '{ran}'\nexit 1\n")
            program.chmod(0o755)
            git(part, "config", "remote.origin.uploadpack", str(program))
            with self.assertRaisesRegex(SystemExit, "partial or damaged clone"):
                audit(part)
            self.assertFalse(ran.exists())


class NamesTests(unittest.TestCase):
    """A blob is judged by every path it was committed at."""

    def test_path_like_a_raw_record_hides_nothing(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = new_repo(Path(tmp) / "r")
            body = f"contact {email('raw')}\n"
            write(repo, "a.txt", body)
            commit(repo, "one")
            blob = git(repo, "rev-parse", "HEAD:a.txt").decode().strip()
            # Deleted later, so its record names no blob; its path is a fake record
            # that would swallow the real one after it, for z/.env.
            fake = f":100644 100644 {'0' * 40} {blob} M"
            write(repo, fake, "gone\n")
            commit(repo, "two")
            git(repo, "rm", "-q", "--", f":(literal){fake}")
            write(repo, "z/.env", body)
            commit(repo, "three")
            out = audit(repo)
        self.assertIn("a.txt (same content as z/.env, never opened)", out)
        self.assertNotIn("ra…@school.edu", out)

    def test_reader_is_chosen_by_every_name(self):
        core = "<x><dc:creator>Ada Office</dc:creator></x>"
        with tempfile.TemporaryDirectory() as tmp:
            repo = new_repo(Path(tmp) / "r")
            deck = office([("docProps/core.xml", core)])
            pdf = b"%PDF-1.7\n/Author (Ada Pdf)\n"
            for name, data in [("a.dat", deck), ("b.pptx", deck), ("c.dat", pdf)]:
                write(repo, name, data)
            write(repo, "d.pdf", pdf)
            write(repo, "e.pptx", f"contact {email('plain')}\n")  # not a zip
            write(repo, "f.docx", b"\xd0\xcf\x11\xe0\0\0")  # an encrypted one
            commit(repo, "one")
            out = audit(repo)
        self.assertIn("Ada Office", out)
        self.assertIn("Ada Pdf", out)
        self.assertIn("pl…@school.edu", out)
        self.assertIn("f.docx (not a readable Office file)", out)


class HonestTests(unittest.TestCase):
    """What the scan can't read or see, it says, or it stops."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name).resolve()
        self.repo = new_repo(self.tmp / "r")
        write(self.repo, "a.txt", "a\n")
        commit(self.repo, "one")

    @unittest.skipUnless(HAS_GITLEAKS, "gitleaks isn't installed")
    def test_secret_twin_is_not_opened_to_compare(self):
        line = f'TOKEN = "{token()}"\n'
        write(self.repo, "secrets.yml", line)
        write(self.repo, "notes.txt", line)
        commit(self.repo, "two")
        blob = git(self.repo, "rev-parse", "HEAD:notes.txt").decode().strip()
        opened, real = [], AUDIT.read_blobs

        def spy(root, shas):
            for sha, data in real(root, shas):
                opened.append(sha)
                yield sha, data

        with patch.object(AUDIT, "read_blobs", spy):
            out = audit(self.repo)
        self.assertNotIn(blob, opened)
        self.assertIn("so not opened to compare", out)

    def test_old_git_is_refused(self):
        refused = self.assertRaisesRegex(SystemExit, "needs git 99.0")
        with patch.object(AUDIT, "MIN_GIT", (99, 0)), refused:
            audit(self.repo)

    def test_corrupt_blob_stops_the_audit(self):
        write(self.repo, "big.txt", secrets.token_hex(200_000))
        commit(self.repo, "two")
        blob = git(self.repo, "rev-parse", "HEAD:big.txt").decode().strip()
        path = self.repo / ".git/objects" / blob[:2] / blob[2:]
        raw = bytearray(path.read_bytes())
        raw[len(raw) // 2 : len(raw) // 2 + 200] = bytes(200)
        path.chmod(0o644)
        path.write_bytes(raw)
        for shas in ([blob], [blob, blob]):  # last, and with more to ask for
            with self.assertRaisesRegex(SystemExit, "partial or damaged clone"):
                list(AUDIT.read_blobs(str(self.repo), shas))

    def test_many_empty_lines_do_not_hang(self):
        lines = "\n" * 300_000
        for name in ("LICENSE", "CLAUDE.md", ".github/workflows/w.yml"):
            write(self.repo, name, lines)
        write(self.repo, "pyproject.toml", lines + "# end\n")
        commit(self.repo, "two")
        self.assertIn("LICENSE: not recognised", audit(self.repo))

    def test_files_over_the_limit_are_not_read(self):
        write(self.repo, "CLAUDE.md", "@~/private/notes.md\n" * 20)
        commit(self.repo, "two")
        with patch.object(AUDIT, "MAX_READ", 100):
            out = audit(self.repo)
        self.assertIn("CLAUDE.md: not read", out)
        self.assertNotIn("private/notes", out)

    def test_shallow_clone_is_reported(self):
        write(self.repo, "b.txt", "b\n")
        commit(self.repo, "two")
        git(self.tmp, "clone", "-q", "--depth", "1", f"file://{self.repo}", "s")
        self.assertIn("NOT CHECKED: this is a shallow clone", audit(self.tmp / "s"))
        self.assertNotIn("shallow", audit(self.repo))

    def test_secret_name_in_a_tagged_tree(self):
        data = f"contact {email('tagged')}\n".encode()
        blob = git(self.repo, "hash-object", "-w", "--stdin", data=data)
        entry = f"100644 blob {blob.decode().strip()}\t"
        listing = f"{entry}a.txt\n{entry}z.env\n".encode()
        tree = git(self.repo, "mktree", data=listing).decode().strip()
        for args in (["light", tree], ["-a", "-m", "x", "annotated", tree]):
            with self.subTest(tag=args[0]):
                git(self.repo, "tag", *args)
                out = audit(self.repo)
                git(self.repo, "tag", "-d", args[-2])
                self.assertNotIn("ta…@school.edu", out)
                self.assertIn("in history (deleted since): z.env", out)

    @unittest.skipUnless(HAS_GITLEAKS, "gitleaks isn't installed")
    def test_files_only_a_tag_holds_are_not_called_clean(self):
        self.assertNotIn("NOT CHECKED", audit(self.repo))
        data = f'TOKEN = "{token()}"\n'.encode()
        blob = git(self.repo, "hash-object", "-w", "--stdin", data=data)
        blob = blob.decode().strip()
        listing = f"100644 blob {blob}\tkeys.py\n".encode()
        tree = git(self.repo, "mktree", data=listing).decode().strip()
        for held in (blob, tree):
            with self.subTest(held=held):
                git(self.repo, "tag", "t", held)
                out = audit(self.repo)
                git(self.repo, "tag", "-d", "t")
                self.assertIn("NOT CHECKED: 1 file that only a tag", out)
                self.assertNotIn("- no findings", out)

    def test_env_file_added_by_a_merge(self):
        git(self.repo, "switch", "-q", "-c", "side")
        write(self.repo, "b.txt", "b\n")
        commit(self.repo, "side")
        git(self.repo, "switch", "-q", "main")
        git(self.repo, "merge", "-q", "--no-ff", "--no-commit", "side")
        write(self.repo, ".env", "K=1\n")
        commit(self.repo, "merge")
        git(self.repo, "rm", "-q", ".env")
        commit(self.repo, "drop it")
        self.assertIn("in history (deleted since): .env", audit(self.repo))

    def test_core_worktree_cannot_swap_the_repo(self):
        other = new_repo(self.tmp / "other")
        write(other, "ok.txt", "ok\n")
        commit(other, "one")
        git(self.repo, "config", "core.worktree", str(other))
        with self.assertRaisesRegex(SystemExit, "leads to another repo"):
            audit(self.repo)

    def test_submodule_is_audited_as_itself(self):
        top = new_repo(self.tmp / "top")
        url = str(self.repo)
        git(top, "-c", "protocol.file.allow=always", "submodule", "add", "-q", url, "m")
        self.assertIn(f"repo: {top / 'm'}", audit(top / "m"))


class PartsTests(unittest.TestCase):
    def test_budget_covers_all_parts(self):
        with patch.object(AUDIT, "MAX_READ", 1000):
            body, _, cut = AUDIT.office_parts(
                office([("a.xml", "x" * 600), ("b.xml", "y" * 600)])
            )
            self.assertTrue(cut)
            self.assertIn("x" * 600, body)
            self.assertNotIn("y", body)
            _, _, cut = AUDIT.office_parts(
                office([("a.xml", "x" * 400), ("b.xml", "y" * 400)])
            )
            self.assertFalse(cut)

    def test_only_stored_or_deflated_parts_are_opened(self):
        for method in (zipfile.ZIP_BZIP2, zipfile.ZIP_LZMA):
            body, _, cut = AUDIT.office_parts(office([("a.xml", "z" * 100)], method))
            self.assertTrue(cut)
            self.assertEqual(body, "")
        self.assertFalse(
            AUDIT.office_parts(office([("a.xml", "z")], zipfile.ZIP_STORED))[2]
        )

    def test_member_cap_and_damage(self):
        with patch.object(AUDIT, "MAX_PARTS", 3):
            self.assertTrue(
                AUDIT.office_parts(office([(f"{i}.xml", "a") for i in range(4)]))[2]
            )
        self.assertTrue(AUDIT.office_parts(b"PK\x03\x04 not really a zip")[2])


class BlobReaderTests(unittest.TestCase):
    def test_asks_by_id_and_keeps_in_step(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = new_repo(Path(tmp) / "r")
            write(repo, "f.txt", "hi\n")
            commit(repo, "one")
            blob = git(repo, "rev-parse", "HEAD:f.txt").decode().strip()
            tree = git(repo, "rev-parse", "HEAD^{tree}").decode().strip()
            names = [
                "HEAD:f.txt",
                "0" * 40,
                tree,
                blob,
            ]  # by path, missing, a tree, a blob
            self.assertEqual(
                list(AUDIT.read_blobs(str(repo), names)), [(blob, b"hi\n")]
            )


@unittest.skipUnless(HAS_GITLEAKS, "gitleaks isn't installed")
class CleanRepoTests(unittest.TestCase):
    def test_clean_repo_needs_no_decisions(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = new_repo(Path(tmp) / "clean")
            write(repo, "README.md", "# Clean\n\nWrite to you@example.com.\n")
            write(repo, "LICENSE", "MIT License\n\nCopyright (c) 2026 Test\n")
            write(repo, ".gitignore", ".env\n")
            commit(repo, "clean")
            out = audit(repo)
            self.assertEqual(
                [line for line in out.splitlines() if line.startswith("!")], []
            )


if __name__ == "__main__":
    unittest.main()
