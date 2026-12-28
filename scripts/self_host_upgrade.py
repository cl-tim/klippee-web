"""Exercise a released installation against the unpublished image in GitHub Actions."""

from collections import Counter
from contextlib import closing
import gzip
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import sqlite3
import subprocess
import sys
import tempfile


TAG = re.compile(r"selfhost-v\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?", re.ASCII)
APP = "klippee-app-linux-amd64.tar.gz"
CAD = "klippee-cad-linux-amd64.tar.gz"
ORIGIN = "https://upgrade.example.com"
PORT = 4189
CANDIDATE = Path("release").resolve()


def previous_release(releases, candidate):
    # GitHub's "latest" endpoint excludes our prereleases. Tags alone may
    # represent failed builds. Pick by publication time across all pages.
    eligible = [
        r for r in releases
        if not r["draft"] and r["published_at"] and r["tag_name"] != candidate
        and TAG.fullmatch(r["tag_name"])
    ]
    if not eligible:
        raise RuntimeError("No previous published self-hosting release found")
    return max(eligible, key=lambda r: (r["published_at"], r["id"]))


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def verify_files(directory, names):
    sums = (directory / "SHA256SUMS").read_text().splitlines()
    for name in names:
        if f"{digest(directory / name)}  {name}" not in sums:
            raise ValueError(f"Invalid or missing checksum for {name} in {directory}")


def download_previous(directory, candidate):
    # Only this step receives GH_TOKEN. Verify the manifest against the
    # selected release before using any Compose files or loading images.
    repo = os.environ["GITHUB_REPOSITORY"]
    pages = json.loads(subprocess.check_output([
        "gh", "api", "--paginate", "--slurp", f"repos/{repo}/releases?per_page=100",
    ]))
    release = previous_release((r for page in pages for r in page), candidate)
    tag = release["tag_name"]
    print(f"Testing upgrade from {tag} to {candidate}")
    assets = {a["name"]: a for a in release["assets"]}
    files = ["compose.yaml", "default.env.example", APP]
    if CAD in assets:  # Older installations had a separate CAD service.
        files.append(CAD)
    directory.mkdir()
    args = ["gh", "release", "download", tag, "--repo", repo, "--dir", directory]
    for name in ["SHA256SUMS", *files]:
        if name not in assets:
            raise ValueError(f"Missing {name} on {tag}")
        args.extend(["--pattern", name])
    subprocess.run(args, check=True)
    if assets["SHA256SUMS"]["digest"] != "sha256:" + digest(directory / "SHA256SUMS"):
        raise ValueError(f"Unexpected checksum manifest on {tag}")
    verify_files(directory, files)
    (directory / "tag").write_text(tag)


def snapshot(directory):
    """Read a stopped volume copy, including SQLite WALs. Ignore physical page layout."""
    tables, blobs = {}, {}
    for path in sorted(directory.rglob("*")):
        if not path.is_file() or path.name.endswith(("-wal", "-journal", "-shm")):
            continue
        relative = str(path.relative_to(directory))
        if path.suffix != ".sqlite":
            blobs[relative] = digest(path)
            continue
        with closing(sqlite3.connect(path)) as db:
            assert db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], relative
            assert not db.execute("PRAGMA foreign_key_check").fetchall(), relative
            for (name,) in db.execute("SELECT name FROM sqlite_master WHERE type='table'"):
                # workerd advances its internal counter even on an ordinary restart.
                if name == "_cf_METADATA":
                    continue
                cursor = db.execute('SELECT * FROM "' + name.replace('"', '""') + '"')
                columns = [field[0] for field in cursor.description]
                tables[relative, name] = (columns, cursor.fetchall())
    return tables, blobs


def check_fixtures(before, mode):
    old, old_blobs = before
    populated = {name for (_, name), (_, rows) in old.items() if rows}
    required = {
        "users", "printers", "user_app_state", "sync_tokens", "canonical_blobs",
        "private_packages", "public_packages", "diagnostic_uploads", "orca_libraries",
        "companion_assets", "public_companion_assets", "canonical_blob_repository_version_refs",
        "repository_versions", "d1_migrations",
    }
    if mode == "oauth":
        required.update({"sessions", "user_identities"})
    assert required <= populated and old_blobs, f"Missing fixtures: {required - populated}"


