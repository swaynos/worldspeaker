import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {frameReader} from '../../companion/src/administration/admission-wire.mjs';
import {effectDeadline} from '../../companion/src/administration/effect-deadline.mjs';

test('admission framing preserves Unicode split across transport chunks',async()=>{
  const stream=new PassThrough(),reader=frameReader(stream);
  const frame=Buffer.from(JSON.stringify({reason:'Zeus ⚡'})+'\n');
  const position=frame.indexOf(Buffer.from('⚡'));
  stream.write(frame.subarray(0,position+1));stream.write(frame.subarray(position+1));stream.end();
  assert.deepEqual(await reader.read(),{reason:'Zeus ⚡'});reader.close();
});
test('framing limits and cancellation refuse incomplete or excessive requests',async()=>{
  const stream=new PassThrough(),reader=frameReader(stream,{maxBytes:16});
  const rejected=assert.rejects(reader.read(),/channel unavailable/);
  stream.write(Buffer.from('x'.repeat(17)));await rejected;reader.close();
  const idle=new PassThrough(),idleReader=frameReader(idle),controller=new AbortController();
  const cancelled=assert.rejects(idleReader.read(controller.signal),/cancelled/);
  controller.abort();await cancelled;idleReader.close();idle.destroy();
});
test('final transport deadlines cannot renew or extend a remote authorization',t=>{
  t.mock.method(Date,'now',()=>10000);
  assert.equal(effectDeadline(()=>10500),10500);
  assert.equal(effectDeadline(),11000,'local synchronous handlers receive a bounded local deadline');
  for(const deadline of [9999,10000,12001,Infinity,'10500'])
    assert.throws(()=>effectDeadline(()=>deadline),/deadline unavailable/);
});
