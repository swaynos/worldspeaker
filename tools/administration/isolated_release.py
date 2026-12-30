"""Private qualification release store. Not a production installer or model API."""
from contextlib import contextmanager
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import secrets
import sqlite3
import tarfile
import zipfile

PROFILE = {"node": "24.22.1", "openclaw": "2026.12.4", "minecraft": "26.3",
           "fabricLoader": "0.20.1", "fabricApi": "0.169.0+26.3", "javaMajor": 25}
FILES = {"service.mjs", "plugin.tgz", "native.jar"}


def digest(value):
    return hashlib.sha256(value).hexdigest()


def encoded(value):
    return (json.dumps(value, sort_keys=True, indent=2) + "\n").encode()


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write_new(path, content):
    with path.open("xb") as output:
        os.chmod(path, 0o600)
        output.write(content)
        output.flush()
        os.fsync(output.fileno())
    sync_dir(path.parent)


def private(path, directory=False):
    info = path.lstat()
    if path.is_symlink() or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("Unsafe qualification storage")
    if directory:
        if not path.is_dir() or path.resolve() != path:
            raise ValueError("Unsafe qualification directory")
    elif not path.is_file() or info.st_nlink != 1:
        raise ValueError("Unsafe qualification file")


class IsolatedRelease:
    def __init__(self, root):
        self.root = Path(root).absolute()
        private(self.root, directory=True)
        if not self.root.name.startswith("release-qualification-"):
            raise ValueError("Dedicated qualification directory required")
        marker = self.root / "qualification.json"
        if not marker.exists():
            write_new(marker, encoded({"purpose": "isolated_deployment_qualification", "schema": 1}))
        private(marker)
        if json.loads(marker.read_text()) != {"purpose": "isolated_deployment_qualification", "schema": 1}:
            raise ValueError("Not an isolated qualification store")
        for name in ["releases", "backups", "data"]:
            path = self.root / name
            path.mkdir(mode=0o700, exist_ok=True)
            private(path, directory=True)

    @contextmanager
    def locked(self):
        path = self.root / ".release.lock"
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        try:
            os.write(fd, str(os.getpid()).encode())
            os.fsync(fd)
            yield
        finally:
            os.close(fd)
            path.unlink()
            sync_dir(self.root)

    def current(self):
        link = self.root / "current"
        if not link.is_symlink():
            if link.exists():
                raise ValueError("Unexpected release pointer")
            return None
        target = os.readlink(link)
        if not target.startswith("releases/") or len(target) != 9 + 64:
            raise ValueError("Unsafe release pointer")
        identity = target[9:]
        if any(char not in "0123456789abcdef" for char in identity):
            raise ValueError("Invalid release identity")
        self.verify(identity)
        return identity

    @staticmethod
    def validate(manifest, files):
        if set(manifest) != {"version", "compatibility", "stateSchema", "mutationGates", "files"}:
            raise ValueError("Invalid release manifest")
        if not isinstance(manifest["version"], str) or not 1 <= len(manifest["version"]) <= 80:
            raise ValueError("Invalid release version")
        if manifest["compatibility"] != PROFILE or manifest["stateSchema"] != 1:
            raise ValueError("Incompatible release")
        if manifest["mutationGates"] != {"source": False, "service": False, "native": False}:
            raise ValueError("Mutation gates must remain disabled")
        if set(files) != FILES or manifest["files"] != {name: digest(value) for name, value in files.items()}:
            raise ValueError("Release contents mismatch")
        with tarfile.open(fileobj=io.BytesIO(files["plugin.tgz"]), mode="r:gz") as archive:
            members = archive.getmembers()
            names = [member.name for member in members if member.isfile()]
            if set(names) != {"package/package.json", "package/openclaw.plugin.json", "package/dist/plugin.mjs"} or len(names) != 3:
                raise ValueError("Unexpected plugin package")
            if any(not (member.isfile() or member.isdir()) or member.size > 2 * 1024 * 1024 or
                   PurePosixPath(member.name).is_absolute() or ".." in PurePosixPath(member.name).parts for member in members):
                raise ValueError("Unsafe plugin archive")
            package = json.load(archive.extractfile("package/package.json"))
            plugin = json.load(archive.extractfile("package/openclaw.plugin.json"))
            if package.get("name") != "@worldspeaker/administration" or package.get("engines") != {"node": PROFILE["node"]} or \
               package.get("peerDependencies") != {"openclaw": PROFILE["openclaw"]} or \
               plugin.get("id") != "worldspeaker-administration" or \
               plugin.get("contracts") != {"tools": ["worldspeaker_admin_status", "worldspeaker_admin_players"]}:
                raise ValueError("Incompatible plugin contract")
        with zipfile.ZipFile(io.BytesIO(files["native.jar"])) as archive:
            names = archive.namelist()
            if len(names) != len(set(names)) or any("/fixture/" in name for name in names):
                raise ValueError("Unexpected native artifact contents")
            metadata = json.loads(archive.read("fabric.mod.json"))
            if metadata.get("id") != "worldspeaker_administration" or \
               metadata.get("depends", {}).get("minecraft") != "=" + PROFILE["minecraft"] or \
               metadata.get("depends", {}).get("fabricloader") != "=" + PROFILE["fabricLoader"]:
                raise ValueError("Incompatible native artifact")

    def stage(self, archive_bytes):
        if not archive_bytes or len(archive_bytes) > 8 * 1024 * 1024:
            raise ValueError("Release archive bounds")
        identity = digest(archive_bytes)
        with self.locked():
            with tarfile.open(fileobj=io.BytesIO(archive_bytes), mode="r:gz") as archive:
                members = archive.getmembers()
                if len(members) != 4 or any(not member.isfile() or member.name not in FILES | {"manifest.json"} or
                                            member.size > 4 * 1024 * 1024 for member in members) or \
                   len({member.name for member in members}) != 4 or sum(member.size for member in members) > 8 * 1024 * 1024:
                    raise ValueError("Unsafe release archive")
                files = {member.name: archive.extractfile(member).read() for member in members}
            manifest = json.loads(files.pop("manifest.json"))
            self.validate(manifest, files)
            destination = self.root / "releases" / identity
            if destination.exists():
                self.verify(identity)
                return identity
            destination.mkdir(mode=0o700)
            for name, content in files.items():
                write_new(destination / name, content)
            write_new(destination / "manifest.json", encoded(manifest))
            write_new(destination / "archive.sha256", (identity + "\n").encode())
            sync_dir(destination.parent)
            self.verify(identity)
            return identity

    def verify(self, identity):
        if len(identity) != 64 or any(char not in "0123456789abcdef" for char in identity):
            raise ValueError("Invalid release identity")
        path = self.root / "releases" / identity
        private(path, directory=True)
        if {entry.name for entry in path.iterdir()} != FILES | {"manifest.json", "archive.sha256"}:
            raise ValueError("Unexpected staged contents")
        for name in FILES | {"manifest.json", "archive.sha256"}:
            private(path / name)
        if (path / "archive.sha256").read_text().strip() != identity:
            raise ValueError("Incomplete release")
        manifest = json.loads((path / "manifest.json").read_text())
        self.validate(manifest, {name: (path / name).read_bytes() for name in FILES})
        return manifest

    def _switch(self, identity):
        temporary = self.root / (".current-" + secrets.token_hex(8))
        temporary.symlink_to("releases/" + identity)
        os.replace(temporary, self.root / "current")
        sync_dir(self.root)

    def activate(self, identity, assert_stopped):
        with self.locked():
            if assert_stopped() is not True:
                raise ValueError("Native service/container quiescence required")
            self.verify(identity)
            previous = self.current()
            if previous == identity:
                return {"changed": False, "current": identity}
            config = self.root / "service.json"
            private(config)
            content = config.read_bytes()
            settings = json.loads(content)
            if settings.get("mutationsEnabled") is not False:
                raise ValueError("Service mutations must remain disabled")
            backup_id = secrets.token_hex(16)
            backup = self.root / "backups" / backup_id
            backup.mkdir(mode=0o700)
            write_new(backup / "service.json", content)
            databases = {}
            for source in sorted((self.root / "data").glob("*.sqlite")):
                private(source)
                with sqlite3.connect(source.as_uri() + "?mode=ro", uri=True) as before:
                    with sqlite3.connect(backup / source.name) as after:
                        os.chmod(backup / source.name, 0o600)
                        before.backup(after)
                        if after.execute("PRAGMA integrity_check").fetchone() != ("ok",):
                            raise ValueError("Database backup integrity failed")
                with (backup / source.name).open("rb") as file:
                    os.fsync(file.fileno())
                databases[source.name] = digest((backup / source.name).read_bytes())
            receipt = {"before": previous, "after": identity, "stateSchema": 1,
                       "configSHA256": digest(content), "databases": databases}
            write_new(backup / "receipt.json", encoded(receipt))
            sync_dir(backup)
            if assert_stopped() is not True or self.current() != previous or config.read_bytes() != content:
                raise ValueError("Deployment scope changed; pointer not switched")
            self._switch(identity)
            return {"changed": True, "current": identity, "backup": backup_id}

    def rollback(self, backup_id, assert_stopped):
        if len(backup_id) != 32 or any(char not in "0123456789abcdef" for char in backup_id):
            raise ValueError("Invalid backup identity")
        with self.locked():
            if assert_stopped() is not True:
                raise ValueError("Native service/container quiescence required")
            backup = self.root / "backups" / backup_id
            private(backup, directory=True)
            private(backup / "receipt.json")
            receipt = json.loads((backup / "receipt.json").read_text())
            if receipt["stateSchema"] != 1 or receipt["before"] is None or self.current() != receipt["after"]:
                raise ValueError("Rollback scope mismatch")
            self.verify(receipt["before"])
            private(backup / "service.json")
            content = (backup / "service.json").read_bytes()
            if digest(content) != receipt["configSHA256"] or (self.root / "service.json").read_bytes() != content:
                raise ValueError("Configuration changed; owner reconciliation required")
            for name, expected in receipt["databases"].items():
                if Path(name).name != name or not name.endswith(".sqlite"):
                    raise ValueError("Unsafe database backup")
                private(backup / name)
                if digest((backup / name).read_bytes()) != expected:
                    raise ValueError("Backup digest mismatch")
                with sqlite3.connect((backup / name).as_uri() + "?mode=ro", uri=True) as db:
                    if db.execute("PRAGMA integrity_check").fetchone() != ("ok",):
                        raise ValueError("Backup corruption")
            if assert_stopped() is not True or self.current() != receipt["after"]:
                raise ValueError("Rollback owner changed")
            # Do NOT restore an older journal/receipt database or erase newer audit.
            self._switch(receipt["before"])
            return {"current": receipt["before"], "databasesRestored": False,
                    "reason": "Code rollback preserves current durable authority and uncertainty"}
