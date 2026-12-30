#!/usr/bin/env python3
"""Build and exercise the new bridge against isolated Minecraft on server-host."""
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import secrets
import signal
import shutil
import subprocess
import time
import uuid
import zipfile


def main():
    source = Path(__file__).resolve().parent
    root = source
    player_fixture = (root / "player-live.mjs").is_file()
    cross_host = (root / "cross-host.fixture").is_file()
    if cross_host or (root / "maintenance-jobs-live.mjs").is_file() or (root / "maintenance-live.mjs").is_file() or (root / "world-save-live.mjs").is_file():
        def interrupted(_signum, _frame):
            raise InterruptedError("Isolated cross-host fixture service stopped")
        signal.signal(signal.SIGTERM, interrupted)
    production = Path.home() / "minecraft/server"
    runtime = Path.home() / ".local/share/worldspeaker/production/runtime"
    java = runtime / "java/bin/java"
    javac = runtime / "java/bin/javac"
    jar = root / "whitelist-administration.jar"
    classes = root / "classes"
    classes.mkdir(mode=0o700)
    classpath = [production / "versions/26.3/server-26.3.jar",
                 *sorted((production / "libraries").rglob("*.jar")),
                 *sorted((production / ".fabric/processedMods").glob("*.jar"))]
    compilation = subprocess.run([str(javac), "-proc:none", "-cp", ":".join(map(str, classpath)), "-d", str(classes),
                    *map(str, sorted((root / "java").glob("[A-Z]*.java")))], capture_output=True, text=True)
    (root / "compilation.log").write_text(compilation.stdout + compilation.stderr)
    if compilation.returncode:
        print(compilation.stderr[:4000], flush=True)
        raise RuntimeError("Compilation failed; complete diagnostics retained")
    with zipfile.ZipFile(jar, "x", compression=zipfile.ZIP_DEFLATED) as archive:
        for path in sorted(classes.rglob("*.class")):
            if "fixture" not in path.relative_to(classes).parts:
                archive.write(path, str(path.relative_to(classes)))
        for path in (root / "metadata").iterdir():
            archive.write(path, path.name)
    if player_fixture:
        with zipfile.ZipFile(root / "player-fixture.jar", "x", compression=zipfile.ZIP_DEFLATED) as archive:
            for path in sorted((classes / "org/worldspeaker/administration/fixture").glob("*.class")):
                archive.write(path, str(path.relative_to(classes)))
            archive.write(root / "fixture-metadata/fabric.mod.json", "fabric.mod.json")
        with zipfile.ZipFile(jar) as archive:
            if any("/fixture/" in name for name in archive.namelist()):
                raise RuntimeError("Fixture code leaked into the administrative artifact")
    data = root / "data"
    data.mkdir(mode=0o700)
    for name in ["libraries", "versions", ".fabric/server"]:
        destination = data / name
        destination.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["cp", "-a", "--reflink=auto", str(production / name), str(destination)], check=True)
    launcher = next(production.glob("fabric-server-*.jar"))
    shutil.copy2(launcher, data / launcher.name)
    (data / "mods").mkdir()
    shutil.copy2(production / "mods/fabric-api-0.169.0+26.3.jar", data / "mods")
    shutil.copy2(jar, data / "mods")
    if player_fixture:
        shutil.copy2(root / "player-fixture.jar", data / "mods")
    state = root / "state"
    state.mkdir(mode=0o700)
    rcon_password = secrets.token_urlsafe(32)
    profile = str(uuid.uuid4())
    other = str(uuid.uuid4())
    world = str(uuid.uuid4())
    (data / "usercache.json").write_text(json.dumps([
        {"name": "AdminFixture", "uuid": profile, "expiresOn": "2099-01-01 00:00:00 +0000"},
        *([{"name": "OtherFixture", "uuid": other, "expiresOn": "2099-01-01 00:00:00 +0000"}] if player_fixture else [])]))
    (data / "whitelist.json").write_text("[]")
    (data / "eula.txt").write_text("eula=true\n")
    properties = "\n".join([
        "server-ip=", "server-port=25565", "online-mode=true", "enforce-secure-profile=true",
        "white-list=true", "enforce-whitelist=false", "enable-rcon=true", "rcon.port=25575",
        "rcon.password=" + rcon_password, "broadcast-rcon-to-ops=false", "max-players=2",
        "view-distance=2", "simulation-distance=2", "level-name=world",
        "level-type=minecraft:flat", "generate-structures=false", "spawn-protection=0", ""
    ])
    (data / "server.properties").write_text(properties)
    os.chmod(data / "server.properties", 0o600)
    name = ("WorldspeakerPlayerFixture-" if player_fixture else "WorldspeakerWhitelistFixture-") + secrets.token_hex(6)
    inspect = json.loads(subprocess.run(["docker", "inspect", "VoiceSurvival"], capture_output=True,
                                        text=True, check=True).stdout)[0]
    image = inspect["Image"]
    def start(enabled):
        nonlocal active
        arguments = [
            "docker", "run", "-d", "--name", name, "--network", "none", "--pull", "never",
            "--hostname", "ws-admin-fixture", "--add-host", "ws-admin-fixture:127.0.0.1",
            "--user", f"{os.getuid()}:{os.getgid()}", "--cpus", "2", "--memory", "2g",
            "--pids-limit", "256", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
            "-v", f"{data}:/data", "-v", f"{state}:/admin-state",
            "-v", f"{runtime / 'java'}:/opt/ws-java:ro", "-w", "/data",
            "-e", "RCON_PASSWORD=" + rcon_password, "-e", "RCON_PORT=25575",
            "--entrypoint", "/opt/ws-java/bin/java", image, "-Xmx1G",
            "-Dworldspeaker.administration.enabled=" + str(enabled).lower(),
            "-Dworldspeaker.administration.world=" + world,
            "-Dworldspeaker.administration.state=/admin-state",
            *(['-Dworldspeaker.fixture.players=true', '-Dworldspeaker.fixture.player=' + profile,
               '-Dworldspeaker.fixture.other=' + other] if player_fixture else []),
            "-jar", launcher.name, "nogui"
        ]
        subprocess.run(arguments, check=True, capture_output=True)
        active = True
        deadline = time.monotonic() + 120
        while time.monotonic() < deadline:
            logs = subprocess.run(["docker", "logs", name], capture_output=True, text=True)
            text = logs.stdout + logs.stderr
            if 'Done (' in text and "RCON running" in text:
                return
            running = subprocess.run(["docker", "inspect", "--format", "{{.State.Running}}", name],
                                     capture_output=True, text=True, check=True).stdout.strip()
            if running != "true":
                (root / ("startup-" + str(enabled) + ".log")).write_text(text)
                raise RuntimeError("Isolated server failed; startup log retained")
            time.sleep(0.25)
        raise RuntimeError("Isolated startup deadline exceeded")
    def stop():
        # This generated container only; no Compose service or existing sandbox.
        subprocess.run(["docker", "stop", "--time", "120", name], capture_output=True, check=True, timeout=150)
        subprocess.run(["docker", "rm", name], capture_output=True, check=True)
    active = False
    try:
        start(False)
        active = True
        result = subprocess.run(["docker", "exec", name, "rcon-cli", "wswhitelist inspect invalid"],
                                capture_output=True, text=True, check=True).stdout
        if "WSADMIN1:" in result or "Unknown" not in result:
            raise RuntimeError("Default-off bridge did not reject the command")
        if (root / "gamerule-live.mjs").is_file():
            result = subprocess.run(["docker", "exec", name, "rcon-cli", "wsworld inspect invalid"],
                                    capture_output=True, text=True, check=True).stdout
            if "WSADMIN1:" in result or "Unknown" not in result:
                raise RuntimeError("Default-off gamerule bridge did not reject the command")
        if player_fixture:
            result = subprocess.run(["docker", "exec", name, "rcon-cli", "wsplayer inspect invalid"],
                                    capture_output=True, text=True, check=True).stdout
            if "WSADMIN1:" in result or "Unknown" not in result:
                raise RuntimeError("Default-off player bridge did not reject the command")
            result = subprocess.run(["docker", "exec", name, "rcon-cli", "wsworld inspect invalid"],
                                    capture_output=True, text=True, check=True).stdout
            if "WSADMIN1:" in result or "Unknown" not in result:
                raise RuntimeError("Default-off world bridge did not reject the command")
            result = subprocess.run(["docker", "exec", name, "rcon-cli", "wsmoderation inspect invalid"],
                                    capture_output=True, text=True, check=True).stdout
            if "WSADMIN1:" in result or "Unknown" not in result:
                raise RuntimeError("Default-off moderation bridge did not reject the command")
        stop()
        active = False
        start(True)
        active = True
        if cross_host:
            ready = {"container": name, "worldId": world, "fixturePath": str(root),
                     "productionMutationsEnabled": False}
            (root / "minecraft-ready.json").write_text(json.dumps(ready))
            deadline = time.monotonic() + 300
            while not (root / "cross-host-finish.json").exists():
                if time.monotonic() >= deadline:
                    raise RuntimeError("Cross-host acceptance deadline exceeded")
                time.sleep(0.1)
            result = json.loads((root / "cross-host-finish.json").read_text())
            if result.get("status") != "pass" or result.get("productionMutationsEnabled") is not False:
                raise RuntimeError("Cross-host result not accepted")
            evidence = {**ready, "combinedExecution": result, "defaultOffVerified": True,
                        "jarSha256": hashlib.sha256(jar.read_bytes()).hexdigest(),
                        "finishedAt": datetime.now(timezone.utc).isoformat()}
            (root / "evidence.json").write_text(json.dumps(evidence, indent=2))
            print(json.dumps(evidence, indent=2))
            return
        maintenance_script = next((root / name for name in ["world-save-live.mjs", "maintenance-jobs-live.mjs", "maintenance-live.mjs"]
                                   if (root / name).is_file()), None)
        if maintenance_script:
            result = subprocess.run([str(runtime / "node/bin/node"), str(maintenance_script)],
                env={**os.environ, "WS_WHITELIST_FIXTURE": str(root), "WS_WHITELIST_CONTAINER": name,
                     "WS_WHITELIST_WORLD": world}, capture_output=True, text=True, timeout=360)
            log_name = "world-save" if maintenance_script.name == "world-save-live.mjs" else "maintenance"
            (root / (log_name + "-stdout.json")).write_text(result.stdout)
            (root / (log_name + "-stderr.log")).write_text(result.stderr)
            if result.returncode:
                raise RuntimeError("Maintenance/isolated restoration assertions failed; diagnostics retained")
            evidence = {**json.loads(result.stdout), "jarSha256": hashlib.sha256(jar.read_bytes()).hexdigest(),
                        "fixturePath": str(root), "defaultOffVerified": True,
                        "finishedAt": datetime.now(timezone.utc).isoformat()}
            (root / "evidence.json").write_text(json.dumps(evidence, indent=2))
            print(json.dumps(evidence, indent=2))
            return
        result = subprocess.run([str(runtime / "node/bin/node"), str(root / ("player-live.mjs" if player_fixture else "whitelist-live.mjs"))],
                                env={**os.environ, "WS_WHITELIST_FIXTURE": str(root),
                                     "WS_WHITELIST_CONTAINER": name, "WS_WHITELIST_WORLD": world},
                                capture_output=True, text=True, timeout=240)
        (root / "live-stdout.json").write_text(result.stdout)
        (root / "live-stderr.log").write_text(result.stderr)
        if result.returncode:
            dump = subprocess.run(["docker", "exec", name, "/opt/ws-java/bin/jcmd", "1", "Thread.print"],
                                  capture_output=True, text=True, timeout=15)
            (root / "failure-threads.log").write_text(dump.stdout + dump.stderr)
            raise RuntimeError("Live administrative assertions failed; retained fixture logs and thread dump")
        evidence = json.loads(result.stdout)
        if (root / "world-live.mjs").is_file():
            world_run = subprocess.run([str(runtime / "node/bin/node"), str(root / "world-live.mjs")],
                env={**os.environ, "WS_WHITELIST_FIXTURE": str(root), "WS_WHITELIST_CONTAINER": name, "WS_WHITELIST_WORLD": world},
                capture_output=True, text=True, timeout=240)
            (root / "world-stdout.json").write_text(world_run.stdout)
            (root / "world-stderr.log").write_text(world_run.stderr)
            if world_run.returncode:
                raise RuntimeError("Live teleport/world assertions failed; diagnostics retained")
            evidence["teleportAndWorld"] = json.loads(world_run.stdout)
        if (root / "gamerule-live.mjs").is_file():
            gamerule_run = subprocess.run([str(runtime / "node/bin/node"), str(root / "gamerule-live.mjs")],
                env={**os.environ, "WS_WHITELIST_FIXTURE": str(root), "WS_WHITELIST_CONTAINER": name, "WS_WHITELIST_WORLD": world},
                capture_output=True, text=True, timeout=240)
            (root / "gamerule-stdout.json").write_text(gamerule_run.stdout)
            (root / "gamerule-stderr.log").write_text(gamerule_run.stderr)
            if gamerule_run.returncode:
                raise RuntimeError("Live gamerule assertions failed; diagnostics retained")
            evidence["gamerules"] = json.loads(gamerule_run.stdout)
        if (root / "moderation-live.mjs").is_file():
            moderation_run = subprocess.run([str(runtime / "node/bin/node"), str(root / "moderation-live.mjs")],
                env={**os.environ, "WS_WHITELIST_FIXTURE": str(root), "WS_WHITELIST_CONTAINER": name, "WS_WHITELIST_WORLD": world},
                capture_output=True, text=True, timeout=240)
            (root / "moderation-stdout.json").write_text(moderation_run.stdout)
            (root / "moderation-stderr.log").write_text(moderation_run.stderr)
            if moderation_run.returncode:
                raise RuntimeError("Live moderation assertions failed; diagnostics retained")
            evidence["moderation"] = json.loads(moderation_run.stdout)
        if (root / "distributed-live.mjs").is_file():
            admission_run = subprocess.run([str(runtime / "node/bin/node"), str(root / "distributed-live.mjs")],
                env={**os.environ, "WS_WHITELIST_FIXTURE": str(root), "WS_WHITELIST_CONTAINER": name, "WS_WHITELIST_WORLD": world},
                capture_output=True, text=True, timeout=240)
            (root / "admission-stdout.json").write_text(admission_run.stdout)
            (root / "admission-stderr.log").write_text(admission_run.stderr)
            if admission_run.returncode:
                raise RuntimeError("Live distributed admission assertions failed; diagnostics retained")
            evidence["distributedAdmission"] = json.loads(admission_run.stdout)
        if (root / "configuration-live.mjs").is_file():
            # The configuration fixture owns a separate generated Compose
            # project. Never mount one world into two running servers.
            logs = subprocess.run(["docker", "logs", name], capture_output=True, text=True)
            (root / "minecraft-before-configuration.log").write_text(logs.stdout + logs.stderr)
            stop()
            active = False
            configuration_run = subprocess.run([str(runtime / "node/bin/node"), str(root / "configuration-live.mjs")],
                env={**os.environ, "WS_WHITELIST_FIXTURE": str(root), "WS_WHITELIST_WORLD": world},
                capture_output=True, text=True, timeout=240)
            (root / "configuration-stdout.json").write_text(configuration_run.stdout)
            (root / "configuration-stderr.log").write_text(configuration_run.stderr)
            if configuration_run.returncode:
                raise RuntimeError("Live persistent configuration assertions failed; diagnostics retained")
            evidence["configuration"] = json.loads(configuration_run.stdout)
        if (root / "scheduling-live.mjs").is_file():
            scheduling_run = subprocess.run([str(runtime / "node/bin/node"), str(root / "scheduling-live.mjs")],
                env={**os.environ, "WS_WHITELIST_FIXTURE": str(root), "WS_WHITELIST_CONTAINER": name, "WS_WHITELIST_WORLD": world},
                capture_output=True, text=True, timeout=240)
            (root / "scheduling-stdout.json").write_text(scheduling_run.stdout)
            (root / "scheduling-stderr.log").write_text(scheduling_run.stderr)
            if scheduling_run.returncode:
                raise RuntimeError("Live scheduling assertions failed; diagnostics retained")
            evidence["scheduling"] = json.loads(scheduling_run.stdout)
        if (root / "conversation-live.mjs").is_file():
            conversation_run = subprocess.run([str(runtime / "node/bin/node"), str(root / "conversation-live.mjs")],
                env={**os.environ, "WS_WHITELIST_FIXTURE": str(root), "WS_WHITELIST_CONTAINER": name, "WS_WHITELIST_WORLD": world},
                capture_output=True, text=True, timeout=240)
            (root / "conversation-stdout.json").write_text(conversation_run.stdout)
            (root / "conversation-stderr.log").write_text(conversation_run.stderr)
            if conversation_run.returncode:
                raise RuntimeError("Live conversational scheduling assertions failed; diagnostics retained")
            evidence["conversation"] = json.loads(conversation_run.stdout)
        evidence.update(defaultOffVerified=True, jarSha256=hashlib.sha256(jar.read_bytes()).hexdigest(),
                        fixturePath=str(root), finishedAt=datetime.now(timezone.utc).isoformat())
        (root / "evidence.json").write_text(json.dumps(evidence, indent=2))
        print(json.dumps(evidence, indent=2))
    finally:
        if active:
            logs = subprocess.run(["docker", "logs", name], capture_output=True, text=True)
            (root / "minecraft.log").write_text(logs.stdout + logs.stderr)
            stop()
        if cross_host:
            (root / "minecraft-cleaned.json").write_text(json.dumps({"container": name, "removed": True}))


if __name__ == "__main__":
    main()
