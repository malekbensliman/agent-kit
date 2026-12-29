#!/usr/bin/env -S uv run --no-project --script
# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Audit a git repository before it goes public or gets shared. Read-only.

Usage: uv run --no-project --script audit.py [REPO] [--find TEXT]...

Covers every commit reachable from any ref, so deleted files count. Lines
starting "!" need a decision; "-" lines are context. It never writes to the
repository, never prints a secret value (gitleaks runs with --redact and only
rule, file, line and commit are shown), never opens a file named like a .env or
key file, and masks the emails it finds in files.

The repository is treated as untrusted: its history is read through a git
directory of the scan's own, so none of its config or gitleaks allowlists is
applied; git never fetches and is asked for objects by ID only; Office files are
read within fixed limits; and every printed line has its control characters escaped.
"""

import argparse
import contextlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unicodedata
import zipfile
import zlib
from collections import Counter, defaultdict

MAX_READ = (
    20 << 20
)  # bigger blobs are sized but not read; also each Office file's budget
MAX_PARTS = 1000  # Office files with more zip members are not read
BIG = 1 << 20  # list blobs at least this large
MIN_GIT = (2, 50)  # the first with rev-list -z
CAP = 25  # values shown per list
WIDTH = 160  # longest value shown

GIT = ["git"]
# For git in the repository itself, asked only where it is and what it ignores.
GIT_ENV = {**os.environ, "GIT_OPTIONAL_LOCKS": "0", "GIT_NO_REPLACE_OBJECTS": "1"}
for name in ("DIR", "WORK_TREE", "INDEX_FILE", "OBJECT_DIRECTORY", "COMMON_DIR"):
    GIT_ENV.pop(f"GIT_{name}", None)  # git sets these for hooks
# A partial clone fetches what it lacks while git reads it, with a program its
# config can name: never fetch, over any protocol.
GIT_ENV |= {"GIT_NO_LAZY_FETCH": "1", "GIT_ALLOW_PROTOCOL": "", "GIT_CONFIG_COUNT": "1"}
GIT_ENV |= {"GIT_CONFIG_KEY_0": "core.fsmonitor", "GIT_CONFIG_VALUE_0": "false"}
# For everything read from its history, gitleaks included: see Repo.borrow.
STORE_ENV = {**GIT_ENV, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
STORE_ENV["GIT_ATTR_NOSYSTEM"] = "1"
PARTIAL = "\nA partial or damaged clone can't be audited: use a full one."
OID = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")
RAW = re.compile(rb":\d{6} \d{6} [0-9a-f]+ ([0-9a-f]+) [A-Z]\d*")  # of git log --raw
# gitleaks' built-in rules only. In the environment it outranks a .gitleaks.toml
# in the repository, which could allowlist anything.
TRUSTED_GITLEAKS = "[extend]\nuseDefault = true\n"
GITLEAKS = ["git", "--no-banner", "--redact", "--report-format", "json"]
GITLEAKS += ["--report-path", "-", "--exit-code", "0", "--log-level", "error"]
GITLEAKS += ["--ignore-gitleaks-allow"]
GITLEAKS += ["--log-opts", "--all --full-history --diff-merges=first-parent"]

# Judged by name only: never opened, by this script or by the agent.
ENV_FILE = re.compile(
    r"(?:^|/)(?:\.env(?:\.[^/]+)?|[^/]+\.env|\.envrc)$", re.IGNORECASE
)
ENV_EXAMPLE = re.compile(r"\.(?:example|sample|template|dist)$", re.IGNORECASE)
KEY_FILE = re.compile(
    r"(?:^|/)(?:id_(?:rsa|dsa|ecdsa|ed25519)|credentials(?:\.json)?"
    r"|[^/]+\.(?:pem|key|p12|pfx|jks|keystore|ppk|kdbx|tfstate|tfvars)"
    r"|[^/]*service[-_]?account[^/]*\.json|client_secret[^/]*\.json|\.npmrc|\.pypirc"
    r"|\.netrc|\.git-credentials|\.htpasswd|\.dockercfg|secrets?\.(?:ya?ml|json|toml))$",
    re.IGNORECASE,
)

EMAIL = re.compile(
    r"(?<![\w.+%-])[A-Za-z0-9][\w.+%-]*@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,24}\b"
)
EMAIL_OK = re.compile(  # placeholders, GitHub noreply, SSH remotes, image@2x.png
    r"@(?:[\w-]+\.)*(?:example\.(?:com|org|net|edu)|users\.noreply\.github\.com)$"
    r"|\.(?:example|test|invalid|localhost|png|jpe?g|gif|svg|webp|ico)$"
    r"|^(?:no-?reply|donotreply|git)@",
    re.IGNORECASE,
)
HOME = re.compile(
    r"(?<![\w.-])(?:/Users|/home)/([A-Za-z0-9][\w.-]*)"
    r"|[A-Za-z]:\\{1,2}Users\\{1,2}([A-Za-z0-9][\w.-]*)"
)
HOME_OK = re.compile(  # placeholders and CI or container users
    r"(?:you|me|user|username|name|yourname|your-name|example|shared|root|runner"
    r"|ubuntu|node|vscode)$",
    re.IGNORECASE,
)
HOST = re.compile(
    r"(?<![\w.-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+"
    r"(?:local|internal|intranet|corp|lan|localdomain|home\.arpa|ts\.net)(?![\w-]|\.\w)",
    re.IGNORECASE,
)
HOST_OK = re.compile(r"(?:host|gateway)\.docker\.internal|metadata\.google\.internal")
PRIVATE_IP = re.compile(
    r"(?<![\d.])(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}"
    r"|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})(?!\d|\.\d)"
)

OFFICE = re.compile(r"\.(?:doc[mx]|dotx|ppt[mx]|potx|xls[mx]|xltx)$", re.IGNORECASE)
BINARY = re.compile(  # not read: media, archives, builds, fonts, data stores
    r"\.(?:png|jpe?g|gif|webp|ico|icns|heic|tiff?|bmp|psd|ai|sketch|mp[34]|m4a|mov|wav"
    r"|avi|mkv|webm|zip|gz|tgz|bz2|xz|7z|rar|jar|whl|dmg|pkg|exe|dll|so|dylib|o|a|class"
    r"|pyc|ttf|otf|woff2?|eot|sqlite3?|db|parquet|feather|pkl|pickle|npy|npz|h5|onnx"
    r"|pt|bin|pages|numbers)$",
    re.IGNORECASE,
)
FONT = re.compile(r"\.(?:ttf|otf|woff2?|eot)$", re.IGNORECASE)
LICENSE_NAME = re.compile(
    r"(?:LICEN[CS]E|COPYING|UNLICENSE|NOTICE)(?:[.-][\w.-]+)?$", re.IGNORECASE
)
LICENCES = [  # (name, what a package's licence field says, text that identifies it)
    ("MIT", "MIT", r"\bMIT License\b|Permission is hereby granted, free of charge"),
    ("Apache-2.0", "Apache-2.0", r"Apache License,?\s+Version 2\.0"),
    ("AGPL-3.0", "AGPL", r"GNU AFFERO GENERAL PUBLIC LICENSE"),
    ("LGPL", "LGPL", r"GNU LESSER GENERAL PUBLIC LICENSE"),
    ("GPL-3.0", "GPL-3.0", r"GNU GENERAL PUBLIC LICENSE\s+Version 3"),
    ("GPL-2.0", "GPL-2.0", r"GNU GENERAL PUBLIC LICENSE\s+Version 2"),
    ("MPL-2.0", "MPL-2.0", r"Mozilla Public License,?\s+(?:Version|v\.?)\s*2\.0"),
    ("BSD", "BSD", r"Redistribution and use in source and binary forms"),
    ("ISC", "ISC", r"\bISC License\b"),
    ("Unlicense", "Unlicense", r"free and unencumbered software released into the"),
    ("CC0", "CC0", r"\bCC0 1\.0"),
    ("Creative Commons", "CC-", r"Creative Commons (?:Attribution|Legal Code)"),
]
AGENT_FILE = re.compile(
    r"(?:^|/)(?:CLAUDE(?:\.local)?\.md|AGENTS(?:\.override)?\.md|GEMINI\.md|\.cursorrules"
    r"|\.windsurfrules|\.clinerules|copilot-instructions\.md|\.mcp\.json)$"
    r"|(?:^|/)\.(?:claude|codex|cursor|gemini|agents)/",
    re.IGNORECASE,
)
PERSONAL_BY_DESIGN = re.compile(r"(?:^|/)(?:CLAUDE\.local\.md|settings\.local\.json)$")
WORKFLOW = re.compile(r"^\.github/workflows/[^/]+\.ya?ml$")
CI_OTHER = re.compile(
    r"(?:^|/)(?:\.gitlab-ci\.yml|\.circleci/config\.yml|bitbucket-pipelines\.yml"
    r"|azure-pipelines\.yml|\.travis\.yml|Jenkinsfile|cloudbuild\.ya?ml|firebase\.json"
    r"|apphosting(?:\.[\w-]+)?\.yaml|vercel\.json|netlify\.toml|fly\.toml|render\.yaml"
    r"|(?:docker-)?compose(?:\.[\w-]+)?\.ya?ml)$"
)
RISKY_TRIGGER = re.compile(r"\b(pull_request_target|workflow_run)\b")
SECRET_REF = re.compile(r"\bsecrets\.([A-Za-z_]\w*)|toJSON\(\s*secrets\s*\)")
UNTRUSTED = re.compile(
    r"\$\{\{[^}]*github\.(?:head_ref|event\.(?:pull_request\.(?:title|body|head\.ref"
    r"|head\.label)|issue\.(?:title|body)|comment\.body|review\.body|review_comment\.body"
    r"|discussion\.(?:title|body)|head_commit\.(?:message|author\.(?:name|email))|commits))"
)


def txt(data):
    return data.decode("utf-8", "replace")


def safe(text):
    """Escape control and format characters, so repository text can't drive the terminal."""
    return "".join(
        ch.encode("unicode_escape").decode()
        if unicodedata.category(ch)[0] == "C"
        else ch
        for ch in text
    )


