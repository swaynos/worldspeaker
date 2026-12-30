#!/usr/bin/env python3
"""Private, non-executing gateway-host -> server-host coordinator qualification."""
from datetime import datetime, timezone
from pathlib import Path
import hashlib
import io
import json
import os
import secrets
import shlex
import subprocess
import tarfile
import tempfile


REPO = Path(__file__).resolve().parents[2]
SSH = ["ssh", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
       "-o", "UpdateHostKeys=no", "-o", "ConnectTimeout=15"]
ADDRESS = "192.0.2.10"


def remote(host, code, *args, data=None, timeout=90):
    command = "python3 -c " + shlex.quote(code)
    if args:
        command += " " + " ".join(shlex.quote(str(arg)) for arg in args)
    result = subprocess.run([*SSH, host, command], input=data, capture_output=True, timeout=timeout)
    if result.returncode:
        raise RuntimeError(f"{host} fixture operation failed: {result.stdout.decode()[-1000:]}\n{result.stderr.decode()[-3000:]}")
    return result.stdout.decode()


def upload(host, files):
    archive = io.BytesIO()
    with tarfile.open(fileobj=archive, mode="w:gz") as tar:
        for name, path in files.items():
            tar.add(path, arcname=name)
    return remote(host, """
import sys,tarfile,tempfile,shutil,os
from pathlib import Path
parent=Path.home()/'.local/share/worldspeaker-tests'
parent.mkdir(mode=0o700,parents=True,exist_ok=True)
root=Path(tempfile.mkdtemp(prefix='coordinator-',dir=parent))
print(root,flush=True)
with tarfile.open(fileobj=sys.stdin.buffer,mode='r|gz') as archive:
 for entry in archive:
  if not entry.isfile() or Path(entry.name).name!=entry.name or entry.size>2097152:
   raise RuntimeError('Invalid flat fixture archive')
  with (root/entry.name).open('xb') as output:
   os.chmod(root/entry.name,0o600)
   shutil.copyfileobj(archive.extractfile(entry),output)
""", data=archive.getvalue()).strip()


