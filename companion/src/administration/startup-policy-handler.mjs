import {validateOperation} from './operation-catalogue.mjs';
import {startupPolicyOperations} from './startup-policy-owner.mjs';
export function createStartupPolicyHandlers({owner}){
  return Object.fromEntries(startupPolicyOperations.map(operation=>[operation,{
    async capture(parameters,{assertCurrent}){
      const args=validateOperation(operation,parameters).parameters;
      assertCurrent();const result=await owner.inspect(operation,args);assertCurrent();return result;
    },
    async apply(parameters,{operationId,commit,getEffectDeadline,assertCurrent}){
      const args=validateOperation(operation,parameters).parameters;
      assertCurrent();const prepared=await owner.prepare(operation,args);
      try{assertCurrent();return await commit(admit=>admit(prepared.snapshot,()=>prepared.commit(operationId,getEffectDeadline())))}
      finally{prepared.close()}
    },
    async verify(parameters,{receipt,assertCurrent}){
      const args=validateOperation(operation,parameters).parameters;
      assertCurrent();const current=await owner.inspect(operation,args);assertCurrent();
      const record=owner.lookup(receipt?.operationId);
      return {verified:receipt?.status==='verified'&&record?.state==='verified'&&record.operation===operation&&
        record.backup===receipt.backup&&
        record.nextBundleDigest===receipt.bundleDigest&&current.state.bundleDigest===receipt.bundleDigest&&
        record.protectedDigest===current.state.protectedDigest&&record.protectedFilesDigest===current.state.protectedFilesDigest,
        target:current.target,observation:{scope:'native_startup_policy_file',bundleDigest:current.state.bundleDigest,
          policy:current.state.policy,backup:receipt?.backup,fileActivated:true,minecraftAdoption:'restart_required',
          autonomousTradingAuthorityGranted:false}};
    }
  }]));
}
