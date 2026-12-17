import shutil,os,json,subprocess,tempfile,pathlib,secrets,hmac,threading,http.server,signal,socket,re
P=pathlib.Path;root=P.cwd();os.umask(0o077);d=P(tempfile.mkdtemp(dir=root));print(d.name,flush=True);plug=d/'plugin';plug.mkdir();key=secrets.token_hex(32);body=json.dumps(dict(player='alice',world='fixture',nonce=secrets.token_hex(8)));mac=hmac.digest(key.encode(),body.encode(),'sha256').hex()
def write(f,v):f.write_text(json.dumps(v))
import time
bin=P(shutil.which("node")).resolve().parent
gateway_bin=P(os.environ.get('WORLDSPEAKER_GATEWAY_NODE',str(bin/'node'))).resolve()
for executable,expected in [(bin/'node','24.22.1'),(gateway_bin,'24.22.1')]:
 actual=subprocess.check_output([str(executable),'-p','process.versions.node'],text=True).strip()
 if actual!=expected:raise RuntimeError(f'Expected Node {expected}, got {actual}')
 print('PASS Node',actual,flush=True)
plug=root/"node_modules/@worldspeaker/openclaw-channel"
jdk=P(os.environ["JAVA_HOME"])/"bin"
jar=next(root.glob("mods/*.jar"))
sock=socket.socket();sock.bind(('127.0.0.1',0));mc=sock.getsockname()[1];sock.close()
def ssl(*args):subprocess.run(['openssl',*args],cwd=d,check=True,stderr=subprocess.DEVNULL)
(d/'conf').write_text('[req]\ndistinguished_name=dn\n[dn]\n[ca]\nbasicConstraints=critical,CA:TRUE\n[leaf]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\n')
ssl('req','-new','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=FixtureCA','-config','conf','-extensions','ca','-out','ca.pem','-keyout','ca.key')
ssl('req','-new','-newkey','rsa:2048','-nodes','-subj','/CN=fixture','-out','server.csr','-keyout','server.key')
ssl('x509','-req','-in','server.csr','-CA','ca.pem','-CAkey','ca.key','-set_serial','1','-days','1','-extfile','conf','-extensions','leaf','-out','server.pem')
import select
relay=socket.socket();relay.bind(('127.0.0.1',0));relay.listen()
def forward():
 dropped=False
 while True:
  a,_=relay.accept()
  with a,socket.create_connection(('127.0.0.1',mc)) as b:
   try:
    while True:
     if not dropped and (d/'drop').exists():dropped=True;break
     for src in select.select([a,b],[],[],.05)[0]:
      chunk=src.recv(65536)
      if not chunk:raise EOFError
      (a if src is b else b).sendall(chunk)
   except (EOFError,OSError):pass
threading.Thread(target=forward,daemon=True).start()
os.environ["PATH"]=str(bin)+":"+os.environ["PATH"];j=subprocess.Popen([str(jdk/'java'),'-Dworldspeaker.ca='+str(d/'ca.pem'),'-cp',str(jar)+':'+P('classpath').read_text(),'Reconnect.java',str(d),str(mc),str(relay.getsockname()[1])],stdout=subprocess.PIPE,stdin=subprocess.PIPE,text=True)
bundle=j.stdout.readline().strip();assert bundle.endswith('startup.json'),bundle
import shutil
peer=d/'companion';peer.mkdir()
for f in [P(bundle),P(bundle).parent/'peer.key',d/'server.pem',d/'server.key']:shutil.copyfile(f,peer/f.name)
bundle=str(peer/'startup.json')
done=threading.Event()
class Handler(http.server.BaseHTTPRequestHandler):
 def log_message(self,*a):pass
 def do_POST(self):
  b=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
  assert all(x not in str(b) for x in ['private-admin','123456789012345678','wsadmin','minecraft:the_nether','peer.key'])
  assert 'ancient sovereign of the sky' in str(b['messages'])
  seen=False
  if not (d/'inflight').exists():
   (d/'inflight').touch();until=time.monotonic()+5
   while not (d/'cancelled').exists() and time.monotonic()<until:time.sleep(.025)
   assert (d/'cancelled').exists()
  elif b['messages'][-1].get('role')=='tool':
   seen=True
   if 'Hello Zeus again' in str(b['messages']):
    result=json.loads(b['messages'][-1]['content'])['result']['content'][0]['text']
    assert json.loads(result)=={'dimension':'minecraft:the_end','asOf':'request_capture'}
    print('PASS exact request-scoped dimension, no unrelated fields',flush=True);done.set()
   else: print('PASS cancelled tool returned no dimension',flush=True)
  else: assert 'minecraft:the_end' not in str(b['messages'])
  msg=dict(role='assistant',content=('Greetings' if mode=='dialogue' else 'observed') if seen else '',**({} if seen else dict(tool_calls=[dict(id='call_probe',type='function',function=dict(name='dispatch_action',arguments=json.dumps(dict(id='worldspeaker_dimension',args={}))))])))
  v=dict(id='chatcmpl-probe',object='chat.completion.chunk',model='probe',created=1800000000,choices=[dict(index=0,delta=msg,finish_reason='stop' if seen else 'tool_calls')]);self.send_response(200);self.send_header('Content-Type','text/event-stream');self.end_headers();self.wfile.write(('data: '+json.dumps(v)+'\n\ndata: [DONE]\n\n').encode());
