#!/usr/bin/env python3
"""Boot two qualified native artifacts and roll back, disabled in a new world."""
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import signal
import sqlite3
import subprocess
import sys
import time
import uuid
import zipfile


def run(args, timeout=30):
    return subprocess.run(args, capture_output=True, text=True, check=True, timeout=timeout).stdout.strip()


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    os.umask(0o077)
    root = Path(sys.argv[1]).resolve()
    if not root.name.startswith("native-release-qualification-") or root.stat().st_mode & 0o077:
        raise ValueError("Private native qualification root required")
    def interrupted(_signal, _frame):
        raise InterruptedError("Native qualification owner stopped")
    signal.signal(signal.SIGTERM, interrupted)
    production = Path.home() / "minecraft/server"
    runtime = Path.home() / ".local/share/worldspeaker/production/runtime"
    fixture_parent = Path.home() / ".local/share/worldspeaker-tests"
    jars = [
        (fixture_parent / "border-hkdg2ms0/whitelist-administration.jar",
         "29a779e245cc63d39046d867b762fa5073fdb6375af532adcd190c4879f858fd"),
        (fixture_parent / "world-save-6skf_jnu/whitelist-administration.jar",
         "b1cffca166677ed66a1ecc223186771b4a5780b80aa3011e17a34912c86e26f8")]
    for path, expected in jars:
        assert sha(path) == expected
        with zipfile.ZipFile(path) as archive:
            assert not any("/fixture/" in name for name in archive.namelist())
            assert json.loads(archive.read("fabric.mod.json"))["id"] == "worldspeaker_administration"
    data = root / "data"
    data.mkdir(mode=0o700)
    for name in ["libraries", "versions", ".fabric/server"]:
        destination = data / name
        destination.parent.mkdir(parents=True, exist_ok=True)
        run(["cp", "-a", "--reflink=auto", str(production / name), str(destination)], timeout=120)
    launcher = next(production.glob("fabric-server-*.jar"))
    shutil.copy2(launcher, data / launcher.name)
    mods = data / "mods"
    mods.mkdir()
    shutil.copy2(production / "mods/fabric-api-0.169.0+26.3.jar", mods)
    state = root / "native-state"
    state.mkdir(mode=0o700)
    # Keep genuine fixture native receipts byte-for-byte, but never execute them.
    original_state = fixture_parent / "world-save-6skf_jnu/state"
    for path in original_state.glob("*.json"):
        shutil.copy2(path, state / path.name)
    state_before = {p.name: sha(p) for p in state.iterdir()}
    assert state_before
    backups = root / "backups"
    backups.mkdir(mode=0o700)
    for name in ["save-operations.sqlite", "save-jobs.sqlite", "save-receipts.sqlite"]:
        source = fixture_parent / "world-save-6skf_jnu" / name
        with sqlite3.connect(source.as_uri() + "?mode=ro", uri=True) as before:
            with sqlite3.connect(backups / name) as after:
                before.backup(after)
                assert after.execute("pragma integrity_check").fetchone() == ("ok",)
        shutil.copy2(backups / name, root / name)
    audit_before = {p.name: sha(p) for p in root.glob("*.sqlite")}
    password = secrets.token_urlsafe(32)
    properties = "\n".join([
        "server-ip=", "server-port=25565", "online-mode=true", "enforce-secure-profile=true",
        "white-list=true", "enable-rcon=true", "rcon.port=25575", "rcon.password=" + password,
        "broadcast-rcon-to-ops=false", "max-players=1", "view-distance=2", "simulation-distance=2",
        "level-name=world", "level-type=minecraft:flat", "generate-structures=false", ""])
    (data / "server.properties").write_text(properties)
    (data / "eula.txt").write_text("eula=true\n")
    (data / "whitelist.json").write_text("[]")
    image = run(["docker", "inspect", "--format", "{{.Image}}", "VoiceSurvival"])
    name = "WorldspeakerNativeReleaseFixture-" + secrets.token_hex(6)
    world = str(uuid.uuid4())
    active = False
    evidence = []
    def exists():
        return subprocess.run(["docker", "inspect", name], capture_output=True).returncode == 0
    def stop():
        nonlocal active
        if exists():
            if run(["docker", "inspect", "--format", "{{.State.Running}}", name]) == "true":
                run(["docker", "stop", "--time", "90", name], timeout=110)
            assert run(["docker", "inspect", "--format", "{{.State.Running}}", name]) == "false"
            run(["docker", "rm", name])
        active = False
    def rcon(command):
        return run(["docker", "exec", name, "rcon-cli", command], timeout=10)
    def phase(label, index):
        nonlocal active
        assert not exists(), "Never replace a mod while its JVM is running"
        path, expected = jars[index]
        installed = mods / "whitelist-administration.jar"
        temporary = mods / ".administration-staging"
        shutil.copy2(path, temporary)
        os.replace(temporary, installed)
        assert sha(installed) == expected
        args = [
            "docker", "run", "-d", "--name", name, "--network", "none", "--pull", "never",
            "--hostname", "ws-native-release", "--add-host", "ws-native-release:127.0.0.1",
            "--user", f"{os.getuid()}:{os.getgid()}", "--cpus", "2", "--memory", "2g",
            "--pids-limit", "256", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
            "-v", f"{data}:/data", "-v", f"{state}:/admin-state",
            "-v", f"{runtime / 'java'}:/opt/ws-java:ro", "-w", "/data",
            "-e", "RCON_PASSWORD=" + password, "-e", "RCON_PORT=25575",
            "--entrypoint", "/opt/ws-java/bin/java", image, "-Xmx1G",
            "-Dworldspeaker.administration.enabled=false",
            "-Dworldspeaker.administration.world=" + world,
            "-Dworldspeaker.administration.state=/admin-state", "-jar", launcher.name, "nogui"]
        run(args)
        active = True
        deadline = time.monotonic() + 100
        while time.monotonic() < deadline:
            logs = subprocess.run(["docker", "logs", name], capture_output=True, text=True)
            text = logs.stdout + logs.stderr
            if "Done (" in text and "RCON running" in text:
                break
            if run(["docker", "inspect", "--format", "{{.State.Running}}", name]) != "true":
                raise RuntimeError("Native startup failed; inspect retained phase log")
            time.sleep(0.25)
        else:
            raise RuntimeError("Native startup readiness expired")
        assert "worldspeaker_administration" in text
        assert "WorldSaveRevisionMixin" not in text or "ERROR" not in text
        assert "players online" in rcon("list")
        for command in ["wswhitelist", "wsplayer", "wsworld", "wsmoderation"]:
            result = rcon(command + " inspect invalid")
            assert "Unknown" in result and "WSADMIN1:" not in result
        assert {p.name: sha(p) for p in state.iterdir()} == state_before
        assert {p.name: sha(p) for p in root.glob("*.sqlite")} == audit_before
        inspect = json.loads(run(["docker", "inspect", name]))[0]
        assert inspect["HostConfig"]["NetworkMode"] == "none"
        assert not inspect["HostConfig"]["PortBindings"]
        (root / (label + "-startup.log")).write_text(text)
        evidence.append({"phase": label, "jarSHA256": expected, "minecraftReady": True,
                         "administrationModListed": True, "allFourBridgesAbsent": True,
                         "nativeReceiptsUnchanged": True, "auditDatabasesUnchanged": True,
                         "network": "none", "publishedPorts": []})
        stop()
    try:
        for label, index in [("baseline", 0), ("candidate", 1), ("candidate-restart", 1), ("rollback", 0)]:
            phase(label, index)
        with sqlite3.connect((root / "save-operations.sqlite").as_uri() + "?mode=ro", uri=True) as db:
            states = dict(db.execute("select state,count(*) from operations group by state").fetchall())
        assert states.get("unknown") == 1
        report = {"method": "actual isolated Fabric boots baseline/candidate/restart/rollback; bridge disabled",
                  "productionChanged": False, "authenticatedClients": False, "mutationsEnabled": False,
                  "nativeReceipts": state_before, "auditHashes": audit_before, "operationStates": states,
                  "phases": evidence, "javaVersion": run([str(runtime / "java/bin/java"), "--version"]),
                  "finishedAt": datetime.now(timezone.utc).isoformat()}
    finally:
        if active or exists():
            logs = subprocess.run(["docker", "logs", name], capture_output=True, text=True)
            (root / "last-container.log").write_text(logs.stdout + logs.stderr)
        stop()
    assert not exists()
    report["containerRemoved"] = True
    (root / "evidence.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
