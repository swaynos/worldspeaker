#!/usr/bin/env python3
"""Run a read-only TLS release upgrade/rollback under a private transient unit."""
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import secrets
import socket
import sqlite3
import ssl
import subprocess
import sys
import tarfile
import time
from isolated_release import IsolatedRelease, PROFILE, digest, encoded, write_new


def run(*args):
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout.strip()


def bundle(version, files, gates=None):
    manifest = {"version": version, "compatibility": PROFILE, "stateSchema": 1,
                "mutationGates": gates or {"source": False, "service": False, "native": False},
                "files": {name: digest(value) for name, value in files.items()}}
    output = io.BytesIO()
    with tarfile.open(fileobj=output, mode="w:gz") as archive:
        for name, value in {**files, "manifest.json": encoded(manifest)}.items():
            entry = tarfile.TarInfo(name)
            entry.size = len(value)
            entry.mode = 0o600
            archive.addfile(entry, io.BytesIO(value))
    return output.getvalue()


def main():
    root = Path(sys.argv[1]).resolve()
    os.umask(0o077)
    store = IsolatedRelease(root)
    node = Path.home() / ".local/share/worldspeaker/production/runtime/node/bin/node"
    assert run(str(node), "--version") == "v" + PROFILE["node"]
    baseline_native = Path.home() / ".local/share/worldspeaker-tests/border-hkdg2ms0/whitelist-administration.jar"
    candidate_native = Path.home() / ".local/share/worldspeaker-tests/world-save-6skf_jnu/whitelist-administration.jar"
    old_service = Path.home() / ".local/share/worldspeaker/production/administration/readonly-service-0876faa3be08b57c9983b3836c04e8326b138218db58b27f83e987dd52014e31.mjs"
    assert digest(old_service.read_bytes()) == "0876faa3be08b57c9983b3836c04e8326b138218db58b27f83e987dd52014e31"
    assert digest(baseline_native.read_bytes()) == "29a779e245cc63d39046d867b762fa5073fdb6375af532adcd190c4879f858fd"
    assert digest(candidate_native.read_bytes()) == "b1cffca166677ed66a1ecc223186771b4a5780b80aa3011e17a34912c86e26f8"
    shared = {"plugin.tgz": (root / "plugin.tgz").read_bytes()}
    baseline_files = {**shared, "service.mjs": old_service.read_bytes(), "native.jar": baseline_native.read_bytes()}
    candidate_files = {**shared, "service.mjs": (root / "candidate-service.mjs").read_bytes(),
                       "native.jar": candidate_native.read_bytes()}
    before = store.stage(bundle("baseline-readonly-border", baseline_files))
    after = store.stage(bundle("candidate-readonly-world-save", candidate_files))
    assert before != after
    refused = []
    def rejection(label, action):
        try:
            action()
        except (ValueError, FileExistsError):
            refused.append(label)
        else:
            raise AssertionError("Expected refusal: " + label)
    rejection("enabled mutation gate", lambda: store.stage(bundle("unsafe", candidate_files,
              {"source": False, "service": True, "native": False})))
    bad = dict(candidate_files)
    bad["plugin.tgz"] = b"not a package"
    try:
        store.stage(bundle("corrupt-plugin", bad))
    except tarfile.ReadError:
        refused.append("corrupt plugin archive")
    else:
        raise AssertionError("Corrupt plugin accepted")
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    run("openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
        "-subj", "/CN=isolated-release-qualification",
        "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", str(root / "tls.key"),
        "-out", str(root / "tls.pem"))
    fingerprint = run("openssl", "x509", "-in", str(root / "tls.pem"), "-noout", "-fingerprint", "-sha256").split("=", 1)[1]
    config = {"mutationsEnabled": False, "host": "127.0.0.1", "port": port,
              "clientFingerprint": fingerprint}
    write_new(root / "service.json", encoded(config))
    database = root / "data" / "audit.sqlite"
    with sqlite3.connect(database) as db:
        db.execute("CREATE TABLE audit (id TEXT PRIMARY KEY, state TEXT NOT NULL)")
        db.execute("INSERT INTO audit VALUES ('uncertain-effect','unknown')")
    write_new(root / "launch.mjs", b"""
import {readFileSync,realpathSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const root=process.argv[2],config=JSON.parse(readFileSync(root+'/service.json','utf8'));
if(config.mutationsEnabled!==false)throw Error('Qualification must remain read-only');
const file=realpathSync(root+'/current/service.mjs');
const identity=createHash('sha256').update(readFileSync(file)).digest('hex');
const {administrationServer}=await import(pathToFileURL(file).href);
const cert=readFileSync(root+'/tls.pem');
administrationServer({ca:cert,cert,key:readFileSync(root+'/tls.key'),
 clientFingerprint:config.clientFingerprint},
 async()=>({qualificationOnly:true,serviceSHA256:identity,mutationsEnabled:false}))
 .listen(config.port,config.host);
""")
    unit = "worldspeaker-release-qualification-" + secrets.token_hex(6)
    def stopped():
        result = subprocess.run(["systemctl", "--user", "show", unit,
                                 "--property=ActiveState,MainPID,ControlGroup"], capture_output=True, text=True)
        values = dict(line.split("=", 1) for line in result.stdout.splitlines() if "=" in line)
        if values.get("ActiveState", "inactive") not in ("inactive", "failed") or values.get("MainPID", "0") != "0":
            return False
        group = values.get("ControlGroup")
        if group:
            procs = Path("/sys/fs/cgroup") / group.lstrip("/") / "cgroup.procs"
            if procs.exists() and procs.read_text().strip():
                return False
        return True
    def stop():
        subprocess.run(["systemctl", "--user", "stop", unit], capture_output=True, text=True)
        assert stopped(), "Native service did not quiesce"
    context = ssl.create_default_context(cafile=str(root / "tls.pem"))
    context.load_cert_chain(str(root / "tls.pem"), str(root / "tls.key"))
    def request(operation="server.status", path="/v1/administration"):
        connection = http.client.HTTPSConnection("127.0.0.1", port, context=context, timeout=2)
        try:
            connection.request("POST", path, json.dumps({"version": 1, "requestId": secrets.token_hex(32),
                                                        "operation": operation}), {"content-type": "application/json"})
            response = connection.getresponse()
            return response.status, json.loads(response.read())
        finally:
            connection.close()
    def start(expected):
        run("systemd-run", "--user", "--collect", "--quiet", "--unit", unit,
            "--property=RuntimeMaxSec=120", "--property=TimeoutStopSec=15",
            "--property=UMask=0077", "--property=NoNewPrivileges=yes", "--property=KillMode=control-group",
            str(node), str(root / "launch.mjs"), str(root))
        deadline = time.monotonic() + 12
        while time.monotonic() < deadline:
            try:
                status, body = request()
                assert status == 200 and body["status"] == "verified"
                assert body["observation"]["serviceSHA256"] == expected
                assert body["observation"]["mutationsEnabled"] is False
                return body["observation"]
            except (OSError, http.client.HTTPException):
                time.sleep(0.1)
        raise AssertionError("Read-only service did not become ready")
    observations = []
    try:
        initial = store.activate(before, stopped)
        observations.append(start(digest(baseline_files["service.mjs"])))
        rejection("activation while service active", lambda: store.activate(after, stopped))
        for path in ["/v1/administration/ingress", "/v1/administration/execution",
                     "/v1/administration/conversation", "/v1/administration/maintenance-permission"]:
            assert request(path=path)[0] == 400
        assert request("world.save")[0] == 400
        bare = ssl.create_default_context(cafile=str(root / "tls.pem"))
        connection = http.client.HTTPSConnection("127.0.0.1", port, context=bare, timeout=2)
        try:
            connection.request("POST", "/v1/administration", "{}")
            connection.getresponse()
        except (OSError, http.client.HTTPException):
            refused.append("TLS client without certificate")
        else:
            raise AssertionError("Unauthenticated TLS client accepted")
        finally:
            connection.close()
        stop()
        upgrade = store.activate(after, stopped)
        observations.append(start(digest(candidate_files["service.mjs"])))
        assert request("world.save")[0] == 400
        with sqlite3.connect(database) as db:
            db.execute("INSERT INTO audit VALUES ('post-upgrade-observation','verified')")
        stop()
        backup_file = root / "backups" / upgrade["backup"] / "audit.sqlite"
        original = backup_file.read_bytes()
        backup_file.write_bytes(original + b"tamper")
        rejection("tampered rollback backup", lambda: store.rollback(upgrade["backup"], stopped))
        assert store.current() == after
        backup_file.write_bytes(original)
        rollback = store.rollback(upgrade["backup"], stopped)
        observations.append(start(digest(baseline_files["service.mjs"])))
        assert request("world.save")[0] == 400
        with sqlite3.connect(database) as db:
            rows = db.execute("SELECT id,state FROM audit ORDER BY id").fetchall()
        assert rows == [("post-upgrade-observation", "verified"), ("uncertain-effect", "unknown")]
        assert rollback["databasesRestored"] is False
        report = {"scope": "isolated systemd TLS service; fixture observations; no production deployment",
                  "baseline": before, "candidate": after,
                  "manifest": store.verify(after), "serviceObservations": observations,
                  "upgradeBackup": upgrade["backup"], "rollback": rollback, "auditRowsAfterRollback": rows,
                  "refusals": refused, "mutationRoutesAbsentAcrossAllRevisions": True,
                  "nativeJarsInspectedNotInstalled": True, "stockOpenClawRuntimeQualified": False,
                  "fullMinecraftBackupOrRestoreQualified": False,
                  "tlsIdentity": "ephemeral localhost-only qualification identity",
                  "unit": unit}
    finally:
        stop()
    report["unitQuiescentAfterCleanup"] = stopped()
    write_new(root / "evidence.json", encoded(report))
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
