#!/usr/bin/env python3
"""Run the actual full mod + packaged native plugin in stock OpenClaw, privately."""
from contextlib import closing
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import sqlite3
import subprocess
import sys
import tarfile
import time
import zipfile


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    os.umask(0o077)
    root = Path(__file__).resolve().parent
    if not root.name.startswith("coherent-pair-qualification-"):
        raise ValueError("Private coherent-pair root required")
    app, data, authority = [root / name for name in ["app", "data", "authority"]]
    for path in [data, authority, authority / "owner"]:
        path.mkdir(mode=0o700)
    production = Path.home() / "minecraft/server"
    runtime = Path.home() / ".local/share/worldspeaker/production/runtime"
    manifest_bytes = (root / "deployment.json").read_bytes()
    manifest = json.loads(manifest_bytes)
    generation = hashlib.sha256(manifest_bytes).hexdigest()
    expected = json.loads((root / "artifact-hashes.json").read_text())
    for name, digest in expected.items():
        assert sha(root / name) == digest
    for name in ["coordinator.mjs", "policy-control.mjs"]:
        shutil.copy2(root / name, app / name)
    def run(args, timeout=30, env=None, cwd=None):
        result = subprocess.run(list(map(str, args)), capture_output=True, text=True,
                                timeout=timeout, env=env, cwd=cwd)
        if result.returncode:
            (root / "last-error.log").write_text(result.stdout + result.stderr)
            raise RuntimeError("Qualification subprocess failed; private diagnostic retained")
        return result.stdout.strip()
    env = {**os.environ, "PATH": str(runtime / "node/bin") + ":/usr/bin:/bin",
           "npm_config_userconfig": str(root / "empty.npmrc"), "npm_config_globalconfig": "/dev/null",
           "npm_config_cache": str(root / "npm-cache")}
    run([runtime / "node/bin/npm", "install", root / "companion.tgz", "--ignore-scripts",
         "--no-audit", "--no-fund", "--omit=dev"], timeout=180, env=env, cwd=app)
    lock = json.loads((app / "package-lock.json").read_text())
    assert lock["packages"]["node_modules/openclaw"]["integrity"] == manifest["upstreamArtifacts"]["openclawNpmIntegrity"]
    installed = app / "node_modules/@worldspeaker/openclaw-channel"
    with tarfile.open(root / "companion.tgz") as package:
        bundle = package.extractfile("package/dist/native.mjs").read()
    assert sha(installed / "dist/native.mjs") == hashlib.sha256(bundle).hexdigest()
    assert generation.encode() in bundle and b'"localDevelopmentAllowed": false' in bundle
    with zipfile.ZipFile(root / "native.jar") as jar:
        assert jar.read("worldspeaker-deployment.sha256").decode().strip() == generation
        assert not any(name.startswith("org/worldspeaker/administration/") for name in jar.namelist())
    for name in ["libraries", "versions", ".fabric/server"]:
        destination = data / name
        destination.parent.mkdir(parents=True, exist_ok=True)
        run(["cp", "-a", "--reflink=auto", production / name, destination], timeout=120)
    launcher = next(production.glob("fabric-server-*.jar"))
    shutil.copy2(launcher, data / launcher.name)
    (data / "mods").mkdir(mode=0o700)
    mod_hashes = {}
    for path in sorted((production / "mods").glob("*.jar")):
        with zipfile.ZipFile(path) as archive:
            metadata = json.loads(archive.read("fabric.mod.json"))
        if metadata["id"] == "worldspeaker":
            continue
        shutil.copy2(path, data / "mods" / path.name)
        mod_hashes[path.name] = sha(path)
    shutil.copy2(root / "native.jar", data / "mods/worldspeaker.jar")
    classes = root / "observer-classes"
    classes.mkdir(mode=0o700)
    cp = ":".join(map(str, [root / "native.jar", production / "versions/26.3/server-26.3.jar",
                            *sorted((production / "libraries").rglob("*.jar")),
                            *sorted((production / ".fabric/processedMods").glob("*.jar"))]))
    run([runtime / "java/bin/javac", "-proc:none", "-cp", cp, "-d", classes, root / "GenerationObserver.java"], timeout=45)
    with zipfile.ZipFile(data / "mods/generation-observer.jar", "x", compression=zipfile.ZIP_DEFLATED) as archive:
        for path in classes.rglob("*.class"):
            name = str(path.relative_to(classes))
            assert name.startswith("org/worldspeaker/fixture/")
            archive.write(path, name)
        archive.writestr("fabric.mod.json", json.dumps({"schemaVersion": 1, "id": "worldspeaker_generation_observer",
            "version": "1", "environment": "server", "entrypoints": {"main": ["org.worldspeaker.fixture.GenerationObserver"]},
            "depends": {"fabricloader": "=0.20.1", "minecraft": "=26.3"}}))
    for directory in [data / "config", data / "temp", app / "config", app / "home", app / "state", app / "workspace", app / "memory"]:
        directory.mkdir(mode=0o700)
    password = secrets.token_urlsafe(32)
    (data / "server.properties").write_text("\n".join([
        "server-port=25565", "online-mode=true", "enforce-secure-profile=true", "white-list=true",
        "enable-rcon=true", "rcon.port=25575", "rcon.password=" + password,
        "broadcast-rcon-to-ops=false", "max-players=1", "view-distance=2", "simulation-distance=2",
        "level-name=world", "level-type=minecraft:flat", "generate-structures=false", ""]))
    (data / "eula.txt").write_text("eula=true\n")
    (data / "whitelist.json").write_text("[]\n")
    (data / "config/credential.txt").write_text(secrets.token_urlsafe(32))
    binding = {"serverId": "VoiceSurvival", "worldId": "00000000-0000-4000-8000-000000000003",
               "characterId": "zeus", "agentId": "zeus"}
    startup = {"schemaVersion": 1, "binding": binding,
        "server": {"endpoint": "ws://127.0.0.1:39881", "acknowledgementTemplate": "Hello {player}",
                   "characterDisplayName": "Zeus", "conversationAllowedPlayers": ["00000000-0000-4000-8000-000000000001"]},
        "companion": {"bindHost": "127.0.0.1", "port": 39881, "deploymentId": manifest["deploymentId"], "manifestSha256": generation},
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
    protected = {str(path.relative_to(root)): sha(path) for path in
                 [app / "config/openclaw.json", app / "config/model-sentinel.json", data / "config/credential.txt"]}
    # Historical unknown records are parked, not installed as a new execution queue.
    parked = authority / "parked-audit.sqlite"
    previous = Path.home() / ".local/share/worldspeaker-tests/world-save-6skf_jnu/save-operations.sqlite"
    with closing(sqlite3.connect(previous.as_uri() + "?mode=ro", uri=True)) as before:
        with closing(sqlite3.connect(parked)) as after:
            before.backup(after);after.commit();after.execute("pragma journal_mode=delete")
            assert after.execute("pragma integrity_check").fetchone() == ("ok",)
    parked_hash = sha(parked)
    image = run(["docker", "inspect", "--format", "{{.Image}}", "VoiceSurvival"])
    name = "WorldspeakerCoherentPairFixture-" + secrets.token_hex(6)
    def exists():
        return subprocess.run(["docker", "inspect", name], capture_output=True).returncode == 0
    common = ["--network", "none", "--pull", "never", "--user", f"{os.getuid()}:{os.getgid()}",
        "--cpus", "2", "--memory", "4g", "--pids-limit", "512", "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges", "-v", f"{data}:/data", "-v", f"{app}:/app",
        "-v", f"{authority}:/authority", "-v", f"{runtime / 'java'}:/opt/ws-java:ro",
        "-v", f"{runtime / 'node'}:/opt/ws-node:ro", "-e", "PATH=/opt/ws-node/bin:/usr/local/bin:/usr/bin:/bin",
        "-e", "WS_COHERENT_FIXTURE=1", "-e", "RCON_PASSWORD=" + password, "-e", "RCON_PORT=25575"]
    def stop():
        if exists():
            if run(["docker", "inspect", "--format", "{{.State.Running}}", name]) == "true":
                run(["docker", "stop", "--time", "110", name], timeout=125)
            assert run(["docker", "inspect", "--format", "{{.State.Running}}", name]) == "false"
            run(["docker", "rm", name])
    def control(mode):
        assert not exists()
        return json.loads(run(["docker", "run", "--rm", *common, "--entrypoint", "/opt/ws-node/bin/node",
                              image, "/app/policy-control.mjs", mode], timeout=60))
    phases = []
    def boot(label, allows_a, allows_b):
        assert not exists()
        for log in ["gateway-stdout.log", "gateway-stderr.log", "minecraft-stdout.log", "minecraft-stderr.log"]:
            (app / log).write_text("")
        run(["docker", "run", "-d", "--name", name, *common, "--hostname", "ws-coherent",
             "--add-host", "ws-coherent:127.0.0.1", "-e", "WS_FIXTURE_LAUNCHER=" + launcher.name,
             "--entrypoint", "/opt/ws-node/bin/node", image, "/app/coordinator.mjs"])
        deadline = time.monotonic() + 130
        observed = None
        while time.monotonic() < deadline:
            if run(["docker", "inspect", "--format", "{{.State.Running}}", name]) != "true":
                raise RuntimeError("Private pair exited during startup; phase logs retained")
            r = subprocess.run(["docker", "exec", name, "rcon-cli", "wsgenerationfixture"],
                               capture_output=True, text=True, timeout=5)
            text = r.stdout.strip()
            (root / "last-observer-response.txt").write_text(text[:4096])
            if text.startswith("WSGENERATION:"):
                value = json.loads(text[len("WSGENERATION:"):])
                (root / "last-observer.json").write_text(json.dumps(value, indent=2) + "\n")
                if value.get("gate") == "READY" and value.get("reason") == "WS-COMPAT-READY":
                    observed = value
                    break
            time.sleep(0.25)
        if observed is None:
            raise RuntimeError("Actual packaged pair never reached READY; no compatibility bypass")
        assert observed["bundleDigest"] == sha(data / "config/startup.json")
        assert observed["allowsA"] is allows_a and observed["allowsB"] is allows_b
        for command in ["wsworld", "wsplayer", "wswhitelist", "wsmoderation"]:
            reply = run(["docker", "exec", name, "rcon-cli", command + " inspect invalid"])
            assert "Unknown" in reply and "WSADMIN1:" not in reply
        gateway = run(["docker", "exec", "-e", "HOME=/app/home", "-e", "OPENCLAW_STATE_DIR=/app/state",
                       "-e", "OPENCLAW_CONFIG_PATH=/app/config/openclaw.json", name,
                       "/opt/ws-node/bin/node", "/app/node_modules/openclaw/openclaw.mjs",
                       "gateway", "call", "plugins.list", "--port", "18790", "--json"], timeout=35)
        # CLI notices can precede the final JSON value.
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
        assert sha(parked) == parked_hash
        phases.append({"phase": label, "runningNativeObservation": observed,
                       "stockPluginRuntime": plugin["runtime"]["state"], "network": "none", "publishedPorts": []})
        stop()
        for log in ["gateway-stdout.log", "gateway-stderr.log", "minecraft-stdout.log", "minecraft-stderr.log"]:
            shutil.copy2(app / log, root / (label + "-" + log))
    try:
        boot("baseline", True, False)
        changed = control("listed_B")
        boot("changed-policy-restart", False, True)
        restored = control("rollback")
        boot("policy-rollback-restart", True, False)
        for path, before in protected.items():
            assert sha(root / path) == before
        assert sha(parked) == parked_hash
        with closing(sqlite3.connect(parked.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
            states = dict(db.execute("select state,count(*) from operations group by state"))
        assert states.get("unknown") == 1
        evidence = {"method": "complete production-mode native JAR and packaged native plugin in stock OpenClaw, same isolated network namespace",
            "manifestSHA256": generation, "artifacts": expected, "openclawIntegrity": manifest["upstreamArtifacts"]["openclawNpmIntegrity"],
            "phases": phases, "typedPolicyChange": changed, "typedPolicyRollback": restored,
            "protectedFilesUnchanged": True, "parkedAuditSHA256": parked_hash, "parkedOperationStates": states,
            "parserClassesSubstituted": False, "manifestChecksBypassed": False,
            "administrationBridgesAbsent": True, "productionMutationsEnabled": False,
            "genuineDiscord": False, "authenticatedMinecraftClients": False,
            "realModelProviderUsed": False, "packageVersionDowngradeQualified": False,
            "finishedAt": datetime.now(timezone.utc).isoformat()}
    finally:
        stop()
    evidence["containerRemoved"] = not exists()
    (root / "evidence.json").write_text(json.dumps(evidence, indent=2) + "\n")
    print(json.dumps(evidence, indent=2))


if __name__ == "__main__":
    main()
