import test from 'node:test';
import assert from 'node:assert/strict';
import {administrationContextDiagnostic} from '../../companion/src/administration/context-diagnostic.mjs';

test('construction diagnostic reveals only matches and field availability, not identity or secrets',()=>{
  const ctx={agentId:'zeus',agentAccountId:'default',messageChannel:'discord',nativeChannelId:'channel',
    requesterSenderId:'PRIVATE_SENDER',runId:'PRIVATE_RUN',sessionId:'PRIVATE_SESSION',
    inputProvenance:{kind:'external_user'},assertInvocationCurrent(){throw Error('must not invoke')},
    token:'PRIVATE_TOKEN',message:'PRIVATE_TEXT'};
  const result=administrationContextDiagnostic(ctx,{agent:'zeus',account:'default',channel:'channel'},2);
  assert.equal(result.channelMatches,true);
  assert.equal(result.invocationGuard,true);
  assert.equal(result.externalUser,true);
  assert.equal(result.toolCount,2);
  assert.equal(JSON.stringify(result).includes('PRIVATE'),false);
  assert.ok(Object.values(result).every(value=>typeof value==='boolean'||typeof value==='number'||value==='WS-ADMIN-CONTEXT-v1'));
});

test('missing construction metadata is reported without granting or invoking authority',()=>{
  const result=administrationContextDiagnostic(undefined,{},0);
  assert.equal(result.senderPresent,false);
  assert.equal(result.externalUser,false);
  assert.equal(result.invocationGuard,false);
  assert.equal(result.toolCount,0);
});
