import {bindExecutionApprover} from './execution-admission.mjs';
import {invokeExecutionAdmission} from './client.mjs';
import {validateOperation} from './operation-catalogue.mjs';
import {confirmationTextMatches} from './conversation-selection.mjs';
import {receiptExecutionRecord} from './execution-receipt.mjs';

/** Trusted source handoff, never model arguments or a registered execution tool. */
export function bindReceiptExecutionApprover({context,binding,events,getDiscord,result}){
  const record=receiptExecutionRecord(result),native=events.resolve(context);
  const confirmed=validateOperation(record.operation,record.parameters.arguments).requiresConfirmation;
  if(confirmed&&!confirmationTextMatches(native.text,'operation',record.id))
    throw Error('Native confirmation text does not match the receipt');
  // Selection is already pinned by the complete backend snapshot and receipt.
  // This is receipt-derived consent, not a reconstructed pending-record list.
  const nativeEvent=confirmed?Object.freeze({...native,confirmationFor:record.id,confirmationNamespace:'operation'}):native;
  return bindExecutionApprover({context,binding,nativeEvent,getDiscord,record});
}

export async function executeConversationResult(config,{enabled=false,context,binding,events,getDiscord,result,
  signal,invoke=invokeExecutionAdmission}){
  if(enabled!==true)throw Error('Receipt-bound execution disabled');
  const approver=bindReceiptExecutionApprover({context,binding,events,getDiscord,result});
  return invoke(config,{approver,signal});
}