def compare(before, after, migrations):
    old, old_blobs = before
    new, new_blobs = after
    # Additive migrations may append columns, rows and tables. Compare the
    # multiset of original values by column name, including duplicate rows.
    for key, (columns, rows) in old.items():
        assert key in new, f"Missing table: {key}"
        current_columns, current_rows = new[key]
        indices = [current_columns.index(c) for c in columns]
        projected = Counter(tuple(row[i] for i in indices) for row in current_rows)
        assert not Counter(rows) - projected, f"Lost or changed rows: {key}"
    for path, checksum in old_blobs.items():
        assert new_blobs.get(path) == checksum, f"Lost or changed blob: {path}"
    [(columns, ledger)] = [data for (_, name), data in new.items() if name == "d1_migrations"]
    assert sorted(row[columns.index("name")] for row in ledger) == migrations, "Unexpected migration ledger"
    print(f"Preserved {len(old)} tables and {len(old_blobs)} files. Verified {len(ledger)} migrations.")


class Installation:
    """One isolated Compose project, retaining its .env and volume across upgrades."""

    def __init__(self, root, mode):
        self.root = root
        self.project = "klippee-upgrade-" + secrets.token_hex(8)
        self.mode = mode

    def compose(self, *args, **kw):
        return subprocess.run(["docker", "compose", "-p", self.project, *args],
                              check=True, cwd=self.root, **kw)

    def configure(self, previous, tag):
        shutil.copyfile(previous / "compose.yaml", self.root / "compose.yaml")
        env = (previous / "default.env.example").read_text()
        settings = {
            "APP_ORIGIN": ORIGIN, "SESSION_SECRET": secrets.token_hex(32),
            "AUTH_MODE": self.mode, "KLIPPEE_PORT": str(PORT),
        }
        if self.mode == "oauth":
            settings.update(GITHUB_CLIENT_ID="fixture", GITHUB_CLIENT_SECRET="synthetic")
        for key, value in settings.items():
            env, count = re.subn(f"^{key}=.*$", f"{key}={value}", env, flags=re.MULTILINE)
            assert count == 1, key
        assert f"KLIPPEE_VERSION={tag}" in env.splitlines()
        (self.root / ".env").write_text(env)

    def upgrade(self, old, new):
        shutil.copyfile(CANDIDATE / "compose.yaml", self.root / "compose.yaml")
        env = self.root / ".env"
        env.write_text(env.read_text().replace(f"KLIPPEE_VERSION={old}", f"KLIPPEE_VERSION={new}"))

    def start(self, image_id):
        self.compose("up", "-d", "--no-build", "--pull", "never", "--remove-orphans",
                     "--wait", "--wait-timeout", "180")
        cid = self.compose("ps", "-q", "app", capture_output=True, text=True).stdout.strip()
        info = json.loads(subprocess.check_output(["docker", "inspect", cid]))[0]
        volume = next(m["Name"] for m in info["Mounts"] if m["Destination"] == "/data")
        assert volume == self.project + "_klippee-data", "Unexpected Compose volume"
        assert info["Image"] == image_id, "Compose started the wrong image"
        assert self.api("health")["ok"]
        return cid

    def snapshot(self, cid, label):
        self.compose("stop")
        directory = self.root / label
        directory.mkdir()
        subprocess.run(["docker", "cp", cid + ":/data/.", directory], check=True)
        return snapshot(directory)

    def api(self, path, data=None, *, method=None, token=None, headers=None,
            expected=None, raw=False, session=None):
        if session is None:
            session = "__Host-klippee_session=synthetic-owner" if self.mode == "oauth" else ""
        conn = http.client.HTTPConnection("127.0.0.1", PORT, timeout=30)
        h = {"Host": "upgrade.example.com", "Origin": ORIGIN, "Content-Type": "application/json"}
        if token:
            h["Authorization"] = "Bearer " + token
        elif session:
            h["Cookie"] = session
        if data is not None and not isinstance(data, bytes):
            data = json.dumps(data).encode()
        conn.request(method or ("POST" if data is not None else "GET"), "/api/" + path, data, {**h, **(headers or {})})
        res = conn.getresponse()
        body = res.read()
        conn.close()
        if res.status not in ([expected] if expected else [200, 201]):
            raise AssertionError((path, res.status))
        return body if raw else json.loads(body)

    def seed_sessions(self):
        # Existing OAuth sessions without contacting a real identity provider.
        self.compose("run", "--no-deps", "--rm", "--pull", "never", "-T", "app", "node", "-",
                     text=True, input=(Path(__file__).with_name("self-host-upgrade-sessions.mjs")).read_text())


