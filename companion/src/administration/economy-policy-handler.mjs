import {validateOperation} from './operation-catalogue.mjs';
const operation='economy.prohibition.set';

/** No command strings, caller paths, selection activation or trading control. */
export function createEconomyPolicyHandlers({owner}){
  if(!owner||!['inspect','prepare','lookup'].every(name=>typeof owner[name]==='function'))
    throw Error('Typed economy owner required');
  return {[operation]:{
    async capture(parameters,{assertCurrent}){
      const {parameters:args}=validateOperation(operation,parameters);
      assertCurrent();const current=await owner.inspect(args);assertCurrent();return current;
    },
    async apply(parameters,{commit,operationId,getEffectDeadline,assertCurrent}){
      const {parameters:args}=validateOperation(operation,parameters);
      assertCurrent();const prepared=await owner.prepare(args);
      try{
        assertCurrent();
        return await commit(admit=>admit(prepared.snapshot,()=>prepared.commit(operationId,getEffectDeadline())));
      }finally{prepared.close()}
    },
    async verify(parameters,{receipt,assertCurrent}){
      const {parameters:args}=validateOperation(operation,parameters);
      assertCurrent();const current=await owner.inspect(args);assertCurrent();
      const record=owner.lookup(receipt?.operationId);
      const verified=receipt?.status==='verified'&&record?.state==='verified'&&
        record.argumentsDigest===receipt.argumentsDigest&&record.nextPolicyDigest===receipt.policyDigest&&
        current.state.policyDigest===receipt.policyDigest;
      return {verified:!!verified,target:current.target,observation:{
        scope:'operator_exchange_policy_file',policyDigest:current.state.policyDigest,
        ownedRule:current.state.ownedRule,unchanged:receipt?.unchanged===true,
        minecraftAdoption:'unconfirmed',tradingModeChanged:false}};
    }
  }};
}
