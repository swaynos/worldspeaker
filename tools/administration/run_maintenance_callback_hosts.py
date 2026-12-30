#!/usr/bin/env python3
"""Bounded private services: real reverse mTLS, no Discord or Minecraft authority."""
from datetime import datetime, timezone
from pathlib import Path
import hashlib
import json
import secrets
import subprocess
import tempfile

from run_conversation_hosts import REPO, remote, upload


def main():
    root = Path(tempfile.mkdtemp(prefix="ws-maintenance-callback-", dir=Path(tempfile.gettempdir()) / "opencode")).resolve()
    root.chmod(0o700)
    print("Private engineering evidence:", root, flush=True)
    build = REPO / "tools/node_modules/.bin/esbuild"
    for source, name in [("maintenance-callback-host.mjs", "host.mjs"), ("maintenance-job-worker-fixture.mjs", "worker.mjs")]:
        subprocess.run([str(build), str(REPO / "tools/administration" / source), "--bundle",
                        "--platform=node", "--format=esm", "--define:WS_ADMIN_SERVICE_LIBRARY=true",
                        "--outfile=" + str(root / name)], check=True, capture_output=True)
    (root / "openssl.conf").write_text(
        "[req]\ndistinguished_name=dn\n[dn]\n[ca]\nbasicConstraints=critical,CA:TRUE\n"
        "[server]\nsubjectAltName=IP:192.0.2.20,IP:192.0.2.10\n"
        "basicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n"
        "[client]\nbasicConstraints=CA:FALSE\nextendedKeyUsage=clientAuth\n")

    def ssl(*args):
        subprocess.run(["openssl", *args], cwd=root, check=True, capture_output=True)

    ssl("req", "-new", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj",
        "/CN=MaintenanceCallbackFixtureCA", "-config", "openssl.conf", "-extensions", "ca",
        "-out", "ca.pem", "-keyout", "ca.key")
    for index, name in enumerate(("provider", "server", "backend", "source"), 1):
        ssl("req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=" + name,
            "-out", name + ".csr", "-keyout", name + ".key")
        ssl("x509", "-req", "-in", name + ".csr", "-CA", "ca.pem", "-CAkey", "ca.key",
            "-set_serial", str(index), "-days", "1", "-extfile", "openssl.conf",
            "-extensions", "server" if name in ("provider", "server") else "client", "-out", name + ".pem")
    for p in root.iterdir():
        p.chmod(0o600)
    (root / "source-config.json").write_text(json.dumps({"host": "192.0.2.20"}))
    source_files = {"host.mjs": root / "host.mjs", "ca.pem": root / "ca.pem",
                    "server.pem": root / "provider.pem", "server.key": root / "provider.key",
                    "client-public.pem": root / "backend.pem", "client.pem": root / "source.pem",
                    "client.key": root / "source.key", "host-config.json": root / "source-config.json"}
    source = upload("gateway-host", source_files)
    print("gateway-host provider fixture:", source, flush=True)
    label = "ai.worldspeaker.maintenance-callback-fixture-" + secrets.token_hex(5)
    backend = None
    active_units = []
    source_started = False

    def source_start(port=0):
        nonlocal source_started
        value = remote("gateway-host", """
import sys,os,plistlib,subprocess,time,json
from pathlib import Path
root=Path(sys.argv[1]);label=sys.argv[2];port=int(sys.argv[3])
(root/'host-config.json').write_text(json.dumps({'host':'192.0.2.20','port':port}))
(root/'ready.json').unlink(missing_ok=True)
node=Path.home()/'.nvm/versions/node/v24.22.1/bin/node'
spec={'Label':label,'ProgramArguments':[str(node),str(root/'host.mjs'),str(root),'source'],
 'RunAtLoad':True,'KeepAlive':False,'Umask':0o077,'ProcessType':'Background',
 'StandardOutPath':str(root/'provider-stdout.log'),'StandardErrorPath':str(root/'provider-stderr.log')}
with (root/'fixture.plist').open('wb') as f:plistlib.dump(spec,f)
subprocess.run(['launchctl','bootstrap','gui/'+str(os.getuid()),str(root/'fixture.plist')],check=True)
deadline=time.monotonic()+10
while not (root/'ready.json').exists():
 if time.monotonic()>deadline:raise RuntimeError('Provider did not become ready; private evidence retained')
 time.sleep(.05)
print((root/'ready.json').read_text())
""", source, label, port, timeout=20)
        source_started = True
        return json.loads(value)

    def source_stop():
        nonlocal source_started
        remote("gateway-host", """
import sys,os,subprocess,time,json
from pathlib import Path
root=Path(sys.argv[1]);pid=json.loads((root/'ready.json').read_text())['pid']
subprocess.run(['launchctl','bootout','gui/'+str(os.getuid())+'/'+sys.argv[2]],check=True)
deadline=time.monotonic()+10
while True:
 try:os.kill(pid,0)
 except ProcessLookupError:break
 if time.monotonic()>deadline:raise RuntimeError('Provider process not quiescent')
 time.sleep(.05)
""", source, label, timeout=20)
        source_started = False

    def backend_start(recover=False):
        unit = "worldspeaker-maintenance-callback-fixture-" + secrets.token_hex(5)
        active_units.append(unit)
        value = remote("server-host", """
import sys,json,subprocess,time
from pathlib import Path
root=Path(sys.argv[1]);config=json.loads((root/'host-config.json').read_text())
config['recover']=sys.argv[3]=='true';(root/'host-config.json').write_text(json.dumps(config))
(root/'ready.json').unlink(missing_ok=True)
node=Path.home()/'.local/share/worldspeaker/production/runtime/node/bin/node'
subprocess.run(['systemd-run','--user','--quiet','--collect','--unit',sys.argv[2],
 '--property=RuntimeMaxSec=180','--property=TimeoutStopSec=10','--property=KillMode=control-group',
 '--property=UMask=0077','--property=NoNewPrivileges=yes',str(node),str(root/'host.mjs'),str(root),'backend'],check=True)
deadline=time.monotonic()+10
while not (root/'ready.json').exists():
 if time.monotonic()>deadline:raise RuntimeError('Backend did not become ready; private evidence retained')
 time.sleep(.05)
ready=json.loads((root/'ready.json').read_text());config['port']=ready['port']
(root/'host-config.json').write_text(json.dumps(config));print(json.dumps(ready))
""", backend, unit, str(recover).lower(), timeout=20)
        return json.loads(value), unit

    def command(host, directory, action):
        value = remote(host, """
import sys,json,time,secrets,os
from pathlib import Path
root=Path(sys.argv[1]);identity=secrets.token_hex(8);pending=root/'command-next.json'
pending.write_text(json.dumps({'id':identity,'action':sys.argv[2]}));os.replace(pending,root/'command.json')
deadline=time.monotonic()+15;result=root/('result-'+identity+'.json')
while not result.exists():
 if time.monotonic()>deadline:raise RuntimeError('Command outcome unknown; inspect, never retry')
 time.sleep(.05)
value=json.loads(result.read_text())
if not value['ok']:raise RuntimeError('Fixture action failed; private evidence retained')
print(json.dumps(value['result']))
""", directory, action, timeout=20)
        return json.loads(value)

    try:
        provider_ready = source_start()
        (root / "backend-config.json").write_text(json.dumps({"host": "192.0.2.10",
            "providerEndpoint": f"https://192.0.2.20:{provider_ready['port']}/v1/administration"}))
        backend = upload("server-host", {"host.mjs": root / "host.mjs", "worker.mjs": root / "worker.mjs",
            "ca.pem": root / "ca.pem", "server.pem": root / "server.pem", "server.key": root / "server.key",
            "client-public.pem": root / "source.pem", "client.pem": root / "backend.pem",
            "client.key": root / "backend.key", "host-config.json": root / "backend-config.json"})
        print("server-host worker-owner fixture:", backend, flush=True)
        ready, unit = backend_start()
        remote("gateway-host", """
import sys,json
from pathlib import Path
root=Path(sys.argv[1])
(root/'remote-config.json').write_text(json.dumps({'revision':sys.argv[2],'endpoint':
 'https://192.0.2.10:'+sys.argv[3]+'/v1/administration'}))
""", source, ready["revision"], ready["port"])
        reverse_transport = command("server-host", backend, "transport")
        assert reverse_transport["status"] == 400
        print("server-host-owned process -> gateway-host provider: TLS verified; authenticated GET rejected with 400 as specified", flush=True)
        try:
            prepared = command("gateway-host", source, "prepare")
        except RuntimeError:
            comparison = json.loads(remote("gateway-host", """
import sys,subprocess
from pathlib import Path
root=Path(sys.argv[1]);node=Path.home()/'.nvm/versions/node/v24.22.1/bin/node'
program=\"\"\"const fs=require('node:fs'),https=require('node:https'),path=require('node:path');
const root=process.argv[1],load=n=>fs.readFileSync(path.join(root,n));
const url=JSON.parse(load('remote-config.json')).endpoint;
const req=https.request(url,{method:'GET',ca:load('ca.pem'),cert:load('client.pem'),key:load('client.key'),
agent:false,minVersion:'TLSv1.3',signal:AbortSignal.timeout(5000)},res=>{
res.resume();res.on('end',()=>console.log(JSON.stringify({status:res.statusCode})))});
req.on('error',e=>console.log(JSON.stringify({code:e.code||'unavailable'})));req.end();\"\"\"
r=subprocess.run([str(node),'-e',program,str(root)],capture_output=True,text=True,timeout=10,check=True)
print(r.stdout)
""", source, timeout=15))
            failure = {"sourceFixture": source, "backendFixture": backend,
                "reverseTLSReadOnlyProbe": reverse_transport, "sshOwnedForwardReadOnlyProbe": comparison,
                "launchdOwnedForwardProbe": json.loads(remote("gateway-host",
                    "import sys;from pathlib import Path;print((Path(sys.argv[1])/'transport-preflight.json').read_text())", source)),
                "productionMutationsEnabled": False, "effects": 0,
                "outcome": "service-owned forward route unavailable; no effect retry"}
            (root / "failure.json").write_text(json.dumps(failure, indent=2))
            print(json.dumps(failure, indent=2), flush=True)
            raise
        assert prepared["queued"] == 2 and prepared["originalInvocationsEnded"]
        remote("server-host", "import sys;from pathlib import Path;(Path(sys.argv[1])/'gate').write_text('release')", backend)
        first = command("server-host", backend, "run")
        assert first["job"]["state"] == "verified"
        status = command("gateway-host", source, "status")
        assert status["states"] == ["verified", "queued"]
        before = command("server-host", backend, "probe")
        assert before["allowed"] and before["nonceBound"] and before["digestBound"]
        source_stop()
        source_start(provider_ready["port"])
        replay = command("server-host", backend, "replay")
        reopened = command("server-host", backend, "probe")
        assert not replay["allowed"] and reopened["allowed"]
        remote("gateway-host", "import sys;from pathlib import Path;(Path(sys.argv[1])/'revoked').write_text('fixture revocation')", source)
        revoked = command("server-host", backend, "probe")
        assert not revoked["allowed"]
        remote("gateway-host", "import sys;from pathlib import Path;(Path(sys.argv[1])/'revoked').unlink()", source)
        # One admitted file effect, then kill the entire unit (parent AND child).
        killed = json.loads(remote("server-host", """
import sys,json,secrets,os,time,subprocess
from pathlib import Path
root=Path(sys.argv[1]);unit=sys.argv[2]
(root/'gate').unlink();(root/'worker-event.json').unlink(missing_ok=True)
identity=secrets.token_hex(8);pending=root/'command-next.json'
pending.write_text(json.dumps({'id':identity,'action':'run'}));os.replace(pending,root/'command.json')
deadline=time.monotonic()+15
while True:
 event=json.loads((root/'worker-event.json').read_text()) if (root/'worker-event.json').exists() else {}
 if event.get('stage')=='effect_written':break
 if time.monotonic()>deadline:raise RuntimeError('Admitted worker did not reach fault boundary')
 time.sleep(.05)
owner=json.loads((root/'ready.json').read_text())['pid']
subprocess.run(['systemctl','--user','kill','--kill-whom=all','--signal=SIGKILL',unit],check=True)
deadline=time.monotonic()+10
while True:
 state=subprocess.run(['systemctl','--user','show','--property=ActiveState','--value',unit],capture_output=True,text=True).stdout.strip()
 live=[]
 for pid in [owner,event['pid']]:
  try:os.kill(pid,0);live.append(pid)
  except ProcessLookupError:pass
 if state in ('','inactive','failed') and not live:break
 if time.monotonic()>deadline:raise RuntimeError('Previous owner/worker not quiescent')
 time.sleep(.05)
receipt={'unit':unit,'serviceState':state,'ownerPID':owner,'workerPID':event['pid'],'allOwnedProcessesStopped':True}
(root/'previous-owner-stopped.json').write_text(json.dumps(receipt))
print(json.dumps({'admittedEffect':True,'allOwnedProcessesStopped':True,'nativeUnit':unit}))
""", backend, unit, timeout=30))
        active_units.remove(unit)
        recovered_ready, _ = backend_start(recover=True)
        assert recovered_ready["revision"] == ready["revision"]
        blocked = command("server-host", backend, "run")
        assert blocked["job"] is None
        final_status = command("gateway-host", source, "status")
        assert final_status["states"] == ["verified", "unknown"]
        independent = json.loads(remote("server-host", """
import sys,json,sqlite3
from pathlib import Path
root=Path(sys.argv[1]);db=sqlite3.connect((root/'jobs.sqlite').as_uri()+'?mode=ro',uri=True)
states=db.execute('select state,count(*) from maintenance_jobs group by state').fetchall();db.close()
files=list(root.glob('effect-*'));assert len(files)==2 and all(p.read_text()=='one effect' for p in files)
recovery=json.loads((root/'recovery.json').read_text());assert len(recovery['recovered'])==1
print(json.dumps({'states':dict(states),'independentEffectFiles':2,'recovery':recovery}))
""", backend))
        assert independent["states"] == {"unknown": 1, "verified": 1}
        evidence = {"finishedAt": datetime.now(timezone.utc).isoformat(), "sourceFixture": source,
            "backendFixture": backend, "genuineDiscord": False, "minecraftEffects": 0,
            "productionMutationsEnabled": False, "actualReverseTLS": True,
            "sourceOwner": "private launchd fixture; no KeepAlive", "backendOwner": "transient systemd user unit; control-group kill",
            "prepared": prepared, "firstJob": first["job"]["state"], "providerRestart": {
                "oldNonceDenied": not replay["allowed"], "newNonceAllowed": reopened["allowed"]},
            "freshRevocationDenied": not revoked["allowed"], "ownerKill": killed,
            "final": independent, "unknownLaneBlocked": True, "replayedEffects": 0,
            "bundleSHA256": {name: hashlib.sha256((root / name).read_bytes()).hexdigest() for name in ("host.mjs", "worker.mjs")}}
        (root / "evidence.json").write_text(json.dumps(evidence, indent=2))
        print(json.dumps(evidence, indent=2), flush=True)
    finally:
        for unit in list(active_units):
            remote("server-host", """
import sys,subprocess
result=subprocess.run(['systemctl','--user','show','--property=ActiveState','--value',sys.argv[1]],capture_output=True,text=True)
if result.stdout.strip() not in ('','inactive','failed'):
 subprocess.run(['systemctl','--user','stop',sys.argv[1]],check=True)
""", unit)
        if source_started:
            source_stop()


if __name__ == "__main__":
    main()