def files(n):
    return [{"path": "printer.cfg", "role": "entrypoint", "public": False,
             "content": f"[include macros.cfg]\n[printer]\nkinematics: corexy\n# revision {n}\n"},
            {"path": "macros.cfg", "role": "macro", "public": False,
             "content": "[gcode_macro DEMO]\ngcode: M117 Ready ✓\n"}]


def library():
    nodes, selections, profiles = {}, [], []
    for kind in ["machine", "process", "filament"]:
        name = "Sample " + kind
        key = kind + ":" + name
        saved = {"inherits": "", "value": "saved"}
        nodes[key] = dict(kind=kind, name=name, parent=None, saved=saved, source_json=None)
        selections.append(dict(node=key, slot=0 if kind == "filament" else None, dirty=True,
                               effective={**saved, "value": "edited"}, changes={}))
        profiles.append(dict(node=key, custom=True, enabled=True))
    current = dict(format="klippee-orca-setup/v1", nodes=nodes, selections=selections)
    return dict(format="klippee-orca-library/v1", nodes=nodes, profiles=profiles, current=current)


def exercise_upgrade(app, previous, old, new, previous_id, candidate_id):
    api = app.api
    app.configure(previous, old)
    if app.mode == "oauth":
        app.seed_sessions()
    cid = app.start(previous_id)
    me = api("auth/me")
    assert me["user"]["id"] == ("owner" if app.mode == "oauth" else "self-hosted-user")
    repo = api("repos", {"empty": True, "name": "bench", "title": "Upgrade bench"})["repository"]["id"]
    base = "repos/" + repo
    sync = "sync/" + base
    api("printers", {"printer": {"id": "bench", "name": "Bench printer", "repositoryId": repo}})
    token = api(base + "/sync-tokens", {
        "name": "Printer", "printerId": "bench", "scopes": ["repo:read", "repo:write"],
    })["token"]
    rev = None
    for i in range(1, 4):
        staged = api(base + "/pending", dict(baseRevision=rev, files=files(i * 100)), method="PUT")
        rev = staged["desired"]["revision"]
        if i < 3:
            pull = api(sync + "/pull", token=token)["version"]
            assert pull["revision"] == rev
            api(sync + "/applied", {
                "desiredRevision": rev, "files": pull["files"], "protocolVersion": 2, "versionNumber": i,
            }, token=token)
    log = b"Stats 1.0: heater_bed: target=60 temp=55\nTransition to shutdown state: ADC out of range\n"
    diag = api(sync + "/diagnostics", gzip.compress(log), token=token, headers={
        "Content-Type": "application/gzip", "x-klippee-log-name": "klippy.log.gz",
        "x-klippee-original-size": str(len(log))})["upload"]["id"]
    state = {"workspaceDrafts": {"bench": "pending workspace edits"}, "selectedPrinterId": "bench"}
    api("app-state", dict(expectedRevision=None, state=state), method="PUT")
    asset = api("companion-assets", {"asset": {
        "kind": "machine", "title": "Machine fixture", "tags": ["sample"], "description": "Example machine",
        "content": '{"type":"machine","name":"fixture","nozzle_diameter":["0.4"]}',
    }})["asset"]["id"]
    api(f"companion-assets/{asset}/publish", {})
    pkg = dict(description="Upgrade fixture", files=files(120), hardware=["cartesian"], id="bench-package",
               name="bench-package", printer="Bench printer", tags=["fixture"], title="Bench package",
               variables=[], version="2026.05.22", warnings=[])
    api("private-packages", {"package": pkg})
    slug = api("public-packages", {"package": {"id": pkg["id"]}})["slug"]
    grant = api("orca/connection", {})["code"].split("#")[1]
    api("orca/library", {"hostVersion": "2.5.0-alpha", "library": library()}, token=grant)
    print("Created printer history, draft, sync token, diagnostic, workspace, assets, packages and Orca library")

    def readback():
        assert api("auth/me") == me
        if app.mode == "oauth":
            assert api("auth/me", session="")["user"] is None
            assert api("auth/me", session="__Host-klippee_session=synthetic-other")["user"]["id"] == "other"
            api(base + "/versions", expected=404, session="__Host-klippee_session=synthetic-other")
            api("repos", session="", expected=401)
        versions = api(base + "/versions")
        assert len(versions["versions"]) == 2
        assert versions["desired"]["pending"] and versions["desired"]["revision"] == rev
        assert versions["desired"]["files"] == files(300)
        assert api(sync + "/pull", token=token)["version"]["files"] == files(300)
        assert gzip.decompress(api("diagnostic-uploads/" + diag, raw=True)) == log
        assert api("app-state")["state"] == state
        return {path: api(path) for path in [
            "printers", base + "/versions", "app-state", "private-packages/bench-package",
            "packages/" + slug, "companion-assets/" + asset, "orca/library/export"]}

    baseline = readback()
    before = app.snapshot(cid, "before")
    check_fixtures(before, app.mode)
    app.upgrade(old, new)
    cid = app.start(candidate_id)
    after = app.snapshot(cid, "after")
    compare(before, after, sorted(p.name for p in Path("migrations").glob("*.sql")))
    app.start(candidate_id)
    now = readback()
    assert baseline == now, [p for p in baseline if baseline[p] != now[p]]
    print("Verified identity, original token, downloads and API responses")
    api(base + "/pending", dict(baseRevision=rev, files=files(400)), method="PUT")
    app.compose("stop")
    app.start(candidate_id)
    saved = api(base + "/versions")
    assert saved["versions"] == baseline[base + "/versions"]["versions"]
    assert saved["desired"]["files"] == files(400)
    assert api(sync + "/pull", token=token)["version"]["files"] == files(400)
    assert gzip.decompress(api("diagnostic-uploads/" + diag, raw=True)) == log
    print("Upgrade and restart passed. New changes persist alongside old history and blobs.")


