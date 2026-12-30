#!/usr/bin/env python3
"""Load the read-only plugin in isolated stock OpenClaw CLI and Gateway processes."""
from datetime import datetime, timezone
import hashlib
import io
import json
import os
from pathlib import Path
import plistlib
import secrets
import shutil
import socket
import sqlite3
import subprocess
import sys
import time
import tarfile


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    os.umask(0o077)
    root = Path(sys.argv[1]).resolve()
    if not root.name.startswith("stock-plugin-qualification-") or root.stat().st_mode & 0o077:
        raise ValueError("Private isolated plugin root required")
    home = Path.home()
    node = home / ".nvm/versions/node/v24.22.1/bin/node"
    stock = home / ".nvm/versions/node/v24.22.0/lib/node_modules/openclaw"
    cli = stock / "openclaw.mjs"
    assert json.loads((stock / "package.json").read_text())["version"] == "2026.12.4"
    production_config = home / ".openclaw/openclaw.json"
    production_before = sha(production_config)
    prior = home / ".local/share/worldspeaker/production/administration/administration-plugin-15394937f909dc88d3fd9d161256a1a9d77f8a189cfd5b2b13beffd8486e4615/package"
    shutil.copytree(prior, root / "baseline")
    package = (root / "plugin.tgz").read_bytes()
    with tarfile.open(fileobj=io.BytesIO(package), mode="r:gz") as archive:
        members = archive.getmembers()
        assert len(members) == 3
        expected = {"package/package.json", "package/openclaw.plugin.json", "package/dist/plugin.mjs"}
        assert {m.name for m in members} == expected
        assert all(m.isfile() and m.size <= 2 * 1024 * 1024 for m in members)
        for member in members:
            destination = root / "candidate" / member.name
            destination.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            with destination.open("xb") as output:
                output.write(archive.extractfile(member).read())
    candidate = root / "candidate/package"
    for path in [root / "baseline", candidate]:
        modules = path / "node_modules"
        modules.mkdir(mode=0o700)
        (modules / "openclaw").symlink_to(stock, target_is_directory=True)
    state = root / "state"
    state.mkdir(mode=0o700)
    (root / "home").mkdir(mode=0o700)
    (root / "workspace").mkdir(mode=0o700)
    (root / "identity").mkdir(mode=0o700)
    config_path = state / "openclaw.json"
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    config = {
        "gateway": {"mode": "local", "bind": "loopback", "port": port,
                    "auth": {"mode": "token", "token": secrets.token_urlsafe(40)},
                    "controlUi": {"enabled": False}},
        "discovery": {"mdns": {"mode": "off"}},
        "browser": {"enabled": False},
        "agents": {"defaults": {"workspace": str(root / "workspace")}},
        "channels": {},
        "plugins": {"allow": ["worldspeaker-administration"], "load": {"paths": []},
                    "slots": {"memory": "none"},
                    "entries": {"worldspeaker-administration": {
                        "enabled": True, "hooks": {"allowConversationAccess": True, "allowPromptModification": False},
                        "config": {"guild": "1000000000000000001", "channel": "2000000000000000001",
                                   "agent": "zeus", "account": "default",
                                   "endpoint": "https://127.0.0.1:1/v1/administration",
                                   "identity": str(root / "identity")}}}}}
    env = {"PATH": str(node.parent) + ":/usr/bin:/bin:/usr/sbin:/sbin",
           "HOME": str(root / "home"), "USER": os.environ["USER"], "LANG": "en_US.UTF-8",
           "TMPDIR": str(root), "OPENCLAW_STATE_DIR": str(state),
           "OPENCLAW_CONFIG_PATH": str(config_path), "OPENCLAW_GATEWAY_PORT": str(port),
           "OPENCLAW_NO_RESPAWN": "1"}
    count = 0
    def command(*args, parse=True, timeout=45):
        nonlocal count
        count += 1
        result = subprocess.run([str(node), str(cli), *args], env=env, capture_output=True,
                                text=True, timeout=timeout)
        (root / f"cli-{count}-stdout.log").write_text(result.stdout)
        (root / f"cli-{count}-stderr.log").write_text(result.stderr)
        if result.returncode:
            raise RuntimeError(f"Stock CLI command {count} failed; private diagnostics retained")
        if not parse:
            return result.stdout
        decoder = json.JSONDecoder()
        for index, char in enumerate(result.stdout):
            if char not in "{[":
                continue
            try:
                value, end = decoder.raw_decode(result.stdout[index:])
                if not result.stdout[index + end:].strip():
                    return value
            except json.JSONDecodeError:
                pass
        raise RuntimeError(f"Stock CLI command {count} had no final JSON result")
    audit = root / "audit.sqlite"
    with sqlite3.connect(audit) as db:
        db.execute("CREATE TABLE audit (id TEXT PRIMARY KEY, state TEXT NOT NULL)")
        db.execute("INSERT INTO audit VALUES ('fixture-uncertainty','unknown')")
    label = "org.worldspeaker.stock-plugin-qualification-" + secrets.token_hex(6)
    domain = "gui/" + str(os.getuid())
    plist = root / (label + ".plist")
    definition = {"Label": label, "ProgramArguments": [str(node), str(cli), "gateway", "run"],
                  "EnvironmentVariables": env, "RunAtLoad": True, "KeepAlive": False,
                  "WorkingDirectory": str(root), "StandardOutPath": str(root / "gateway-stdout.log"),
                  "StandardErrorPath": str(root / "gateway-stderr.log")}
    plist.write_bytes(plistlib.dumps(definition))
    def job_loaded():
        return subprocess.run(["launchctl", "print", domain + "/" + label],
                              capture_output=True).returncode == 0
    def stop():
        pid = None
        if job_loaded():
            status = subprocess.run(["launchctl", "print", domain + "/" + label],
                                    capture_output=True, text=True, check=True).stdout
            for line in status.splitlines():
                if line.strip().startswith("pid = "):
                    pid = int(line.split("=", 1)[1].strip())
            subprocess.run(["launchctl", "bootout", domain + "/" + label], check=True,
                           capture_output=True, timeout=25)
        deadline = time.monotonic() + 35
        while time.monotonic() < deadline:
            alive = False
            if pid:
                try:
                    os.kill(pid, 0)
                    alive = True
                except ProcessLookupError:
                    pass
            with socket.socket() as client:
                client.settimeout(0.3)
                listening = client.connect_ex(("127.0.0.1", port)) == 0
            if not job_loaded() and not listening and not alive:
                return
            time.sleep(0.2)
        raise RuntimeError("Private job quiescence not established; do not restart")
    def start():
        assert not job_loaded()
        for name in ["gateway-stdout.log", "gateway-stderr.log"]:
            (root / name).write_text("")
        subprocess.run(["launchctl", "bootstrap", domain, str(plist)], check=True,
                       capture_output=True, timeout=20)
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            text = (root / "gateway-stdout.log").read_text()
            if "http server listening (1 plugin: worldspeaker-administration;" in text:
                return
            time.sleep(0.2)
        raise RuntimeError("Private Gateway readiness expired; retained logs")
    def set_config(path):
        assert not job_loaded()
        config["plugins"]["load"]["paths"] = [str(path)]
        temporary = config_path.with_suffix(".pending")
        temporary.write_text(json.dumps(config, indent=2) + "\n")
        os.replace(temporary, config_path)
    observations = []
    try:
        for label_phase, path in [("baseline", root / "baseline"), ("candidate", candidate),
                                  ("candidate-restart", candidate), ("rollback", root / "baseline")]:
            set_config(path)
            command("config", "validate", parse=False)
            inspected = command("plugins", "inspect", "worldspeaker-administration", "--runtime", "--json")
            plugin = inspected.get("plugin", inspected)
            # Save full reports privately; assert actual runtime import, not manifest presence.
            if plugin.get("imported") is not True or plugin.get("status") != "loaded":
                raise RuntimeError("Runtime import not established; inspect private JSON")
            assert plugin.get("toolNames") == ["worldspeaker_admin_status", "worldspeaker_admin_players"]
            assert sorted(row["name"] for row in inspected["typedHooks"]) == ["agent_end", "message_received"]
            assert not plugin["services"] and not inspected["gatewayMethods"] and inspected["httpRouteCount"] == 0
            start()
            gateway = command("gateway", "call", "plugins.list", "--port", str(port), "--json", timeout=45)
            (root / (label_phase + "-gateway-plugins.json")).write_text(json.dumps(gateway, indent=2) + "\n")
            rows = gateway.get("plugins", gateway.get("result", {}).get("plugins", []))
            if isinstance(rows, dict):
                rows = list(rows.values())
            selected = [row for row in rows if row.get("id") == "worldspeaker-administration"]
            if len(selected) != 1 or selected[0].get("runtime", {}).get("state") != "active":
                raise RuntimeError("Gateway loaded state not established; inspect private JSON")
            assert "source=" + str(path / "dist/plugin.mjs") in (root / "gateway-stderr.log").read_text()
            with sqlite3.connect(audit) as db:
                if label_phase == "candidate":
                    db.execute("INSERT INTO audit VALUES ('newer-observation','verified')")
                rows_after = db.execute("select id,state from audit order by id").fetchall()
            observations.append({"phase": label_phase, "bundleSHA256": sha(path / "dist/plugin.mjs"),
                                 "cliImported": True, "gatewayLoaded": True,
                                 "tools": plugin["toolNames"], "hookCount": plugin["hookCount"],
                                 "gatewayRuntimeState": selected[0]["runtime"]["state"],
                                 "runtimeReport": str(root / (label_phase + "-gateway-plugins.json")),
                                 "auditRows": rows_after})
            stop()
            for name in ["gateway-stdout.log", "gateway-stderr.log"]:
                shutil.copy2(root / name, root / (label_phase + "-" + name))
        assert rows_after == [("fixture-uncertainty", "unknown"), ("newer-observation", "verified")]
        assert sha(production_config) == production_before
        report = {"method": "pinned stock OpenClaw CLI runtime imports and launchd Gateway boots",
                  "openclaw": "2026.12.4", "node": "24.22.1", "packageSHA256": hashlib.sha256(package).hexdigest(),
                  "phases": observations, "productionConfigUnchanged": True,
                  "discordConfigured": False, "providerCredentialsLoaded": False,
                  "mutationsInstalled": False, "genuineDiscordAuthorizationQualified": False,
                  "finishedAt": datetime.now(timezone.utc).isoformat()}
    finally:
        stop()
    report["privateLaunchdJobRemoved"] = not job_loaded()
    (root / "evidence.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
