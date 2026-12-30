// Fixture-only stock SDK history I/O. Messages are transcript-only plugin notices,
// never fabricated human requests, channel delivery or provider work.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,openSync,closeSync,existsSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {captureRuntimeConfigAsyncReader} from 'openclaw/plugin-sdk/runtime-config-snapshot';
import {upsertSessionEntry,getSessionEntryAsync} from 'openclaw/plugin-sdk/session-store-runtime';
import {appendAssistantMirrorMessageByIdentity,readSessionTranscriptEvents} from 'openclaw/plugin-sdk/session-transcript-runtime';
if(process.env.WS_COHERENT_FIXTURE!=='1'||process.env.OPENCLAW_STATE_DIR!=='/app/state')
  throw Error('Private offline history fixture required');
const mode=process.argv[2],config=JSON.parse(readFileSync('/app/config/openclaw.json','utf8'));
await captureRuntimeConfigAsyncReader()();
const binding=JSON.parse(readFileSync('/data/config/startup.json','utf8')).binding;
const sha=value=>createHash('sha256').update(value).digest('hex');
const namespace=sha(JSON.stringify([binding.serverId,binding.worldId,binding.characterId,binding.agentId]));
const memory='/app/memory/worldspeaker-'+namespace+'.sqlite';
const keys=[
  {kind:'discord',sessionKey:'agent:main:discord:channel:fixture-preservation'},
  {kind:'minecraft',sessionKey:'agent:main:worldspeaker:group:fixture-preservation'}
];
if(mode==='seed'){
  if(!existsSync(memory)){const fd=openSync(memory,'wx',0o600);closeSync(fd)}
  const db=new DatabaseSync(memory);
  try{
    db.exec('CREATE TABLE IF NOT EXISTS scopes (id TEXT PRIMARY KEY, epoch TEXT NOT NULL, born INTEGER NOT NULL, revoked INTEGER NOT NULL) STRICT');
    assert.equal(db.prepare('SELECT count(*) AS count FROM scopes').get().count,0);
    const player='00000000-0000-4000-8000-000000000001';
    const key=sha(JSON.stringify([binding.serverId,binding.worldId,binding.characterId,binding.agentId,player]));
    db.prepare('INSERT INTO scopes VALUES(?,?,?,0)').run(key,randomUUID(),Date.now());
  }finally{db.close()}
  for(const key of keys){
    const sessionId=randomUUID();
    await upsertSessionEntry({agentId:'main',sessionKey:key.sessionKey,
      entry:{sessionId,updatedAt:Date.now(),label:'Fixture '+key.kind+' preservation'}});
    const appended=await appendAssistantMirrorMessageByIdentity({agentId:'main',sessionKey:key.sessionKey,sessionId,config,
      text:'Fixture-only '+key.kind+' history before upgrade; not a human request.',
      idempotencyKey:'qualification-'+key.kind+'-baseline',
      deliveryMirror:{kind:'plugin-notice',pluginId:'worldspeaker',type:'history-preservation',data:{fixtureOnly:true}}});
    assert.equal(appended.ok,true);
  }
}else if(mode==='append-newer'){
  const key=keys[1],entry=await getSessionEntryAsync({agentId:'main',sessionKey:key.sessionKey,readConsistency:'latest'});
  assert.ok(entry?.sessionId);
  const appended=await appendAssistantMirrorMessageByIdentity({agentId:'main',sessionKey:key.sessionKey,sessionId:entry.sessionId,config,
    text:'Fixture-only minecraft history added under candidate; must survive rollback.',
    idempotencyKey:'qualification-minecraft-newer',
    deliveryMirror:{kind:'plugin-notice',pluginId:'worldspeaker',type:'history-preservation',data:{fixtureOnly:true}}});
  assert.equal(appended.ok,true);
}else if(mode!=='inspect')throw Error('Unsupported private history operation');
const sessions=[];
for(const key of keys){
  const entry=await getSessionEntryAsync({agentId:'main',sessionKey:key.sessionKey,readConsistency:'latest'});
  assert.ok(entry?.sessionId);
  const events=await readSessionTranscriptEvents({agentId:'main',sessionKey:key.sessionKey,sessionId:entry.sessionId,config});
  const text=JSON.stringify(events);
  assert.ok(text.includes('Fixture-only '+key.kind+' history before upgrade'));
  assert.ok(!text.includes('Fixture-only '+(key.kind==='discord'?'minecraft':'discord')+' history'));
  sessions.push({kind:key.kind,sessionKey:key.sessionKey,sessionId:entry.sessionId,
    eventCount:events.length,eventsDigest:sha(text),
    baselineCount:(text.match(new RegExp('Fixture-only '+key.kind+' history before upgrade','g'))??[]).length,
    newerCount:(text.match(/history added under candidate/g)??[]).length});
}
const db=new DatabaseSync(memory,{readOnly:true});
let rows;
try{rows=db.prepare('SELECT id,epoch,born,revoked FROM scopes ORDER BY id').all()}finally{db.close()}
assert.equal(rows.length,1);assert.equal(rows[0].revoked,0);
const result={sessions,memoryDigest:sha(JSON.stringify(rows)),memoryRows:rows.length};
writeFileSync('/authority/history-'+mode+'.json',JSON.stringify(result,null,2)+'\n',{mode:0o600});
process.stdout.write(JSON.stringify(result)+'\n',()=>process.exit(0));
