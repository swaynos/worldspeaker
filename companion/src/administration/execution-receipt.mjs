import {validateOperation} from './operation-catalogue.mjs';
import {executionBinding} from './admission-binding.mjs';

/** Pure validation of a coordinator result; not a human permission grant. */
export function receiptExecutionRecord(result,{maintenance=false}={}){
  if(result?.status!=='recorded'||result.namespace!=='operation'||result.executionEnabled!==false||
      !['propose','confirm'].includes(result.action)||!result.record)throw Error('Executable conversation receipt unavailable');
  const record=result.record,plan=validateOperation(record.operation,record.parameters?.arguments);
  executionBinding(record);
  if(result.action!==(plan.requiresConfirmation?'confirm':'propose')||
      record.state!==(plan.requiresConfirmation?'confirmed':'requested'))
    throw Error('Conversation receipt is not execution-ready');
  const policy=record.parameters?.precondition?.state?.maintenance;
  if(maintenance?(policy?.mode!=='service_owned_job'||policy.maxQueueMillis!==300000):policy!==undefined)
    throw Error('Operation requires its service-owned maintenance route');
  return record;
}