def short(value, width=WIDTH):
    value = str(value)
    return value if len(value) <= width else value[: width - 1] + "…"


def emit(line):
    print(safe(line))


def section(title):
    print()
    emit(f"== {title} ==")


def bang(msg):
    emit(f"! {msg}")


def info(msg):
    emit(f"- {msg}")


def git(root, *args, data=None, check=True, hint="", env=STORE_ENV):
    r = subprocess.run(
        [*GIT, "-C", root, *args],
        input=data,
        capture_output=True,
        check=False,
        env=env,
    )
    if check and r.returncode:
        sys.exit(safe(f"audit: git {args[0]} failed: {txt(r.stderr).strip()}{hint}"))
    return r.stdout


def git_paths(root, *args):
    """Paths from a NUL-separated listing of the repository's own files."""
    return [p for p in txt(git(root, *args, env=GIT_ENV)).split("\0") if p]


def read_blobs(root, shas):
    """Yield (sha, bytes) per blob, asked for by object ID only and one at a time."""
    p = subprocess.Popen(
        [*GIT, "-C", root, "cat-file", "--batch"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        env=STORE_ENV,
    )
    broken = f"audit: git can't read an object{PARTIAL}"
    send, receive = p.stdin, p.stdout
    assert send is not None and receive is not None  # both are pipes
    try:
        for sha in shas:
            if not OID.fullmatch(sha):
                continue
            try:
                send.write(sha.encode() + b"\n")
                send.flush()
            except BrokenPipeError:
                sys.exit(broken)
            header = receive.readline().split()
            if not header:
                sys.exit(broken)
            if header[-1] == b"missing":
                continue
            if len(header) != 3:
                sys.exit(safe(f"audit: unexpected reply from git cat-file: {header!r}"))
            data = receive.read(int(header[2]))
            if len(data) != int(header[2]) or receive.read(1) != b"\n":
                sys.exit(broken)
            if header[1] == b"blob":
                yield sha, data
    finally:
        with contextlib.suppress(BrokenPipeError):
            send.close()
        receive.close()
        p.wait()


def secret_named(path):
    env = ENV_FILE.search(path) and not ENV_EXAMPLE.search(path)
    return bool(env or KEY_FILE.search(path))


def in_url(text, start):
    """True for the user part of a URL (scheme://user:pass@host), not for mailto:."""
    before = text[max(0, start - 7) : start]
    return before.endswith(("/", ":")) and not before.endswith("mailto:")


def mask(email):
    local, _, domain = email.partition("@")
    return f"{local[:2]}…@{domain}"


def size(n):
    return f"{n / 2**20:.1f} MiB" if n >= 2**20 else f"{n / 1024:.0f} KiB"


def plural(n, word):
    return f"{n} {word}{'' if n == 1 else 's'}"


def office_parts(data):
    """An Office file's XML text and the people its metadata names, plus whether
    it broke a read limit (it is then only partly read)."""
    parts, people = [], []
    try:
        z = zipfile.ZipFile(io.BytesIO(data))
        members = z.infolist()
        if len(members) > MAX_PARTS:
            return "", [], True
        budget = MAX_READ  # across all parts, so many small parts can't add up
        for part in members:
            if not part.filename.endswith((".xml", ".rels")):
                continue
            plain = part.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
            if not plain or part.file_size > budget:
                return "\n".join(parts), people, True
            with z.open(part) as fh:
                raw = fh.read(budget + 1)
            if len(raw) > budget:
                return "\n".join(parts), people, True
            budget -= len(raw)
            x = txt(raw)
            parts.append(x)
            people += re.findall(r"<(?:dc:creator|cp:lastModifiedBy)>([^<]+)<", x)
            people += re.findall(r'w:author="([^"]+)"', x)  # Word comments, changes
            if part.filename.endswith(("commentAuthors.xml", "authors.xml")):
                people += re.findall(r'\bname="([^"]+)"', x)  # PowerPoint comments
            if part.filename.startswith("xl/comments"):
                people += re.findall(r"<author>([^<]+)</author>", x)
    except (
        zipfile.BadZipFile,
        NotImplementedError,
        RuntimeError,
        OSError,
        ValueError,
        zlib.error,
    ):
        return (
            "\n".join(parts),
            people,
            True,
        )  # unreadable or damaged: report, don't crash
    return "\n".join(parts), people, False


def pdf_people(data):
    s = data.decode("latin-1")
    xmp = r"<dc:creator>\s*<rdf:Seq>\s*<rdf:li[^>]*>([^<]{1,120})<"
    return re.findall(r"/Author\s*\(([^)\\]{1,120})\)", s) + re.findall(xmp, s)


class Repo:
    def __init__(self, path):
        probe = subprocess.run(
            [*GIT, "-C", path, "rev-parse", "--is-bare-repository"],
            capture_output=True,
            check=False,
            text=True,
            env=GIT_ENV,
        )
        if probe.returncode:
            sys.exit(safe(f"audit: not a git repository: {path}"))
        self.bare = probe.stdout.strip() == "true"
        self.gitdir = self.own(path, "--absolute-git-dir")
        flag = "--absolute-git-dir" if self.bare else "--show-toplevel"
        self.root = self.own(path, flag)
        # core.worktree could point at another repository, to be audited instead.
        if self.own(self.root, "--absolute-git-dir") != self.gitdir:
            sys.exit(
                safe(f"audit: its core.worktree leads to another repo: {self.root}")
            )
        self.shallow = self.own(self.root, "--is-shallow-repository") == "true"
        head = self.borrow()
        self.head = self.tree("HEAD") if head else {}  # path -> blob ID
        self.head_sha = {sha: path for path, sha in self.head.items()}
        # NUL-separated, so no file name can break the parsing: "<id>\0path=<path>\0"
        oids, named, current = [], {}, ""
        objects = git(self.store, "rev-list", "-z", "--objects", "--all", hint=PARTIAL)
        for token in objects.split(b"\0"):
            if token and b"=" not in token:
                current = txt(token)
                oids.append(current)
            elif token.startswith(b"path=") and current not in named:
                named[current] = txt(token[5:])
        fmt = "--batch-check=%(objecttype) %(objectname) %(objectsize)"
        listing = git(self.store, "cat-file", fmt, data="\n".join(oids).encode())
        self.blobs = {}  # blob ID -> (size, path), preferring the HEAD path
        for line in txt(listing).splitlines():
            typ, sha, n = (line.split() + ["", "", ""])[:3]
            if sha == "missing":  # "<id> missing"
                sys.exit(safe(f"audit: object {typ} is missing{PARTIAL}"))
            if typ == "blob" and OID.fullmatch(sha):
                self.blobs[sha] = (
                    int(n),
                    self.head_sha.get(sha) or named.get(sha, "?"),
                )

        # Every path each blob was committed at: a twin under another name must
        # not let a secret-named file be read, or a text file pass as binary.
        self.paths = defaultdict(set)
        for sha, (_, name) in self.blobs.items():
            self.paths[sha].add(name)
        raw = ["log", "--all", "--raw", "-z", "--no-abbrev", "--no-renames", "--root"]
        tokens = git(self.store, *raw, "--diff-merges=first-parent", "--format=")
        tokens, i = tokens.split(b"\0"), 0
        self.loose = set(self.blobs)  # those no commit holds, which gitleaks won't see
        while i < len(tokens):  # ":<modes> <old> <new> <status>" NUL path NUL
            record = tokens[i].strip(b"\n")
            if not record:  # between commits
                i += 1
                continue
            # The next token is this record's path, whatever it looks like.
            meta = RAW.fullmatch(record)
            if not meta or i + 1 >= len(tokens):
                sys.exit(safe(f"audit: unexpected git log output: {record[:80]!r}"))
            self.loose.discard(txt(meta[1]))
            if txt(meta[1]) in self.blobs:
                self.paths[txt(meta[1])].add(txt(tokens[i + 1]))
            i += 2

        # A tag can name a tree that no commit holds, so git log never shows it.
        fmt = "--format=%(objecttype) %(*objecttype) %(refname)"
        for line in txt(git(self.store, "for-each-ref", fmt)).splitlines():
            kind, peeled, ref = line.split(" ", 2)
            if "tree" in (kind, peeled):
                for name, sha in self.tree(ref + "^{tree}").items():
                    self.paths[sha].add(name)

    def secret_twin(self, sha):
        """A secret-named path this blob was also committed at, if any."""
        return next(
            (p for p in sorted(self.paths.get(sha, ())) if secret_named(p)), None
        )

    @staticmethod
    def own(path, *args):
        """rev-parse in the repository itself."""
        return txt(git(path, "rev-parse", *args, env=GIT_ENV)).removesuffix("\n")

    def borrow(self):
        """Make self.store, a new git directory that reads this one's objects and
        refs and nothing else, so that no config, attributes, ignore file, graft or
        hook of the repository's can run a program or hide a file. Returns HEAD."""
        self.tmp = tempfile.TemporaryDirectory(prefix="publication-audit-")
        self.store = os.path.join(self.tmp.name, "store.git")
        form = self.own(self.root, "--show-object-format")
        init = ["init", "-q", "--bare", "--template=", "--ref-format=files"]
        git(self.tmp.name, *init, f"--object-format={form}", self.store)
        where = ["--path-format=absolute", "--git-path"]
        store = {
            "objects/info/alternates": self.own(self.root, *where, "objects") + "\n"
        }
        fmt = "--format=%(objectname) %(refname)"
        refs = txt(git(self.root, "for-each-ref", fmt, env=GIT_ENV)).splitlines()
        refs = [ref for ref in refs if " refs/replace/" not in ref]
        store["packed-refs"] = "".join(f"{ref}\n" for ref in refs)
        verify = ["rev-parse", "-q", "--verify", "HEAD^{commit}"]
        head = txt(git(self.root, *verify, check=False, env=GIT_ENV)).strip()
        if head:
            store["HEAD"] = head + "\n"
        if self.shallow:
            with open(self.own(self.root, *where, "shallow")) as fh:
                store["shallow"] = fh.read()
        for name, text in store.items():
            os.makedirs(os.path.dirname(os.path.join(self.store, name)), exist_ok=True)
            with open(os.path.join(self.store, name), "w") as fh:
                fh.write(text)
        # A bare repository takes attributes from HEAD, which could call every file
        # binary: take them from an empty tree. A commit-graph can misstate history.
        empty = txt(git(self.store, "hash-object", "-t", "tree", "--stdin", data=b""))
        for key, value in (("attr.tree", empty.strip()), ("core.commitGraph", "false")):
            git(self.store, "config", key, value)
        return head

    def readable(self, sha):
        return self.blobs.get(sha, (0,))[0] <= MAX_READ and not self.secret_twin(sha)

    def tree(self, rev):
        """path -> blob ID for the files in a commit."""
        files = {}
        listing = git(
            self.store, "ls-tree", "-r", "-z", "--full-tree", rev, check=False
        )
        for rec in listing.split(b"\0"):
            if b"\t" in rec:
                meta, path = rec.split(b"\t", 1)
                if meta.split()[1] == b"blob":
                    files[txt(path)] = txt(meta.split()[2])
        return files

    def where(self, sha, path, line=None):
        path = short(path)
        if sha in self.head_sha:
            return f"{path}:{line}" if line else path
        return f"{path} (history)"

    def texts(self, paths):
        """HEAD contents of the given paths, read by blob ID."""
        wanted = defaultdict(list)
        for p in paths:
            sha = self.head.get(p)
            if sha and not secret_named(p) and self.readable(sha):
                wanted[sha].append(p)
        out = {}
        for sha, data in read_blobs(self.store, list(wanted)):
            for p in wanted[sha]:
                out[p] = txt(data)
        return out


def secrets(repo):
    section("secrets: gitleaks over every commit; values redacted")
    exe = shutil.which("gitleaks")
    if not exe:
        bang(
            "NOT CHECKED: gitleaks isn't installed (https://github.com/gitleaks/gitleaks)"
        )
        return ["secrets: gitleaks isn't installed"]
    # The store and an empty folder: the repository's .gitleaksignore and
    # .gitleaks.toml are never read.
    env = {k: v for k, v in STORE_ENV.items() if k != "GITLEAKS_CONFIG"}
    env["GITLEAKS_CONFIG_TOML"] = TRUSTED_GITLEAKS
    with tempfile.TemporaryDirectory() as empty:
        r = subprocess.run(
            [exe, *GITLEAKS, "--gitleaks-ignore-path", empty, repo.store],
            capture_output=True,
            check=False,
            text=True,
            cwd=empty,
            env=env,
        )
    try:
        found = json.loads(r.stdout or "[]") if r.returncode == 0 else None
    except json.JSONDecodeError:
        found = None
    if not isinstance(found, list):
        bang(f"NOT CHECKED: gitleaks failed: {short(r.stderr.strip(), 300)}")
        return ["secrets: gitleaks failed"]
    own = [p for p in (".gitleaks.toml", ".gitleaksignore") if p in repo.head]
    if own:
        allow = ", ".join(own) + " and gitleaks:allow comments"
        info(f"the repo's {allow} were not applied: this shows what they would hide")
    hits = [f for f in found if not secret_named(str(f.get("File", "")))]
    # Is the flagged line still in HEAD? Compared in memory and never printed.
    commits = {str(f.get("Commit", "")) for f in hits}
    trees = {c: repo.tree(c) for c in commits if OID.fullmatch(c)}
    wanted = set()
    for f in hits:
        path, commit = str(f.get("File", "")), str(f.get("Commit", ""))
        for sha in (trees.get(commit, {}).get(path), repo.head.get(path)):
            if sha and repo.readable(sha):
                wanted.add(sha)
    lines = {
        sha: txt(data).splitlines() for sha, data in read_blobs(repo.store, wanted)
    }
    groups = defaultdict(lambda: (set(), set(), set()))
    for f in hits:
        path, commit = str(f.get("File", "")), str(f.get("Commit", ""))
        n = f.get("StartLine", 0)
        old = lines.get(trees.get(commit, {}).get(path, ""), [])
        flagged = old[n - 1] if isinstance(n, int) and 0 < n <= len(old) else None
        pair = (trees.get(commit, {}).get(path), repo.head.get(path))
        if path not in repo.head:
            state = "history only: file deleted since"
        elif any(sha and not repo.readable(sha) for sha in pair):
            state = "too large or same content as a secret-named file, so not opened to compare"
        elif flagged is not None and flagged in lines.get(repo.head[path], []):
            state = "in HEAD"
        else:
            state = "history only: removed from the file since"
        nums, shas, states = groups[(str(f.get("RuleID", "?")), path)]
        nums.add(str(n))
        shas.add(commit[:8])
        states.add(state)
    for (rule, path), (nums, shas, states) in sorted(groups.items()):
        where = f"{short(path)} line {', '.join(sorted(nums))}; commit {', '.join(sorted(shas))}"
        bang(f"{short(rule)}: {where} ({'; '.join(sorted(states))})")
    if len(found) > len(hits):
        hidden = len(found) - len(hits)
        bang(
            f"{hidden} more inside env or key files, not shown: they're judged by name"
        )
    if repo.loose:
        count = plural(len(repo.loose), "file")
        bang(f"NOT CHECKED: {count} that only a tag or other ref holds, not a commit")
        return [f"secrets in {count} that no commit holds: see `git for-each-ref`"]
    if not found:
        info("no findings")
    return []


def env_files(repo):
    section("env and key files: judged by name, never opened")
    notes = [f"committed: {short(p)}" for p in sorted(repo.head) if secret_named(p)]
    every = {p for paths in repo.paths.values() for p in paths}  # merges included
    gone = {p for p in every if secret_named(p)} - set(repo.head)
    notes += [f"in history (deleted since): {short(p)}" for p in sorted(gone)]
    if not repo.bare:
        untracked = git_paths(repo.root, "ls-files", "-z", "-o", "--exclude-standard")
        notes += [
            f"untracked and not ignored, so `git add -A` would commit it: {short(p)}"
            for p in untracked
            if secret_named(p)
        ][:CAP]
        ignored = [*GIT, "-C", repo.root, "check-ignore", "-q", "--no-index", ".env"]
        if subprocess.run(ignored, check=False, env=GIT_ENV).returncode:
            notes.append(".gitignore doesn't cover .env")
        stale = git_paths(repo.root, "ls-files", "-z", "-ci", "--exclude-standard")
        notes += [
            f"tracked although .gitignore now ignores it: {short(p)}" for p in stale
        ][:CAP]
    for note in notes:
        bang(note)
    if not notes:
        info("none")


def scan(repo, finds):
    """Read every text blob once; return what was found, binary blobs and unread files."""
    found = defaultdict(lambda: defaultdict(dict))  # kind -> value -> {file: location}
    binaries, unread, to_read = [], [], []
    for sha, (n, path) in repo.blobs.items():
        twin = repo.secret_twin(sha)
        if twin:
            others = sorted(p for p in repo.paths[sha] if not secret_named(p))
            if others:
                unread.append(
                    f"{short(others[0])} (same content as {short(twin)}, never opened)"
                )
            continue
        if all(BINARY.search(p) for p in repo.paths[sha]):
            binaries.append((n, path, sha))
        elif n > MAX_READ:
            unread.append(f"{short(path)} (over {size(MAX_READ)})")
        elif n:
            to_read.append(sha)
    for sha, data in read_blobs(repo.store, to_read):
        n, path = repo.blobs[sha]
        lines_known = True
        # Chosen by every name it had and by its first bytes, not by one name.
        names = repo.paths[sha]
        office = any(OFFICE.search(p) for p in names)
        if office and data.startswith(b"PK"):
            body, people, cut = office_parts(data)
            binaries.append((n, path, sha))
            lines_known = False
            if cut:
                unread.append(f"{short(path)} (Office file over the read limits)")
        elif any(p.lower().endswith(".pdf") for p in names) and b"%PDF-" in data[:1024]:
            body, people = "", pdf_people(data)
            if b"\0" not in data and not all(p.lower().endswith(".pdf") for p in names):
                body = txt(data)  # also committed as something else: read as text too
            binaries.append((n, path, sha))
        elif b"\0" in data[:8000]:
            binaries.append((n, path, sha))
            if office:
                unread.append(f"{short(path)} (not a readable Office file)")
            continue
        else:
            body, people = txt(data), []
        hits: list[tuple[str, str, int | None]] = [  # (kind, value, offset)
            ("email", mask(m[0]), m.start())
            for m in EMAIL.finditer(body)
            if not EMAIL_OK.search(m[0]) and not in_url(body, m.start())
        ]
        hits += [
            ("home", m[0], m.start())
            for m in HOME.finditer(body)
            if not HOME_OK.match(m[1] or m[2])
        ]
        hits += [
            ("host", m[0].lower(), m.start())
            for rx in (HOST, PRIVATE_IP)
            for m in rx.finditer(body)
            if not HOST_OK.fullmatch(m[0].lower())
        ]
        hits += [(f'"{t}"', t, m.start()) for t, rx in finds for m in rx.finditer(body)]
        hits += [("people", p.strip(), None) for p in people]
        for kind, value, pos in hits:
            files = found[kind][value]
            key = repo.where(sha, path)
            if key not in files:
                line = None
                if lines_known and pos is not None and sha in repo.head_sha:
                    line = body.count("\n", 0, pos) + 1
                files[key] = repo.where(sha, path, line)
    return found, binaries, unread


def personal(repo, found, finds):
    section("personal data")
    idents = Counter()  # identity -> commits it authored or committed
    log = txt(git(repo.store, "log", "--all", "--format=%an <%ae>%x00%cn <%ce>"))
    for line in log.splitlines():
        idents.update(
            {i for i in line.split("\0") if i != "GitHub <noreply@github.com>"}
        )
    emit("commit identities (published with the history):")
    for ident, n in idents.most_common():
        (info if "noreply" in ident else bang)(f"{short(ident)}: {plural(n, 'commit')}")
    known = {i[i.rfind("<") + 1 : -1].lower() for i in idents}
    messages = txt(git(repo.store, "log", "--all", "--format=%B"))
    others = {
        short(mask(m[0]))
        for m in EMAIL.finditer(messages)
        if not EMAIL_OK.search(m[0])
        and not in_url(messages, m.start())
        and m[0].lower() not in known
    }
    if others:
        bang("other emails in commit messages: " + ", ".join(sorted(others)[:CAP]))
    kinds = {
        "email": "emails in files (masked)",
        "home": "home-folder paths",
        "host": "internal hosts and IPs",
        "people": "people named in Office and PDF metadata",
    }
    kinds.update({f'"{t}"': f'"{short(t)}" (--find)' for t, _ in finds})
    for kind, label in kinds.items():
        values = found.get(kind, {})
        if not values:
            info(f"{label}: none")
            continue
        emit(f"{label}:")
        show = 10 if kind.startswith('"') else 3
        for value in sorted(values, key=lambda v: (-len(values[v]), v))[:CAP]:
            files = values[value]
            # an older version of a file that HEAD still has adds nothing
            locs = [
                loc
                for k, loc in files.items()
                if not (
                    k.endswith(" (history)") and k.removesuffix(" (history)") in files
                )
            ]
            more = f" (+{len(locs) - show} more)" if len(locs) > show else ""
            bang(f"{short(value)}: {', '.join(locs[:show])}{more}")
        if len(values) > CAP:
            info(f"{len(values) - CAP} more")


def large(repo, binaries, unread):
    section("large and binary files")
    out = txt(git(repo.root, "count-objects", "-v", check=False, env=GIT_ENV))
    kib = sum(int(n) for n in re.findall(r"^size(?:-pack)?: (\d+)$", out, re.MULTILINE))
    info(f"repository size: {size(kib << 10)} (GitHub suggests under 1 GB)")
    big = sorted(
        ((n, p, sha) for sha, (n, p) in repo.blobs.items() if n >= BIG), reverse=True
    )
    for n, p, sha in big[:CAP]:
        limit = " (GitHub rejects files over 100 MiB)" if n > 100 << 20 else ""
        limit = limit or (" (GitHub warns over 50 MiB)" if n > 50 << 20 else "")
        (bang if limit else info)(f"{size(n)}: {repo.where(sha, p)}{limit}")
    if len(big) > CAP:
        info(f"{len(big) - CAP} more files over {size(BIG)}")
    in_head = Counter(
        short(os.path.splitext(p)[1].lower() or os.path.basename(p), 40)
        for _, p, sha in binaries
        if sha in repo.head_sha
    )
    gone = [n for n, _, sha in binaries if sha not in repo.head_sha]
    if in_head:
        info(
            "binary files in HEAD: "
            + ", ".join(f"{k} ×{v}" for k, v in in_head.most_common())
        )
    if gone:
        info(f"binary files only in history: {len(gone)}, {size(sum(gone))}")
    if not binaries and not big:
        info("none")
    notes = []
    if "filter=lfs" in repo.texts([".gitattributes"]).get(".gitattributes", ""):
        info("uses Git LFS: files stored in LFS aren't scanned")
        notes.append("Git LFS objects")
    if unread:
        notes.append(
            f"{plural(len(unread), 'file')} not fully read: " + ", ".join(unread[:5])
        )
    return notes


def licence(repo):
    section("licence")
    top = [p for p in sorted(repo.head) if "/" not in p and LICENSE_NAME.match(p)]
    top = [p for p in top if not p.upper().startswith("NOTICE")]
    if not top:
        bang(
            "no licence file at the root: once public, others can view and fork it "
            "on GitHub, not reuse it"
        )
    texts = repo.texts([*top, "pyproject.toml", "package.json"])
    expected = []  # what a package's licence field should mention
    for p in top:
        body = texts.get(p, "")
        kind = next((k for k in LICENCES if re.search(k[2], body, re.IGNORECASE)), None)
        holder = re.search(r"(?im)^[ \t]*copyright\b.*$", body)
        quoted = f'; "{short(holder[0].strip(), 100)}"' if holder else ""
        info(f"{short(p)}: {kind[0] if kind else 'not recognised'}{quoted}")
        if kind:
            expected.append(kind[1].lower())
    fields = {
        "pyproject.toml": r"(?m)^[ \t]*license[ \t]*=[ \t]*(.+)$",
        "package.json": r'"license"\s*:\s*"([^"]+)"',
    }
    for p, rx in fields.items():
        if p in texts:
            m = re.search(rx, texts[p])
            value = m[1].strip() if m else ""
            agrees = not value or not expected or "file" in value.lower()
            agrees = agrees or any(e in value.lower() for e in expected)
            unlike = "" if agrees else ", unlike LICENSE"
            (info if agrees else bang)(
                f"{p} licence field: {short(value) or 'not set'}{unlike}"
            )
    nested = [
        p
        for p in sorted(repo.head)
        if "/" in p and LICENSE_NAME.match(os.path.basename(p))
    ]
    if nested:
        info(
            "licence files below the root (third-party terms?): "
            + ", ".join(short(p) for p in nested[:10])
        )
    fonts = [p for p in sorted(repo.head) if FONT.search(p)]
    if fonts:
        bang(
            f"{plural(len(fonts), 'font file')}: check their licences allow "
            "redistribution: " + ", ".join(short(p) for p in fonts[:10])
        )


def agent_files(repo):
    section("agent instruction files: read each for private notes")
    paths = [
        p for p in sorted(repo.head) if AGENT_FILE.search(p) and not secret_named(p)
    ]
    texts = repo.texts(paths[:40])
    for p in paths[:40]:
        if p not in texts:
            bang(
                f"{short(p)}: not read, as it is too large or holds a secret file's content"
            )
            continue
        body = texts[p]
        note = (
            " (personal by design; usually gitignored)"
            if PERSONAL_BY_DESIGN.search(p)
            else ""
        )
        lines = plural(len(body.splitlines()), "line")
        (bang if note else info)(f"{short(p)} ({lines}){note}")
        for imp in re.findall(r"(?m)^[ \t]*@(\S+)", body):
            if imp.startswith(("~", "/")):
                info(
                    f"{short(p)} imports {short(imp)} from outside the repo: the path "
                    "is published, not the file"
                )
    if len(paths) > 40:
        info(f"{len(paths) - 40} more under the same folders")
    if not paths:
        info("none")


def ci(repo):
    section("CI and deploy: how secrets are used")
    workflows = [p for p in sorted(repo.head) if WORKFLOW.match(p)]
    texts = repo.texts(workflows)
    for p in workflows:
        emit(short(p))
        if p not in texts:
            info(
                "not read: too large, named like a secrets file, or holds the same content as one"
            )
            continue
        body = texts[p]
        names, flagged = defaultdict(list), False
        for i, line in enumerate(body.splitlines(), 1):
            notes = [
                f"line {i}: {m[1]} gives others' pull requests your secrets; "
                "never check out their code"
                for m in RISKY_TRIGGER.finditer(line)
            ]
            if re.search(r"runs-on:.*self-hosted", line):
                notes.append(
                    f"line {i}: self-hosted runner; anyone who opens a pull request "
                    "can run code on it"
                )
            if UNTRUSTED.search(line):
                notes.append(
                    f"line {i}: untrusted input in an expression; pass it through env:"
                )
            for note in notes:
                bang(note)
            flagged = flagged or bool(notes)
            for m in SECRET_REF.finditer(line):
                names[m[1] or "toJSON(secrets), every secret at once"].append(str(i))
        for name, nums in sorted(names.items()):
            (info if name == "GITHUB_TOKEN" else bang)(
                f"secret {short(name)}: line {', '.join(nums)}"
            )
        if not re.search(r"(?m)^[ \t]*permissions:", body):
            bang("no permissions: key, so GITHUB_TOKEN gets the repository's default")
        elif re.search(r"permissions:\s*write-all", body):
            bang("permissions: write-all")
        if not (names or flagged):
            info("nothing to flag")
    others = [p for p in sorted(repo.head) if CI_OTHER.search(p)]
    for p in others:
        info(f"{short(p)}: read it for secrets and environment values")
    if not workflows and not others:
        info("no CI or deploy config found")


def report(repo, finds):
    refs = Counter()
    for ref in txt(
        git(repo.root, "for-each-ref", "--format=%(refname)", env=GIT_ENV)
    ).split():
        parts = ref.split("/")
        refs[short(parts[1] if len(parts) > 2 else parts[-1], 40)] += 1
    commits = int(txt(git(repo.store, "rev-list", "--all", "--count")).strip() or 0)
    emit(f"repo: {repo.root}{' (bare)' if repo.bare else ''}")
    shown = ", ".join(f"{k} {n}" for k, n in sorted(refs.items())) or "none"
    emit(f"refs: {shown}; {plural(commits, 'commit')}")
    if not commits:
        emit("nothing committed yet")
        return
    if refs.get("stash"):
        info("refs/stash is scanned too, but a stash is never pushed")
    if refs.get("replace"):
        bang(
            "refs/replace/ hides objects from git, but a push sends the originals: this scans them"
        )
    if repo.shallow:
        bang("NOT CHECKED: this is a shallow clone, so its older commits aren't here")
    not_checked = secrets(repo)
    if repo.shallow:
        not_checked.append("commits older than this shallow clone: use a full one")
    env_files(repo)
    found, binaries, unread = scan(repo, finds)
    personal(repo, found, finds)
    not_checked += large(repo, binaries, unread)
    licence(repo)
    agent_files(repo)
    ci(repo)
    section("not checked")
    for item in not_checked:
        bang(item)
    info("text inside PDFs and images, image metadata (EXIF, GPS), Keynote files")
    info("on GitHub: issues, pull requests, wiki, releases, Actions logs, forks")


def main():
    ap = argparse.ArgumentParser(
        description="Read-only audit of a git repository before it goes public."
    )
    ap.add_argument(
        "repo", nargs="?", default=".", help="repository (default: current directory)"
    )
    ap.add_argument(
        "--find",
        action="append",
        default=[],
        metavar="TEXT",
        help="also list where TEXT appears, ignoring case, such as a person's name; "
        "repeatable",
    )
    args = ap.parse_args()
    finds = [
        (t, re.compile(re.escape(t), re.IGNORECASE)) for t in args.find if t.strip()
    ]

    version = re.search(r"(\d+)\.(\d+)", txt(git(".", "version")))
    if not version or tuple(map(int, version.groups())) < MIN_GIT:
        sys.exit(f"audit: needs git {'.'.join(map(str, MIN_GIT))} or later")
    repo = Repo(args.repo)
    with repo.tmp:
        report(repo, finds)


if __name__ == "__main__":
    main()
