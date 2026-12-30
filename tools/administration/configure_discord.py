#!/usr/bin/env python3
"""Install only the Zeus Discord conversation route; never enable administrative tools."""
import argparse
import copy
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
from datetime import datetime, timezone

GUILD = "1000000000000000001"
CHANNEL = "2000000000000000001"
AGENT = "zeus"


def configure(source, card):
    result = copy.deepcopy(source)
    zeus = result["agents"]["entries"][AGENT]
    if zeus["model"] != {"primary": "openai/gpt-6-luna", "fallbacks": []}:
        raise ValueError("Unexpected Zeus model configuration")
    if zeus.get("thinkingDefault") != "medium":
        raise ValueError("Unexpected Zeus thinking configuration")
    if card["id"] != AGENT or card["name"] != "Zeus":
        raise ValueError("Unexpected character card")
    channel = result["channels"]["discord"]["guilds"][GUILD].setdefault("channels", {}).setdefault(CHANNEL, {})
    prompt = "\n".join([
        "You are Zeus, speaking with humans in the private Minecraft administration Discord channel.",
        *[card[key] for key in ["identity", "voice", "judgment", "memory", "discretion"]],
        "Respond naturally to ordinary conversation in this channel; a mention is not required.",
        "This is a Discord conversation, not an in-game player consultation.",
        "Keep it separate from Minecraft player memories. Do not disclose private player context.",
        "Server-administration tools are not installed for Discord yet.",
        "Do not claim to inspect, change, restart, schedule or back up the server without an available tool and verified result.",
        "If asked to administer the server, explain that the administrative integration is still being delivered."
    ])
    desired = {"enabled": True, "requireMention": False, "systemPrompt": prompt}
    for key, value in desired.items():
        if key in channel and channel[key] != value:
            raise ValueError("Existing target-channel configuration differs; inspect before replacing")
        channel[key] = value
    binding = {"agentId": AGENT, "match": {"channel": "discord", "accountId": "default",
                                         "guildId": GUILD, "peer": {"kind": "group", "id": CHANNEL}}}
    bindings = result.setdefault("bindings", [])
    for existing in bindings:
        if existing.get("match", {}).get("channel") == "discord" and existing.get("match", {}).get("peer", {}).get("id") == CHANNEL:
            if existing != binding:
                raise ValueError("Conflicting target-channel binding")
            break
    else:
        bindings.insert(0, binding)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    config_path = Path.home() / ".openclaw/openclaw.json"
    if config_path.is_symlink():
        raise ValueError("Refusing symlink configuration")
    before = config_path.read_bytes()
    config = json.loads(before)
    paths = config["plugins"]["load"]["paths"]
    plugin = next(Path(p) for p in paths if (Path(p) / "characters/zeus.json").is_file())
    candidate = configure(config, json.loads((plugin / "characters/zeus.json").read_text()))
    if candidate == config:
        print(json.dumps({"changed": False, "channel": CHANNEL, "agent": AGENT}))
        return
    encoded = (json.dumps(candidate, indent=2, ensure_ascii=False) + "\n").encode()
    fd, name = tempfile.mkstemp(prefix=".zeus-conversation-", suffix=".json", dir=config_path.parent)
    temporary = Path(name)
    try:
        with os.fdopen(fd, "wb") as file:
            file.write(encoded)
            file.flush()
            os.fsync(file.fileno())
        node = Path.home() / ".nvm/versions/node/v24.22.1/bin/node"
        cli = Path.home() / ".nvm/versions/node/v24.22.0/lib/node_modules/openclaw/openclaw.mjs"
        env = {**os.environ, "OPENCLAW_CONFIG_PATH": str(temporary)}
        validation = subprocess.run([str(node), str(cli), "config", "validate"],
                                    env=env, capture_output=True, text=True)
        if validation.returncode:
            # Never print complete configuration/CLI errors that could contain secrets.
            raise ValueError("Candidate rejected by stock OpenClaw configuration validator")
        report = {"validated": True, "applied": False, "guild": GUILD, "channel": CHANNEL, "agent": AGENT,
                  "beforeSha256": hashlib.sha256(before).hexdigest(),
                  "afterSha256": hashlib.sha256(encoded).hexdigest()}
        if args.apply:
            root = Path.home() / ".local/share/worldspeaker/production/evidence"
            stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
            backup = root / ("discord-conversation-" + stamp)
            backup.mkdir(mode=0o700)
            with (backup / "openclaw-before.json").open("xb") as file:
                os.chmod(file.name, 0o600)
                file.write(before)
                file.flush()
                os.fsync(file.fileno())
            if config_path.read_bytes() != before:
                raise ValueError("Configuration changed during validation; nothing applied")
            os.replace(temporary, config_path)
            report.update(applied=True, backup=str(backup))
            with (backup / "receipt.json").open("x") as file:
                os.chmod(file.name, 0o600)
                json.dump(report, file, indent=2)
            if config_path.read_bytes() != encoded:
                raise ValueError("Post-write verification failed")
        print(json.dumps(report))
    finally:
        temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
