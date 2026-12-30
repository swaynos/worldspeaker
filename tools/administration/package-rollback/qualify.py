#!/usr/bin/env python3
"""Installed -> candidate -> installed artifacts; never restore old live state."""
from contextlib import closing
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import sqlite3
import subprocess
import tarfile
import time
import zipfile


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def durable_json(path, value):
    temporary = path.with_name(path.name + ".pending")
    with temporary.open("x") as output:
        output.write(json.dumps(value, indent=2) + "\n")
        output.flush()
        os.fsync(output.fileno())
    os.replace(temporary, path)
    fd = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def companion_info(path):
    with tarfile.open(path) as archive:
        code = archive.extractfile("package/dist/native.mjs").read()
        facts = json.loads(re.search(rb"var DEPLOYMENT = (\{[\s\S]*?\n\});", code)[1])
        card = archive.extractfile("package/characters/zeus.json").read()
    return {"archiveSHA256": sha(path), "bundleSHA256": hashlib.sha256(code).hexdigest(),
            "manifestSHA256": facts["manifestSha256"], "developmentCapable": facts["localDevelopmentAllowed"],
            "characterSHA256": hashlib.sha256(card).hexdigest(), "version": facts["companionVersion"]}


def main():
    os.umask(0o077)
    root = Path(__file__).resolve().parent
    if not root.name.startswith("package-rollback-qualification-"):
        raise ValueError("Dedicated private rollback fixture required")
    app, data, authority = [root / name for name in ["app", "data", "authority"]]
    for path in [data, authority, authority / "owner"]:
        path.mkdir(mode=0o700)
    production = Path.home() / "minecraft/server"
    runtime = Path.home() / ".local/share/worldspeaker/production/runtime"
    def run(args, timeout=30, env=None, cwd=None):
        result = subprocess.run(list(map(str, args)), capture_output=True, text=True, timeout=timeout, env=env, cwd=cwd)
        if result.returncode:
            (root / "last-error.log").write_text(result.stdout + result.stderr)
            raise RuntimeError("Private rollback subprocess failed; diagnostic retained; do not replay unknown effects")
        return result.stdout.strip()
    expected = json.loads((root / "artifact-hashes.json").read_text())
    for name, digest in expected.items():
        assert sha(root / name) == digest
    shutil.copy2(production / "mods/worldspeaker-0.1.0-dev.1.jar", root / "installed-native.jar")
    assert sha(root / "installed-native.jar") == "49d7c423f39ab86bec8bc1e291104a53d608ad7e68c4d9274945d750da19ba88"
    for name in ["coordinator.mjs", "policy-control.mjs", "history.mjs"]:
        shutil.copy2(root / name, app / name)
    infos = {"installed": companion_info(root / "installed-companion.tgz"),
             "candidate": companion_info(root / "candidate-companion.tgz")}
    assert infos["installed"]["bundleSHA256"] == "4b771da529ab14443886622c56d4375357dfcc904f5ed75e726e770490bc528f"
    assert infos["installed"]["manifestSHA256"] == "1de578121559fd8453e2de72fc0a33888c8b22870cc30af3728d9d78e1110aaf"
    assert infos["candidate"]["manifestSHA256"] == sha(root / "deployment.json")
    assert infos["candidate"]["developmentCapable"] is False
    assert infos["installed"]["version"] == infos["candidate"]["version"]
    assert infos["installed"]["characterSHA256"] == infos["candidate"]["characterSHA256"]
    for generation in ["installed", "candidate"]:
        with zipfile.ZipFile(root / (generation + "-native.jar")) as archive:
            assert archive.read("worldspeaker-deployment.sha256").decode().strip() == infos[generation]["manifestSHA256"]
            assert not any(p.startswith("org/worldspeaker/administration/") for p in archive.namelist())
        infos[generation]["nativeSHA256"] = sha(root / (generation + "-native.jar"))
    for entry in ["libraries", "versions", ".fabric/server"]:
        target = data / entry
        target.parent.mkdir(parents=True, exist_ok=True)
        run(["cp", "-a", "--reflink=auto", production / entry, target], timeout=120)
    launcher = next(production.glob("fabric-server-*.jar"))
    shutil.copy2(launcher, data / launcher.name)
    (data / "mods").mkdir(mode=0o700)
    for path in (production / "mods").glob("*.jar"):
        with zipfile.ZipFile(path) as archive:
            mod = json.loads(archive.read("fabric.mod.json"))
        if mod["id"] != "worldspeaker":
            shutil.copy2(path, data / "mods" / path.name)
    classes = root / "observer-classes"
    classes.mkdir(mode=0o700)
    cp = ":".join(map(str, [root / "candidate-native.jar", production / "versions/26.3/server-26.3.jar",
                            *sorted((production / "libraries").rglob("*.jar")),
                            *sorted((production / ".fabric/processedMods").glob("*.jar"))]))
    run([runtime / "java/bin/javac", "-proc:none", "-cp", cp, "-d", classes, root / "GenerationObserver.java"], timeout=45)
    with zipfile.ZipFile(data / "mods/generation-observer.jar", "x", compression=zipfile.ZIP_DEFLATED) as archive:
        for path in classes.rglob("*.class"):
            assert str(path.relative_to(classes)).startswith("org/worldspeaker/fixture/")
            archive.write(path, str(path.relative_to(classes)))
        archive.writestr("fabric.mod.json", json.dumps({"schemaVersion": 1, "id": "worldspeaker_generation_observer",
            "version": "1", "environment": "server", "entrypoints": {"main": ["org.worldspeaker.fixture.GenerationObserver"]},
            "depends": {"fabricloader": "=0.20.1", "minecraft": "=26.3"}}))
    for directory in [data / "config", data / "temp", app / "config", app / "home", app / "state", app / "workspace", app / "memory"]:
        directory.mkdir(mode=0o700)
    password = secrets.token_urlsafe(32)
    (data / "server.properties").write_text("\n".join([
        "server-port=25565", "online-mode=true", "enforce-secure-profile=true", "white-list=true",
        "enable-rcon=true", "rcon.port=25575", "rcon.password=" + password, "broadcast-rcon-to-ops=false",
        "max-players=1", "view-distance=2", "simulation-distance=2", "level-name=world",
        "level-type=minecraft:flat", "generate-structures=false", ""]))
    (data / "eula.txt").write_text("eula=true\n")
    (data / "whitelist.json").write_text("[]\n")
    (data / "config/credential.txt").write_text(secrets.token_urlsafe(32))
    binding = {"serverId": "VoiceSurvival", "worldId": "00000000-0000-4000-8000-000000000003", "characterId": "zeus", "agentId": "zeus"}
    startup = {"schemaVersion": 1, "binding": binding,
        "server": {"endpoint": "ws://127.0.0.1:39881", "acknowledgementTemplate": "Hello {player}", "characterDisplayName": "Zeus",
                   "conversationAllowedPlayers": ["00000000-0000-4000-8000-000000000001"]},
        "companion": {"bindHost": "127.0.0.1", "port": 39881, "deploymentId": "mc263-fabric-r01",
                      "manifestSha256": infos["installed"]["manifestSHA256"]},
        "abilityPolicy": {"schemaVersion": 1, "revision": 0, "grants": [], "denials": [], "protection": {"externalClaimsMode": "REQUIRED"}},
        "credentialFile": "/data/config/credential.txt"}
    (data / "config/startup.json").write_text(json.dumps(startup, indent=2) + "\n")
    (data / "config/worldspeaker.properties").write_text("schemaVersion=1\nconfigFile=/data/config/startup.json\n")
    openclaw = {"gateway": {"mode": "local", "bind": "loopback", "port": 18790,
        "auth": {"mode": "token", "token": secrets.token_urlsafe(40)}, "controlUi": {"enabled": False}},
        "discovery": {"mdns": {"mode": "off"}}, "browser": {"enabled": False},
        "agents": {"defaults": {"workspace": "/app/workspace"}},
        "plugins": {"allow": ["worldspeaker"], "load": {"paths": ["/app/node_modules/@worldspeaker/openclaw-channel"]},
                    "slots": {"memory": "none"}, "entries": {"worldspeaker": {"enabled": True}}},
        "channels": {"worldspeaker": {"enabled": True, "configFile": "/data/config/startup.json",
                    "memoryDirectory": "/app/memory", "retentionDays": 30, "characterCard": "zeus"}}}
    (app / "config/openclaw.json").write_text(json.dumps(openclaw, indent=2) + "\n")
    (app / "config/model-sentinel.json").write_text(json.dumps({"primary": "openai/gpt-6-luna", "notUsedByFixture": True}))
    protected = {str(p.relative_to(root)): sha(p) for p in [data / "config/credential.txt", app / "config/openclaw.json", app / "config/model-sentinel.json"]}
    parked = authority / "parked-audit.sqlite"
    old = Path.home() / ".local/share/worldspeaker-tests/world-save-6skf_jnu/save-operations.sqlite"
    with closing(sqlite3.connect(old.as_uri() + "?mode=ro", uri=True)) as before:
        with closing(sqlite3.connect(parked)) as after:
            before.backup(after);after.commit();after.execute("pragma journal_mode=delete")
    parked_hash = sha(parked)
    image = run(["docker", "inspect", "--format", "{{.Image}}", "VoiceSurvival"])
    name = "WorldspeakerPackageRollbackFixture-" + secrets.token_hex(6)
    def exists():
        return subprocess.run(["docker", "inspect", name], capture_output=True).returncode == 0
    common = ["--network", "none", "--pull", "never", "--user", f"{os.getuid()}:{os.getgid()}", "--cpus", "2",
        "--memory", "4g", "--pids-limit", "512", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
        "-v", f"{data}:/data", "-v", f"{app}:/app", "-v", f"{authority}:/authority",
        "-v", f"{runtime / 'java'}:/opt/ws-java:ro", "-v", f"{runtime / 'node'}:/opt/ws-node:ro",
        "-e", "PATH=/opt/ws-node/bin:/usr/local/bin:/usr/bin:/bin", "-e", "WS_COHERENT_FIXTURE=1",
        "-e", "WORLDSPEAKER_LOCAL_DEVELOPMENT=false", "-e", "JAVA_TOOL_OPTIONS=-Dworldspeaker.localDevelopment=false",
        "-e", "HOME=/app/home", "-e", "OPENCLAW_STATE_DIR=/app/state", "-e", "OPENCLAW_CONFIG_PATH=/app/config/openclaw.json",
        "-e", "RCON_PASSWORD=" + password, "-e", "RCON_PORT=25575"]
    env = {**os.environ, "PATH": str(runtime / "node/bin") + ":/usr/bin:/bin",
        "npm_config_userconfig": str(root / "empty.npmrc"), "npm_config_globalconfig": "/dev/null", "npm_config_cache": str(root / "npm-cache")}
    def stop():
        if exists():
            if run(["docker", "inspect", "--format", "{{.State.Running}}", name]) == "true":
                run(["docker", "stop", "--time", "110", name], timeout=125)
            assert run(["docker", "inspect", "--format", "{{.State.Running}}", name]) == "false"
            run(["docker", "rm", name])
    def offline():
        assert not exists()
        for mount in [data, app, authority]:
            assert not run(["docker", "ps", "--filter", "volume=" + str(mount), "--format", "{{.ID}}"])
    def control(script, action):
        offline()
        return json.loads(run(["docker", "run", "--rm", *common, "--entrypoint", "/opt/ws-node/bin/node",
                              image, "/app/" + script, action], timeout=75))
    transitions = []
    def activate(generation):
        offline()
        receipt = root / ("transition-" + str(len(transitions)) + ".json")
        durable_json(receipt, {"target": generation, "state": "preparing", "historyRollbackPermitted": False})
        run([runtime / "node/bin/npm", "install", root / (generation + "-companion.tgz"), "--ignore-scripts",
             "--no-audit", "--no-fund", "--omit=dev"], timeout=180, env=env, cwd=app)
        package_lock = json.loads((app / "package-lock.json").read_text())
        expected_integrity = json.loads((root / "deployment.json").read_text())["upstreamArtifacts"]["openclawNpmIntegrity"]
        assert package_lock["packages"]["node_modules/openclaw"]["integrity"] == expected_integrity
        assert sha(app / "node_modules/@worldspeaker/openclaw-channel/dist/native.mjs") == infos[generation]["bundleSHA256"]
        assert sha(app / "node_modules/@worldspeaker/openclaw-channel/characters/zeus.json") == infos[generation]["characterSHA256"]
        temporary = data / "mods/.native-staging"
        shutil.copy2(root / (generation + "-native.jar"), temporary)
        os.replace(temporary, data / "mods/worldspeaker.jar")
        assert sha(data / "mods/worldspeaker.jar") == infos[generation]["nativeSHA256"]
        current = json.loads((data / "config/startup.json").read_text())
        current["companion"]["manifestSha256"] = infos[generation]["manifestSHA256"]
        durable_json(data / "config/startup.json", current)
        row = {"target": generation, "state": "activated", "artifacts": infos[generation], "historyRollbackPermitted": False}
        durable_json(receipt, row);transitions.append(row)
    def backup_state():
        offline()
        destination = root / "pre-upgrade-backup"
        destination.mkdir(mode=0o700)
        files = {}
        for base in [app / "state", app / "memory", authority]:
            for source in sorted(base.rglob("*")):
                if not source.is_file():
                    continue
                assert not source.is_symlink() and source.stat().st_nlink == 1
                if source.name.endswith(("-wal", "-shm")):
                    # Read-only SQLite inspection can leave quiescent sidecars.
                    # The backup API includes committed WAL; raw sidecars are not a backup.
                    database = source.with_name(source.name[:-4])
                    assert database.is_file()
                    with database.open("rb") as f:
                        assert f.read(16) == b"SQLite format 3\x00"
                    continue
                target = destination / source.relative_to(root)
                target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                with source.open("rb") as f:
                    sqlite = f.read(16) == b"SQLite format 3\x00"
                if sqlite:
                    with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as before:
                        with closing(sqlite3.connect(target)) as after:
                            before.backup(after);after.commit();after.execute("pragma journal_mode=delete")
                            assert after.execute("pragma integrity_check").fetchone() == ("ok",)
                else:
                    shutil.copy2(source, target)
                target.chmod(0o600);files[str(source.relative_to(root))] = sha(target)
        durable_json(destination / "receipt.json", {"files": files, "restoredDuringRollback": False})
        return {"files": len(files), "receiptSHA256": sha(destination / "receipt.json"), "restoredDuringRollback": False}
    phases = []
    def boot(label, generation, expected_a, expected_b):
        offline()
        assert transitions[-1]["target"] == generation and transitions[-1]["state"] == "activated"
        for log in ["gateway-stdout.log", "gateway-stderr.log", "minecraft-stdout.log", "minecraft-stderr.log"]:
            (app / log).write_text("")
        run(["docker", "run", "-d", "--name", name, *common, "--hostname", "ws-coherent",
             "--add-host", "ws-coherent:127.0.0.1", "-e", "WS_FIXTURE_LAUNCHER=" + launcher.name,
             "--entrypoint", "/opt/ws-node/bin/node", image, "/app/coordinator.mjs"])
        deadline = time.monotonic() + 130
        observed = None
        while time.monotonic() < deadline:
            assert run(["docker", "inspect", "--format", "{{.State.Running}}", name]) == "true", "Private pair exited"
            reply = subprocess.run(["docker", "exec", name, "rcon-cli", "wsgenerationfixture"], capture_output=True, text=True, timeout=5)
            text = reply.stdout.strip()
            (root / "last-observer-response.txt").write_text(text[:4096])
            if text.startswith("WSGENERATION:"):
                value = json.loads(text[len("WSGENERATION:"):])
                if value.get("gate") == "READY" and value.get("reason") == "WS-COMPAT-READY":
                    observed = value
                    break
            time.sleep(0.25)
        assert observed is not None, "No READY; pins/compatibility checks stay enforced"
        assert observed["bundleDigest"] == sha(data / "config/startup.json")
        assert observed["allowsA"] is expected_a and observed["allowsB"] is expected_b
        for command in ["wsworld", "wsplayer", "wswhitelist", "wsmoderation"]:
            reply = run(["docker", "exec", name, "rcon-cli", command + " inspect invalid"])
            assert "Unknown" in reply and "WSADMIN1:" not in reply
        gateway = run(["docker", "exec", name, "/opt/ws-node/bin/node",
                       "/app/node_modules/openclaw/openclaw.mjs", "gateway", "call",
                       "plugins.list", "--port", "18790", "--json"], timeout=35)
        decoder = json.JSONDecoder()
        report = None
        for index, char in enumerate(gateway):
            if char != "{":
                continue
            try:
                value, end = decoder.raw_decode(gateway[index:])
                if not gateway[index + end:].strip():
                    report = value
                    break
            except ValueError:
                pass
        assert report is not None
        plugin = next(row for row in report["plugins"] if row.get("id") == "worldspeaker")
        assert plugin["runtime"]["state"] == "active"
        status = json.loads(run(["docker", "inspect", name]))[0]
        assert status["HostConfig"]["NetworkMode"] == "none" and not status["HostConfig"]["PortBindings"]
        phases.append({"phase": label, "generation": generation, "runningNativeObservation": observed,
                       "artifacts": infos[generation], "localDevelopmentOverrideRequested": False,
                       "stockPluginRuntime": plugin["runtime"]["state"]})
        stop()
        for log in ["gateway-stdout.log", "gateway-stderr.log", "minecraft-stdout.log", "minecraft-stderr.log"]:
            shutil.copy2(app / log, root / (label + "-" + log))
    try:
        activate("installed")
        boot("installed-initialization", "installed", True, False)
        baseline_history = control("history.mjs", "seed")
        boot("installed-history-baseline", "installed", True, False)
        assert control("history.mjs", "inspect") == baseline_history
        backup = backup_state()
        activate("candidate")
        boot("candidate-upgrade", "candidate", True, False)
        assert control("history.mjs", "inspect") == baseline_history
        newer = control("history.mjs", "append-newer")
        assert newer["memoryDigest"] == baseline_history["memoryDigest"]
        assert newer["sessions"][0] == baseline_history["sessions"][0]
        assert newer["sessions"][1]["sessionId"] == baseline_history["sessions"][1]["sessionId"]
        assert newer["sessions"][1]["newerCount"] == 1
        changed = control("policy-control.mjs", "listed_B")
        boot("candidate-newer-state", "candidate", False, True)
        assert control("history.mjs", "inspect") == newer
        activate("installed")
        boot("installed-package-rollback", "installed", False, True)
        final_history = control("history.mjs", "inspect")
        assert final_history == newer
        assert sha(parked) == parked_hash
        for name, digest in protected.items():
            assert sha(root / name) == digest
        with closing(sqlite3.connect(parked.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
            states = dict(db.execute("select state,count(*) from operations group by state"))
        assert states.get("unknown") == 1
        with closing(sqlite3.connect((authority / "journal.sqlite").as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
            policy_states = dict(db.execute("select state,count(*) from operations group by state"))
        assert policy_states == {"verified": 1}
        evidence = {"method": "actual installed/candidate/installed native and companion artifacts, same live state across isolated services",
            "artifactGenerations": infos, "phases": phases, "transitions": transitions, "preUpgradeBackup": backup,
            "baselineHistory": baseline_history, "newerAndFinalHistory": final_history,
            "newerConversationPolicySurvivedBinaryRollback": True, "typedPolicyChange": changed,
            "parkedAuditSHA256": parked_hash, "parkedOperationStates": states, "policyJournalStates": policy_states,
            "oldDatabasesRestored": False, "historyReplayedToModelOrDiscord": False, "protectedFilesUnchanged": True,
            "productionMutationsEnabled": False, "productionChanged": False, "authenticatedClients": False,
            "genuineDiscord": False, "semanticVersionsEqual": True, "finishedAt": datetime.now(timezone.utc).isoformat()}
    finally:
        stop()
    evidence["containerRemoved"] = not exists()
    durable_json(root / "evidence.json", evidence)
    print(json.dumps(evidence, indent=2))


if __name__ == "__main__":
    main()
