#!/usr/bin/env python3
"""Install the read-only server-host service after private identity provisioning."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys


def main():
    source = sys.stdin.buffer.read()
    if not source or len(source) > 65536:
        raise ValueError("Invalid service source")
    root = Path.home() / ".local/share/worldspeaker/production/administration"
    # Private CA material is never copied to the AI host.
    for name in ["ca.pem", "server.pem", "server.key", "client.pem"]:
        stat = (root / name).lstat()
        if (stat.st_mode & 0o077) or stat.st_uid != os.getuid():
            raise ValueError("Unsafe private identity permissions")
    fingerprint = subprocess.run(
        ["openssl", "x509", "-in", str(root / "client.pem"), "-noout", "-fingerprint", "-sha256"],
        capture_output=True, text=True, check=True
    ).stdout.strip().split("=", 1)[1]
    digest = hashlib.sha256(source).hexdigest()
    service = root / ("readonly-service-" + digest + ".mjs")
    if service.exists():
        if service.read_bytes() != source:
            raise ValueError("Existing service source mismatch")
    else:
        with service.open("xb") as file:
            os.chmod(service, 0o600)
            file.write(source)
    config = root / "readonly-service.json"
    desired = {
        "host": "192.0.2.10", "port": 39882,
        "ca": str(root / "ca.pem"), "cert": str(root / "server.pem"),
        "key": str(root / "server.key"), "clientFingerprint": fingerprint
    }
    if config.exists() and json.loads(config.read_text()) != desired:
        raise ValueError("Existing configuration differs; inspect before replacing")
    if not config.exists():
        with config.open("x") as file:
            os.chmod(config, 0o600)
            json.dump(desired, file, indent=2)
    node = root.parent / "runtime/node/bin/node"
    subprocess.run([str(node), "--check", str(service)], check=True)
    unit = Path.home() / ".config/systemd/user/worldspeaker-readonly-administration.service"
    content = "\n".join([
        "[Unit]", "Description=Worldspeaker read-only VoiceSurvival administration",
        "After=network-online.target", "", "[Service]", "Type=simple",
        f"ExecStart={node} {service} {config}",
        "Restart=on-failure", "RestartSec=5", "UMask=0077",
        "NoNewPrivileges=true", "PrivateTmp=true", "", "[Install]",
        "WantedBy=default.target", ""
    ])
    if unit.exists() and unit.read_text() != content:
        raise ValueError("Existing unit differs; inspect before replacing")
    if not unit.exists():
        with unit.open("x") as file:
            os.chmod(unit, 0o600)
            file.write(content)
    subprocess.run(["systemctl", "--user", "daemon-reload"], check=True)
    subprocess.run(["systemctl", "--user", "enable", "--now", unit.name], check=True)
    subprocess.run(["systemctl", "--user", "is-active", "--quiet", unit.name], check=True)
    print(json.dumps({"service": unit.name, "active": True, "sourceSha256": digest,
                      "operations": ["server.status", "players.list"]}))


if __name__ == "__main__":
    main()