def main(kind="conversation"):
    if kind not in ("conversation", "execution", "minecraft-execution", "conversational-minecraft"):
        raise ValueError("Unsupported isolated qualification")
    minecraft_kind = kind in ("minecraft-execution", "conversational-minecraft")
    parent = Path(tempfile.gettempdir()) / "opencode"
    parent.mkdir(mode=0o700, exist_ok=True)
    root = Path(tempfile.mkdtemp(prefix="ws-conversation-hosts-", dir=parent)).resolve()
    print(f"Private engineering evidence: {root}", flush=True)
    build = REPO / "tools/node_modules/.bin/esbuild"
    for role in ("server", "source"):
        built = subprocess.run([str(build), f"tools/administration/{kind}-host-{role}.mjs",
                        "--bundle", "--platform=node", "--format=esm",
                        "--define:WS_ADMIN_SERVICE_LIBRARY=true",
                        f"--outfile={root / (role+'.mjs')}"], cwd=REPO, capture_output=True)
        (root / (role + "-build.log")).write_bytes(built.stdout + built.stderr)
        if built.returncode:
            raise RuntimeError(f"Fixture build failed; see {root / (role + '-build.log')}")
    conf = root / "openssl.conf"
    conf.write_text("[req]\ndistinguished_name=dn\n[dn]\n"
                    "[ca]\nbasicConstraints=critical,CA:TRUE\n"
                    f"[server]\nsubjectAltName=IP:{ADDRESS}\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n"
                    "[client]\nbasicConstraints=CA:FALSE\nextendedKeyUsage=clientAuth\n")

    def ssl(*args):
        subprocess.run(["openssl", *args], cwd=root, check=True, capture_output=True)

    ssl("req", "-new", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
        "-subj", "/CN=WorldspeakerCrossHostFixtureCA", "-config", str(conf),
        "-extensions", "ca", "-out", "ca.pem", "-keyout", "ca.key")
    for index, name in enumerate(("server", "client", "other"), 1):
        ssl("req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=" + name,
            "-out", name + ".csr", "-keyout", name + ".key")
        ssl("x509", "-req", "-in", name + ".csr", "-CA", "ca.pem", "-CAkey", "ca.key",
            "-set_serial", str(index), "-days", "1", "-extfile", str(conf),
            "-extensions", "server" if name == "server" else "client", "-out", name + ".pem")
    (root / "fixture-config.json").write_text(json.dumps({"host": ADDRESS, "fixtureKind": kind}))
    for path in root.iterdir():
        path.chmod(0o600)
    backend_files = {name: root / source for name, source in {
        "server.mjs": "server.mjs", "ca.pem": "ca.pem", "server.pem": "server.pem",
        "server.key": "server.key", "client-public.pem": "client.pem", "fixture-config.json": "fixture-config.json"
    }.items()}
    if minecraft_kind:
        built = subprocess.run(["sh", "tools/administration/build-whitelist-fixture.sh", "cross-host"],
                               cwd=REPO, capture_output=True)
        (root / "minecraft-build.log").write_bytes(built.stdout + built.stderr)
        if built.returncode:
            raise RuntimeError("Minecraft fixture archive build failed; diagnostics retained")
        backend_files["minecraft-fixture.tar.gz"] = REPO / "build/administration/cross-host-fixture.tar.gz"
    backend = upload("server-host", backend_files)
    print(f"server-host fixture: {backend}", flush=True)
    (root / "progress.json").write_text(json.dumps({"backendFixture": backend}))
    units = []
    started = []

    def start():
        unit = "worldspeaker-coordinator-fixture-" + secrets.token_hex(5)
        units.append(unit)
        started.append(unit)
        result = remote("server-host", """
import sys,subprocess,time,json
from pathlib import Path
root=Path(sys.argv[1]);unit=sys.argv[2]
ready=root/'ready.json'
ready.unlink(missing_ok=True)
node=Path.home()/'.local/share/worldspeaker/production/runtime/node/bin/node'
subprocess.run(['systemd-run','--user','--quiet','--collect','--unit',unit,
 '--property=RuntimeMaxSec=180','--property=UMask=0077','--property=NoNewPrivileges=yes',
 '--property=MemoryMax=256M','--property=Type=exec',str(node),str(root/'server.mjs'),str(root)],check=True)
deadline=time.monotonic()+10
while not ready.exists():
 if time.monotonic()>=deadline:raise RuntimeError('Fixture listener did not become ready')
 time.sleep(0.05)
value=json.loads(ready.read_text())
config=json.loads((root/'fixture-config.json').read_text())
config['port']=value['port']
(root/'fixture-config.json').write_text(json.dumps(config))
print(json.dumps(value))
""", backend, unit)
        return json.loads(result)

    def stop(unit):
        remote("server-host", """
import sys,subprocess
result=subprocess.run(['systemctl','--user','show','--property=ActiveState','--value',sys.argv[1]],capture_output=True,text=True)
if result.stdout.strip() not in ('','inactive','failed'):
 subprocess.run(['systemctl','--user','stop',sys.argv[1]],check=True)
""", unit)
        started.remove(unit)

    source_root = None
    try:
        if minecraft_kind:
            unit = "worldspeaker-coordinator-fixture-minecraft-" + secrets.token_hex(5)
            units.append(unit)
            started.append(unit)
            print("Starting the generated isolated Minecraft fixture.", flush=True)
            print(remote("server-host", """
import sys,subprocess,time,tarfile
from pathlib import Path
root=Path(sys.argv[1])
with tarfile.open(root/'minecraft-fixture.tar.gz','r:gz') as archive:
 archive.extractall(path=root,filter='data')
subprocess.run(['systemd-run','--user','--quiet','--collect','--unit',sys.argv[2],
 '--property=RuntimeMaxSec=420','--property=TimeoutStopSec=160','--property=KillMode=mixed',
 '--property=UMask=0077','--property=NoNewPrivileges=yes','--property=Type=exec',
 'python3',str(root/'run_whitelist_fixture.py')],check=True)
deadline=time.monotonic()+180
while not (root/'minecraft-ready.json').exists():
 if time.monotonic()>=deadline:raise RuntimeError('Isolated Minecraft did not become ready')
 time.sleep(0.1)
print((root/'minecraft-ready.json').read_text())
""", backend, unit, timeout=200).strip(), flush=True)
        ready = start()
        binding = {"agent": "zeus", "account": "default", "guild": "1000000000000000001",
                   "channel": "2000000000000000001",
                   "endpoint": f"https://{ADDRESS}:{ready['port']}/v1/administration"}
        if kind in ("execution", "minecraft-execution"):
            binding["plans"] = ready["plans"]
        (root / "source-config.json").write_text(json.dumps(binding))
        (root / "source-config.json").chmod(0o600)
        source_root = upload("gateway-host", {name: root / name for name in
            ("source.mjs", "ca.pem", "client.pem", "client.key", "other.pem", "other.key", "source-config.json")})
        print(f"gateway-host fixture: {source_root}", flush=True)

        def phase(name):
            value = remote("gateway-host", """
import sys,subprocess
from pathlib import Path
root=Path(sys.argv[1]);phase=sys.argv[2]
node=Path.home()/'.nvm/versions/node/v24.22.1/bin/node'
result=subprocess.run([str(node),str(root/'source.mjs'),str(root),phase],capture_output=True,text=True,timeout=60)
(root/('phase-'+phase+'-stdout.json')).write_text(result.stdout)
(root/('phase-'+phase+'-stderr.log')).write_text(result.stderr)
if result.returncode:raise RuntimeError('Source assertions failed; diagnostics retained: '+result.stderr[-2000:])
print(result.stdout)
""", source_root, name)
            evidence = json.loads(value)
            (root / ("source-" + name + "-evidence.json")).write_text(json.dumps(evidence, indent=2))
            print(json.dumps(evidence, indent=2), flush=True)

        phase("prepare")
        stop(started[-1])
        restarted = start()
        assert restarted["port"] == ready["port"]
        phase("reopen")
        stop(started[-1])
        inspect_conversation = """
import sys,json,sqlite3
from pathlib import Path
root=Path(sys.argv[1])
results=[json.loads(p.read_text()) for p in sorted(root.glob('server-result-*.json'))]
assert len(results)==2
assert sum(r['captures'] for r in results)==2 and sum(r['effects'] for r in results)==0
def rows(name,query):
 db=sqlite3.connect((root/name).as_uri()+'?mode=ro',uri=True)
 try:return db.execute(query).fetchall()
 finally:db.close()
operations=rows('operations.sqlite','select state from operations')
schedules=rows('schedules.sqlite','select state from schedules')
receipts=rows('receipts.sqlite','select count(*) from conversation_receipts')
assert operations==[('cancelled',)] and schedules==[('cancelled',)] and receipts==[(6,)]
print(json.dumps({'serverProcesses':len(results),'captures':2,'effects':0,'durableReceipts':6,
 'operationStates':['cancelled'],'scheduleStates':['cancelled'],'executionEnabled':False,'workerEnabled':False}))
"""
        inspect_execution = """
import sys,json,sqlite3
from pathlib import Path
from collections import Counter
root=Path(sys.argv[1])
results=[json.loads(p.read_text()) for p in root.glob('server-result-*.json')]
assert len(results)==2 and sum(r['effects'] for r in results)==2
db=sqlite3.connect((root/'operations.sqlite').as_uri()+'?mode=ro',uri=True)
states=Counter(row[0] for row in db.execute('select state from operations'));db.close()
assert states=={'verified':2,'unknown':2,'requested':2}
effects=[json.loads(p.read_text()) for p in (root/'effects').glob('*.json')]
assert len(effects)==2 and all(0<e['deadline']-e['appliedAt']<=1000 for e in effects)
print(json.dumps({'serverProcesses':2,'fixtureFileEffects':2,'operationStates':dict(states),
 'independentEffectFiles':2,'allDeadlinesWithinMillis':1000,'minecraftEffects':0,'productionMutationsEnabled':False}))
"""
        inspect_minecraft = """
import sys,json,sqlite3,hashlib
from pathlib import Path
from collections import Counter
root=Path(sys.argv[1])
results=[json.loads(p.read_text()) for p in root.glob('server-result-*.json')]
assert len(results)==2 and sum(r['dispatches'] for r in results)==4
assert any(r['dispatches']==0 for r in results)
for r in results:
 assert r['admin']['live']['x']==8 and r['admin']['saved']['x']==8
 assert r['other']['live']['x']==14 and r['other']['saved']['x']==14
 assert r['gamerule']['value'] is True and r['gamerule']['savedValue'] is True
db=sqlite3.connect((root/'operations.sqlite').as_uri()+'?mode=ro',uri=True)
rows=db.execute('select id,state from operations').fetchall();db.close()
assert Counter(state for _,state in rows)=={'verified':2,'unknown':2}
native={}
for identity,state in rows:
 file=root/'state'/(identity+'.json')
 native[identity]=json.loads(file.read_text())['state'] if file.exists() else 'absent'
assert Counter(native.values())=={'verified':3,'absent':1}
expired=json.loads((root/'expired-observation.json').read_text())
loss=json.loads((root/'lost-ack-observation.json').read_text())
assert expired['serverStatus']=='rejected' and expired['serverLedgerCreated'] is False
assert expired['observation']['live']['x']==12 and expired['observation']['saved']['x']==12
assert loss['serverLedgerState']=='verified'
assert loss['observation']['live']['x']==14 and loss['observation']['saved']['x']==14
result={'status':'pass','serverProcesses':2,'actualMinecraft':True,'dispatches':4,'afterReopenDispatches':0,
 'nodeStates':dict(Counter(state for _,state in rows)),'nativeStates':dict(Counter(native.values())),
 'adminLiveSavedX':8,'otherLiveSavedX':14,'expiredLiveSavedX':12,
 'expiredServerStatus':'rejected','lostAcknowledgementNodeState':'unknown',
 'keepInventoryLiveSaved':True,'productionMutationsEnabled':False,
 'jarSha256':hashlib.sha256((root/'whitelist-administration.jar').read_bytes()).hexdigest(),
 'fixtureArchiveSha256':hashlib.sha256((root/'minecraft-fixture.tar.gz').read_bytes()).hexdigest()}
if json.loads((root/'fixture-config.json').read_text())['fixtureKind']=='conversational-minecraft':
 db=sqlite3.connect((root/'receipts.sqlite').as_uri()+'?mode=ro',uri=True)
 receipt_count=db.execute('select count(*) from conversation_receipts').fetchone()[0];db.close()
 db=sqlite3.connect((root/'schedules.sqlite').as_uri()+'?mode=ro',uri=True)
 schedules=db.execute('select state from schedules').fetchall();db.close()
 assert receipt_count==8 and schedules==[('cancelled',)]
 result.update(conversationPreparation=True,durableReceipts=receipt_count,scheduleStates=['cancelled'])
(root/'cross-host-finish.json').write_text(json.dumps(result))
print(json.dumps(result))
"""
        inspect = inspect_minecraft if minecraft_kind else inspect_execution if kind == "execution" else inspect_conversation
        backend_evidence = json.loads(remote("server-host", inspect, backend))
        if minecraft_kind:
            remote("server-host", """
import sys,time,json
from pathlib import Path
root=Path(sys.argv[1]);deadline=time.monotonic()+30
while not (root/'minecraft-cleaned.json').exists():
 if time.monotonic()>=deadline:raise RuntimeError('Minecraft cleanup did not finish')
 time.sleep(.1)
assert json.loads((root/'minecraft-cleaned.json').read_text())['removed'] is True
assert json.loads((root/'evidence.json').read_text())['defaultOffVerified'] is True
""", backend)
        evidence = {"kind": kind, "finishedAt": datetime.now(timezone.utc).isoformat(), "backendFixture": backend,
                    "sourceFixture": source_root, "units": units, "productionMutationsEnabled": False,
                    "genuineDiscord": False, "backend": backend_evidence,
                    "bundles": {role: hashlib.sha256((root / (role + ".mjs")).read_bytes()).hexdigest()
                                for role in ("server", "source")}}
        (root / "evidence.json").write_text(json.dumps(evidence, indent=2))
        print(json.dumps(evidence, indent=2), flush=True)
    finally:
        for unit in reversed(list(started)):
            stop(unit)


if __name__ == "__main__":
    main()