def image_id(name):
    return subprocess.check_output(
        ["docker", "image", "inspect", name, "--format", "{{.Id}}"], text=True,
    ).strip()


def verify(previous, tag):
    old = (previous / "tag").read_text()
    assert TAG.fullmatch(old) and old != tag
    print(f"Verifying {old} -> {tag} on the same Compose volume")
    verify_files(CANDIDATE, ["compose.yaml", "default.env.example", APP])
    assert f"KLIPPEE_VERSION={tag}" in (CANDIDATE / "default.env.example").read_text().splitlines()
    image = os.environ["APP_IMAGE"]
    assert image.endswith(":" + tag)
    candidate_id = image_id(image)
    legacy = (previous / CAD).is_file()
    owner = os.environ["GITHUB_REPOSITORY"].split("/")[0].lower()
    previous_name = "klippee" if legacy else f"ghcr.io/{owner}/klippee"
    for archive in ([APP, CAD] if legacy else [APP]):
        subprocess.run(["docker", "image", "load", "-i", previous / archive], check=True)
    previous_id = image_id(f"{previous_name}:{old}")

    for mode in ("local", "oauth"):
        print(f"::group::Upgrade {old} to {tag} ({mode})")
        if mode == "oauth":
            # Restore the actual offline release artifact, then verify that
            # Compose runs exactly the same image tested for the registry.
            loaded = subprocess.check_output(["docker", "image", "load", "-i", CANDIDATE / APP], text=True)
            assert f"Loaded image: {image}" in loaded.splitlines(), "Archive missing the release tag"
            assert image_id(image) == candidate_id, "Offline image differs from the built candidate"
        with tempfile.TemporaryDirectory(prefix="klippee-upgrade-") as directory:
            app = Installation(Path(directory), mode)
            try:
                exercise_upgrade(app, previous, old, tag, previous_id, candidate_id)
            finally:
                if (app.root / "compose.yaml").exists():
                    app.compose("down", "--volumes", "--remove-orphans")
        print("::endgroup::")
    assert image_id(image) == candidate_id, "Release image tag changed during verification"


if __name__ == "__main__":
    if not __debug__ or os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted":
        raise SystemExit("Run on an isolated GitHub-hosted runner with Python assertions enabled")
    command, = sys.argv[1:]
    tag = os.environ["RELEASE_TAG"]
    if not TAG.fullmatch(tag):
        raise SystemExit("Invalid release tag")
    directory = Path(os.environ["RUNNER_TEMP"]) / "klippee-previous"
    if command == "download":
        download_previous(directory, tag)
    elif command == "verify":
        verify(directory, tag)
    else:
        raise SystemExit("Expected download or verify")
