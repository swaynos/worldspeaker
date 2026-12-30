#!/usr/bin/env python3
"""Complete installed mod set, generated-world offline backup and private boot."""
from datetime import datetime, timezone
from contextlib import closing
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

LISTS = ["whitelist.json", "banned-players.json", "banned-ips.json", "ops.json", "usercache.json"]


def run(args, timeout=30):
    return subprocess.run(list(map(str, args)), capture_output=True, text=True, check=True, timeout=timeout).stdout.strip()


def sha(path):
    value = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            value.update(block)
    return value.hexdigest()


def write(path, value):
    path.write_text(json.dumps(value, indent=2) + "\n")


def world_files(data):
    result = {}
    paths = [p for p in (data / "world").rglob("*") if p.is_file()]
    paths += [data / name for name in LISTS if (data / name).exists()]
    for path in sorted(paths):
        relative = str(path.relative_to(data))
        if relative == "world/session.lock":
            continue
        assert not path.is_symlink() and path.stat().st_nlink == 1
        result[relative] = {"path": relative, "size": path.stat().st_size, "sha256": sha(path)}
    return result


def main():
    os.umask(0o077)
    root = Path(sys.argv[1]).resolve()
    if not root.name.startswith("full-set-restoration-") or root.stat().st_mode & 0o077:
        raise ValueError("Private fixture root required")
    def interrupted(_signal, _frame):
        raise InterruptedError("Fixture service owner stopped")
    signal.signal(signal.SIGTERM, interrupted)
    home = Path.home()
    production = home / "minecraft/server"
    runtime = home / ".local/share/worldspeaker/production/runtime"
    fixtures = home / ".local/share/worldspeaker-tests"
    baseline = fixtures / "border-hkdg2ms0/whitelist-administration.jar"
    candidate = fixtures / "world-save-6skf_jnu/whitelist-administration.jar"
    assert sha(baseline) == "29a779e245cc63d39046d867b762fa5073fdb6375af532adcd190c4879f858fd"
    assert sha(candidate) == "b1cffca166677ed66a1ecc223186771b4a5780b80aa3011e17a34912c86e26f8"
    data = root / "data"
    data.mkdir(mode=0o700)
    for name in ["libraries", "versions", ".fabric/server"]:
        target = data / name
        target.parent.mkdir(parents=True, exist_ok=True)
        run(["cp", "-a", "--reflink=auto", production / name, target], timeout=120)
    launcher = next(production.glob("fabric-server-*.jar"))
    shutil.copy2(launcher, data / launcher.name)
    (data / "mods").mkdir(mode=0o700)
    inventory = []
    for path in sorted((production / "mods").glob("*.jar")):
        assert path.is_file() and not path.is_symlink() and path.stat().st_nlink == 1
        digest = sha(path)
        with zipfile.ZipFile(path) as archive:
            metadata = json.loads(archive.read("fabric.mod.json"))
        assert metadata["id"] != "worldspeaker_administration"
        shutil.copy2(path, data / "mods" / path.name)
        assert sha(data / "mods" / path.name) == digest
        inventory.append({"file": path.name, "id": metadata["id"], "version": metadata["version"], "sha256": digest})
    assert {m["id"] for m in inventory} == {"tripwireduper", "villagerpickup", "fabric-api", "voicechat", "worldspeaker"}
    # No production configuration, credential, history or live world is copied.
    # The native companion loads, but its external connection is intentionally unconfigured.
    password = secrets.token_urlsafe(32)
    properties = "\n".join([
        "server-ip=", "server-port=25565", "online-mode=true", "enforce-secure-profile=true",
        "white-list=true", "enable-rcon=true", "rcon.port=25575", "rcon.password=" + password,
        "broadcast-rcon-to-ops=false", "max-players=1", "view-distance=2", "simulation-distance=2",
        "level-name=world", "level-type=minecraft:flat", "generate-structures=false", ""])
    (data / "server.properties").write_text(properties)
    (data / "eula.txt").write_text("eula=true\n")
    for name in LISTS:
        (data / name).write_text("[]\n")
    source_state = root / "native-state"
    source_state.mkdir(mode=0o700)
    for path in (fixtures / "world-save-6skf_jnu/state").glob("*.json"):
        shutil.copy2(path, source_state / path.name)
    receipt_hashes = {p.name: sha(p) for p in source_state.iterdir()}
    assert receipt_hashes
    audit = root / "audit"
    audit.mkdir(mode=0o700)
    for name in ["save-operations.sqlite", "save-jobs.sqlite", "save-receipts.sqlite"]:
        with closing(sqlite3.connect((fixtures / "world-save-6skf_jnu" / name).as_uri() + "?mode=ro", uri=True)) as before:
            with closing(sqlite3.connect(audit / name)) as after:
                before.backup(after)
                assert after.execute("pragma integrity_check").fetchone() == ("ok",)
                # Seal the fixture copy before hashing it. sqlite3's transaction
                # context manager alone does not close a connection/WAL sidecars.
                after.commit()
                assert after.execute("pragma journal_mode=delete").fetchone() == ("delete",)
        assert not list(audit.glob("*-wal")) and not list(audit.glob("*-shm"))
    audit_hashes = {p.name: sha(p) for p in audit.iterdir()}
    image = run(["docker", "inspect", "--format", "{{.Image}}", "VoiceSurvival"])
    identity = {"mods": inventory, "administration": sha(candidate), "image": image,
                "launcher": sha(data / launcher.name), "java": sha(runtime / "java/bin/java")}
    runtime_identity = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
    world = str(uuid.uuid4())
    write(root / "fixture.json", {"worldId": world, "runtimeIdentity": runtime_identity})
    write(root / "runtime-identity.json", identity)
    name = "WorldspeakerFullSetFixture-" + secrets.token_hex(6)
    active = False
    phases = []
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
    def snapshot(action, backup=None):
        args = [runtime / "node/bin/node", root / "full-set-snapshot.mjs", root, action]
        if backup:
            args.append(backup)
        return json.loads(run(args, timeout=90))
    def verify_parked():
        assert {p.name: sha(p) for p in source_state.iterdir()} == receipt_hashes
        assert {p.name: sha(p) for p in audit.iterdir()} == audit_hashes
    def install(directory, jar):
        assert not exists()
        target = directory / "mods/whitelist-administration.jar"
        temporary = directory / "mods/.administration-staging"
        shutil.copy2(jar, temporary)
        os.replace(temporary, target)
        assert sha(target) == sha(jar)
    def start(label, directory, native_state):
        nonlocal active
        assert not exists()
        installed = directory / "mods"
        assert {p.name: sha(p) for p in installed.glob("*.jar") if p.name != "whitelist-administration.jar"} == \
               {row["file"]: row["sha256"] for row in inventory}
        args = [
            "docker", "run", "-d", "--name", name, "--network", "none", "--pull", "never",
            "--hostname", "ws-full-set", "--add-host", "ws-full-set:127.0.0.1",
            "--user", f"{os.getuid()}:{os.getgid()}", "--cpus", "2", "--memory", "2g",
            "--pids-limit", "256", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
            "-v", f"{directory}:/data", "-v", f"{native_state}:/admin-state",
            "-v", f"{runtime / 'java'}:/opt/ws-java:ro", "-w", "/data",
            "-e", "RCON_PASSWORD=" + password, "-e", "RCON_PORT=25575",
            "--entrypoint", "/opt/ws-java/bin/java", image, "-Xmx1G",
            "-Dworldspeaker.administration.enabled=false", "-Dworldspeaker.administration.world=" + world,
            "-Dworldspeaker.administration.state=/admin-state", "-jar", launcher.name, "nogui"]
        run(args)
        active = True
        deadline = time.monotonic() + 110
        while time.monotonic() < deadline:
            logs = subprocess.run(["docker", "logs", name], capture_output=True, text=True)
            text = logs.stdout + logs.stderr
            if "Done (" in text and "RCON running" in text:
                break
            if run(["docker", "inspect", "--format", "{{.State.Running}}", name]) != "true":
                (root / (label + "-failed.log")).write_text(text)
                raise RuntimeError("Full-set startup failed; diagnostics retained")
            time.sleep(0.25)
        else:
            raise RuntimeError("Full-set readiness expired")
        for mod in [row["id"] for row in inventory] + ["worldspeaker_administration"]:
            assert mod in text, "Mod absent from startup log: " + mod
        assert "players online" in rcon("list")
        # Vanilla help inspects registration without invoking a player conversation.
        reply = rcon("help worldspeaker")
        (root / (label + "-native-command-probes.json")).write_text(json.dumps({"vanillaHelp": reply}) + "\n")
        assert "worldspeaker" in reply and "Unknown command" not in reply
        for command in ["wswhitelist", "wsplayer", "wsworld", "wsmoderation"]:
            result = rcon(command + " inspect invalid")
            assert "Unknown" in result and "WSADMIN1:" not in result
        inspected = json.loads(run(["docker", "inspect", name]))[0]
        assert inspected["HostConfig"]["NetworkMode"] == "none" and not inspected["HostConfig"]["PortBindings"]
        (root / (label + "-startup.log")).write_text(text)
        phases.append({"phase": label, "minecraftReady": True, "allProductionModJarsMatched": True,
                       "nativeCommandRegistered": True, "administrationBridgesAbsent": True,
                       "administrationSHA256": sha(directory / "mods/whitelist-administration.jar"),
                       "network": "none", "publishedPorts": []})
        verify_parked()
    def loaded(dimension):
        deadline = time.monotonic() + 35
        while time.monotonic() < deadline:
            if "players online" in rcon(f"execute in {dimension} if loaded 8 69 8 run list"):
                return
            time.sleep(0.2)
        raise RuntimeError("Fixture dimension chunk readiness expired")
    def verify_witness():
        for dimension, block in [("minecraft:overworld", "gold_block"), ("minecraft:the_nether", "diamond_block"),
                                 ("minecraft:the_end", "emerald_block")]:
            loaded(dimension)
            assert "players online" in rcon(f"execute in {dimension} if block 8 69 8 minecraft:{block} run list")
        assert "7" in rcon("data get block 9 69 8 Items[0].count")
        assert "37" in rcon("scoreboard players get FullSetWitness RestoreWitness")
    try:
        install(data, baseline)
        start("baseline-full-set", data, source_state)
        try:
            snapshot("source")
        except subprocess.CalledProcessError:
            online_backup_refused = True
        else:
            raise AssertionError("Running world incorrectly admitted for backup")
        stop()
        install(data, candidate)
        start("candidate-full-set", data, source_state)
        for dimension in ["minecraft:overworld", "minecraft:the_nether", "minecraft:the_end"]:
            rcon(f"execute in {dimension} run forceload add 0 0")
            loaded(dimension)
        for dimension, block in [("minecraft:overworld", "gold_block"), ("minecraft:the_nether", "diamond_block"),
                                 ("minecraft:the_end", "emerald_block")]:
            rcon(f"execute in {dimension} run setblock 8 69 8 minecraft:{block}")
        rcon("setblock 9 69 8 minecraft:chest")
        rcon("item replace block 9 69 8 container.0 with minecraft:diamond 7")
        rcon("scoreboard objectives add RestoreWitness dummy")
        rcon("scoreboard players set FullSetWitness RestoreWitness 37")
        rcon("gamerule minecraft:keep_inventory true")
        verify_witness()
        stop()
        # All files in the stopped fixture's world, not a bounded chunk sample.
        original = world_files(data)
        created = snapshot("create")
        backup = created["backup"]["backup"]
        backup_dir = root / "snapshot-state/backups" / backup
        manifest = json.loads((backup_dir / "manifest.json").read_text())
        assert {row["path"]: row for row in manifest["files"]} == original
        assert world_files(backup_dir / "data") == original
        assert world_files(data) == original
        restored = snapshot("restore", backup)
        restoration = restored["restoration"]
        assert restored["executionAuthority"] is False
        payload = root / "snapshot-state/restores" / restoration / "data"
        assert world_files(payload) == original
        boot = root / "restored-boot"
        run(["cp", "-a", "--reflink=auto", payload, boot], timeout=120)
        for entry in ["libraries", "versions", ".fabric/server", "mods"]:
            target = boot / entry
            target.parent.mkdir(parents=True, exist_ok=True)
            run(["cp", "-a", "--reflink=auto", data / entry, target], timeout=120)
        for entry in [launcher.name, "server.properties", "eula.txt"]:
            shutil.copy2(data / entry, boot / entry)
        # New generated configuration is restored separately; never clone production secrets.
        if (data / "config").exists():
            run(["cp", "-a", "--reflink=auto", data / "config", boot / "config"])
        restored_state = root / "restored-native-state"
        restored_state.mkdir(mode=0o700)
        start("restored-candidate", boot, restored_state)
        verify_witness()
        stop()
        assert not list(restored_state.iterdir())
        install(boot, baseline)
        start("restored-code-rollback", boot, restored_state)
        verify_witness()
        stop()
        assert not list(restored_state.iterdir())
        assert world_files(data) == original
        assert world_files(backup_dir / "data") == original
        assert world_files(payload) == original
        assert snapshot("verify", backup)["backup"] == backup
        verify_parked()
        with closing(sqlite3.connect((audit / "save-operations.sqlite").as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
            operation_states = dict(db.execute("select state,count(*) from operations group by state"))
        assert operation_states.get("unknown") == 1
        assert {p.name: sha(p) for p in (production / "mods").glob("*.jar")} == \
               {row["file"]: row["sha256"] for row in inventory}
        report = {"method": "complete installed mod binaries in a generated isolated world; offline backup and restored boots",
                  "modInventory": inventory, "phases": phases, "onlineBackupRefused": online_backup_refused,
                  "backup": created, "restoration": restored, "independentAllFileManifestMatch": True,
                  "dimensionsWitnessed": ["minecraft:overworld", "minecraft:the_nether", "minecraft:the_end"],
                  "restoredChestDiamonds": 7, "restoredScoreboard": 37,
                  "originalOfflineTreeUnchanged": True, "backupAndImmutableRestoreUnchangedByBoot": True,
                  "parkedAuditHashes": audit_hashes, "parkedNativeReceiptHashes": receipt_hashes,
                  "operationStatesPreserved": operation_states, "restoredNativeStateRemainedEmpty": True,
                  "productionWorldCopied": False, "productionConfigCopied": False,
                  "productionModHashesUnchanged": True, "authenticatedMinecraftClients": False,
                  "companionConnected": False, "voiceChatClientQualified": False, "productionMutationsEnabled": False,
                  "finishedAt": datetime.now(timezone.utc).isoformat()}
    finally:
        if active or exists():
            logs = subprocess.run(["docker", "logs", name], capture_output=True, text=True)
            (root / "last-container.log").write_text(logs.stdout + logs.stderr)
        stop()
    assert not exists()
    report["containerRemoved"] = True
    write(root / "evidence.json", report)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
