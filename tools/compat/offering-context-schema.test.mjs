import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createDialogueSchemaValidator} from './dialogue-schema-validator.mjs';
const read=name=>JSON.parse(readFileSync(new URL('../../compatibility/'+name,import.meta.url),'utf8'));
const schema=read('dialogue-v5.schema.json'),meta=read('dialogue-v5-meta-schema.json');
const request=read('dialogue-v5-fixtures.json').request;
const offering=read('offering-observation-v1-fixture.json');
test('formal offering schema agrees with runtime scope, size and non-authority checks',()=>{
 const validate=createDialogueSchemaValidator(schema,meta);
 assert.equal(validate({...request,offering}),true,JSON.stringify(validate.errors));
 for(const patch of [{playerId:'00000000-0000-4000-8000-000000000006'},{dimension:'minecraft:the_end'},
   {consent:true},{inventory:[]},{prices:{}},{items:[]},
   {items:Array.from({length:54},(_,i)=>({id:'minecraft:'+('x'.repeat(80))+i,count:'1',modified:false}))}]){
  assert.equal(validate({...request,offering:{...offering,...patch}}),false,JSON.stringify(patch));
 }
 const duplicate=structuredClone(offering);duplicate.items.push({...duplicate.items[0],count:'1'});
 assert.equal(validate({...request,offering:duplicate}),false);
 const draft=offering.review.draft;
 const message={...read('dialogue-v5-fixtures.json').message,draft};
 assert.equal(validate(message),true,JSON.stringify(validate.errors));
 assert.equal(validate({...message,draft:{...draft,consent:true}}),false);
});
test('offering schemas cannot silently omit their required semantic vocabulary',()=>{
 const missingSchema=structuredClone(schema);delete missingSchema.$defs.request.worldspeakerOfferingContext;
 assert.throws(()=>createDialogueSchemaValidator(missingSchema,meta),/offering context/);
 const missingMeta=structuredClone(meta);delete missingMeta.allOf[1].properties.worldspeakerOfferingContext;
 assert.throws(()=>createDialogueSchemaValidator(schema,missingMeta),/offering context/);
});
