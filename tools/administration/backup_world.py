#!/usr/bin/env python3
"""Make a consistent VoiceSurvival world backup on server-host before maintenance."""
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tarfile


def rcon(command):
    return subprocess.run(["docker", "exec", "VoiceSurvival", "rcon-cli", command],
                          capture_output=True, text=True, check=True, timeout=30).stdout.strip()


def main():
    inspect = json.loads(subprocess.run(["docker", "inspect", "VoiceSurvival"],
                                       capture_output=True, text=True, check=True).stdout)[0]
    data = Path(next(m["Source"] for m in inspect["Mounts"] if m["Destination"] == "/data"))
    values = dict(line.split("=", 1) for line in (data / "server.properties").read_text().splitlines()
                  if "=" in line and not line.startswith("#"))
    world = values["level-name"]
    if world != "world" or not (data / world / "level.dat").is_file():
        raise ValueError("Unexpected world layout")
    root = Path.home() / ".local/share/worldspeaker/production/evidence"
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    backup = root / ("world-maintenance-" + stamp)
    backup.mkdir(mode=0o700)
    archive = backup / "world.tar.gz"
    try:
        off = rcon("save-off")
        if "disabled" not in off.lower():
            raise ValueError("Save-off not verified")
        saved = rcon("save-all flush")
        if "saved" not in saved.lower():
            raise ValueError("World save not verified")
        with archive.open("xb") as output:
            os.chmod(archive, 0o600)
            subprocess.run(["tar", "-czf", "-", "-C", str(data), world], stdout=output, check=True, timeout=300)
        with tarfile.open(archive, "r:gz") as tar:
            files = [m for m in tar.getmembers() if m.isfile()]
            if not any(m.name == "world/level.dat" for m in files):
                raise ValueError("Backup lacks level.dat")
            # Read every payload through gzip to detect truncation or corruption.
            for member in files:
                source = tar.extractfile(member)
                while source.read(1024 * 1024):
                    pass
        digest = hashlib.sha256()
        with archive.open("rb") as source:
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(chunk)
        report = {"archive": str(archive), "sha256": digest.hexdigest(), "files": len(files),
                  "bytes": archive.stat().st_size, "worldSaved": True, "archiveVerified": True,
                  "restorationTested": False}
        with (backup / "receipt.json").open("x") as output:
            os.chmod(output.name, 0o600)
            json.dump(report, output, indent=2)
        print(json.dumps(report))
    finally:
        enabled = rcon("save-on")
        if "enabled" not in enabled.lower():
            raise ValueError("CRITICAL: automatic world saving could not be verified")


if __name__ == "__main__":
    main()
