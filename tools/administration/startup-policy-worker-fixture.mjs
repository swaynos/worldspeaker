import {basename} from 'node:path';
import {realpathSync} from 'node:fs';
import {startupFixture,playerA} from './startup-policy-fixture.mjs';
const root=realpathSync(process.argv[2]);
if(!basename(root).startsWith('startup-policy-qualification-'))throw Error('Private policy fixture required');
const f=await startupFixture(root,{initialize:false,killAfterEffect:true,eventStart:'423456789012899000'});
await f.change('worldspeaker.conversation.set',{mode:'listed',players:[playerA]});
throw Error('Child fault injection failed');