srv=http.server.HTTPServer(('127.0.0.1',0),Handler);threading.Thread(target=srv.serve_forever,daemon=True).start();s=socket.socket();s.bind(('127.0.0.1',0));port=s.getsockname()[1];s.close()
(d/'memory').mkdir(mode=0o700)
write(d/'openclaw.json',dict(gateway=dict(mode='local',bind='loopback',port=port,auth=dict(mode='token',token=secrets.token_hex(32)),controlUi=dict(enabled=False)),plugins=dict(allow=['worldspeaker'],load=dict(paths=[str(plug)]),entries=dict(worldspeaker=dict(enabled=True,config=dict(administration=dict(account="default",channel="123456789012345678",identity=str(d/"private-admin"),endpoint="https://127.0.0.1:1/v1/economy"))))),channels=dict(worldspeaker=dict(enabled=True,configFile=bundle,memoryDirectory=str(d/'memory'),retentionDays=1,characterCard="zeus",tlsListenAddress="127.0.0.1")),bindings=[dict(agentId='zeus',match=dict(channel='worldspeaker',accountId='default'))],agents=dict(defaults=dict(model=dict(primary='fixture/probe',fallbacks=[])),entries=dict(zeus=dict(workspace=str(d/'workspace'),tools=dict(allow=['worldspeaker_identity','worldspeaker_dimension'])))),models=dict(providers=dict(fixture=dict(api='openai-completions',baseUrl=f'http://127.0.0.1:{srv.server_port}/v1',apiKey='fixture',models=[dict(id='probe',name='probe',contextWindow=65536,maxTokens=2048,reasoning=False,input=['text'])])))))
mode="dialogue";env=dict(MODE=mode,HOME=str(d),PATH=str(gateway_bin.parent)+':/usr/bin:/bin',OPENCLAW_STATE_DIR=str(d),OPENCLAW_CONFIG_PATH=str(d/'openclaw.json'),OPENCLAW_DISABLE_BONJOUR='1',TMPDIR=str(d),WSKEY=key,WSBODY=body,WSMAC=mac)
with (d/'log').open('w') as log:
 p=subprocess.Popen([str(gateway_bin),str(root/'node_modules/openclaw/openclaw.mjs'),'gateway','run'],env=env,cwd=d,stdout=log,stderr=log,start_new_session=True)
 try:
  end=time.monotonic()+50
  while p.poll() is None and time.monotonic()<end and 'starting account' not in (d/'log').read_text():time.sleep(.2)
  if p.poll() is not None:raise Exception("gateway startup failed")
  while time.monotonic()<end and '[worldspeaker] unavailable' not in (d/'log').read_text():time.sleep(.05)
  assert '[worldspeaker] unavailable' in (d/'log').read_text(), 'gateway not ready for TLS probes'
  subprocess.run(['node','replay.mjs',str(d)],check=True,timeout=10)
  print(j.communicate('x',timeout=48)[0]);assert j.returncode==0 and done.is_set()
 finally:
  if p.poll() is None:os.killpg(p.pid,signal.SIGTERM);p.wait(timeout=15)
  if j.poll() is None:j.kill();j.wait()
