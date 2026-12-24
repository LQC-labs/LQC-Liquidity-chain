// SPDX-License-Identifier: MIT
import {Interface,Transaction,keccak256,verifyMessage,getAddress,toQuantity} from '../../dex/node_modules/ethers/lib.esm/index.js';
import {requestWitnessBundle,verifyWitnessBundle} from '../a06-6-1/witness-client.mjs';
import {recoveryAnchor,searchFinalizedTransaction} from '../../lqc-system-e2e-32-stage114-c/app/transaction-recovery.mjs';

const batchAbi=new Interface([
  'function approveAtEpoch(address,uint256,((bytes32 id,address asset,address recipient,uint256 amount,uint256 nonce,uint64 deadline) payout,bytes32 digest)[])',
]);
const vaultAbi=new Interface(['function payoutEpoch() view returns (uint256)','function payoutApproval(bytes32) view returns (bytes32)']);
const chainId=31337;
const pending=new Set(['SIGNED_PENDING','CONFLICT_PENDING']);
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const canonical=value=>JSON.stringify(value,(_key,item)=>typeof item==='bigint'?item.toString():item);

export function createLocalFinanceSigner({sdk,store,lease,rpc,witness,policy,witnessEndpoints,wallet,
  vault,batch,batchRuntimeHash,recoveryAuthorities}) {
  vault=getAddress(vault);
  batch=getAddress(batch);
  const operator=getAddress(wallet.address);
  const reviewers=new Set(recoveryAuthorities.map(address=>getAddress(address)));
  if(reviewers.size!==2||reviewers.has(operator)||rpc===witness||sdk.reviewOnly)
    throw Error('Independent recovery approval and writable SDK required');
  async function paired(method,params) {
    const [a,b]=await Promise.all([rpc(method,params),witness(method,params)]);
    if(canonical(a)!==canonical(b))throw Error('Finance RPC disagreement');
    return a;
  }
  const readVault=async (name,args,block)=>{
    const data=vaultAbi.encodeFunctionData(name,args);
    return vaultAbi.decodeFunctionResult(name,await paired('eth_call',[{to:vault,data},block]))[0];
  };
  async function replacementEvidence(row,found) {
    const receipt=found.receipt;
    const body=await paired('eth_getBlockByNumber',[receipt.blockNumber,true]);
    const candidate=body.transactions[Number(BigInt(receipt.transactionIndex))];
    if(!same(body.hash,receipt.blockHash)||!same(candidate?.hash,found.hash)||
       !same(candidate.from,row.tx.from)||BigInt(candidate.nonce)!==BigInt(row.tx.nonce)||
       (candidate.chainId!=null&&BigInt(candidate.chainId)!==BigInt(row.chainId))||
       same(candidate.hash,row.hash))throw Error('Finance replacement identity mismatch');
    const differences=[];
    if(!same(candidate.to,row.tx.to))differences.push('TO');
    if(!same(candidate.input,row.tx.data))differences.push('CALLDATA');
    if(BigInt(candidate.value)!==BigInt(row.tx.value))differences.push('VALUE');
    if(!differences.length)throw Error('Finance replacement matches request');
    return {chainId:row.chainId,from:row.tx.from,nonce:row.tx.nonce,
      originalHash:row.hash,replacementHash:found.hash,original:row.tx,
      replacement:{to:candidate.to,data:candidate.input,value:candidate.value},
      reason:same(candidate.to,row.tx.from)&&candidate.input==='0x'&&BigInt(candidate.value)===0n?'CANCELLATION':'DIFFERENT_REQUEST',
      differences,execution:receipt.status,blockNumber:receipt.blockNumber,blockHash:receipt.blockHash,
      transactionIndex:receipt.transactionIndex};
  }
  const currentRow=(state,batchId)=>state.financeTransactions?.get(batchId);
  const conflictMessage=(batchId,row,evidence)=>canonical(['LQC Finance conflict v1',policy.scope,batchId,
    row.generation,row.checkpoint,lease.token,evidence]);
  return Object.freeze({
    async sign({batchId,unsigned}) {
      const tx=Object.freeze({...unsigned});
      store.assertLease(lease);
      if(tx.chainId!==chainId||!same(tx.to,batch)||!same(tx.from,operator)||BigInt(tx.value)!==0n||
         keccak256(tx.data)!==batchId)throw Error('Finance intent mismatch');
      const [expectedVault,epoch,items]=batchAbi.decodeFunctionData('approveAtEpoch',tx.data);
      if(expectedVault!==vault||!items.length||items.length>26)throw Error('Wrong Vault or batch');
      const plans=await Promise.all(items.map(({payout})=>sdk.prepareApproval({id:payout.id,deadline:payout.deadline})));
      if(plans.some((plan,index)=>plan.digest!==items[index].digest||plan.epoch!==epoch||
          !same(plan.unsigned.from,batch)||!same(plan.unsigned.to,vault)))throw Error('Finance approval changed');
      const anchor=await recoveryAnchor(paired,chainId);
      const at={blockHash:anchor.hash,requireCanonical:true};
      const [block,code,actualEpoch,nonce,latestNonce,gas,gasPrice]=await Promise.all([
        paired('eth_getBlockByNumber',[anchor.number,false]),paired('eth_getCode',[batch,at]),
        readVault('payoutEpoch',[],at),paired('eth_getTransactionCount',[operator,'pending']),
        paired('eth_getTransactionCount',[operator,at]),paired('eth_estimateGas',[{from:operator,to:batch,data:tx.data,value:'0x0'},at]),
        paired('eth_gasPrice',[]),
      ]);
      const deadline=items.reduce((min,{payout})=>payout.deadline<min?payout.deadline:min,items[0].payout.deadline);
      if(!same(block.hash,anchor.hash)||!same(keccak256(code),batchRuntimeHash)||epoch!==actualEpoch||
          BigInt(nonce)!==BigInt(latestNonce)||BigInt(block.timestamp)>=deadline)
        throw Error('Finance signing conditions changed');
      await paired('eth_call',[{from:operator,to:batch,data:tx.data,value:'0x0'},at]);
      const bundle=await requestWitnessBundle(witnessEndpoints);
      return store.mutate(lease,'finance-sign',(state,{consume})=>{
        const observed=verifyWitnessBundle(policy,bundle);
        if(observed.version!==lease.version||observed.sha256!==lease.checkpoint||
           BigInt(Math.floor(Date.now()/1000))>=deadline)throw Error('Finance checkpoint or deadline changed');
        state.financeTransactions??=new Map();
        if(currentRow(state,batchId)||[...state.financeTransactions.values()].some(row=>pending.has(row.status)))
          throw Error('Unresolved Finance approval or duplicate signing');
        for(const {payout,digest} of items){
          const approval=state.spaceApprovalRequests?.get(`${chainId}:${vault.toLowerCase()}:${payout.id.toLowerCase()}`);
          if(approval?.batchId!==batchId||approval.digest!==digest||approval.generation!==lease.generation||
             approval.checkpoint!==lease.checkpoint||!same(approval.account,operator)||BigInt(approval.epoch)!==epoch)
            throw Error('Finance approval journal mismatch');
        }
        consume('finance-signed-batch',batchId);
        consume('finance-witness-challenge',bundle.nonce);
        const signed=Transaction.from({type:0,chainId,to:batch,data:tx.data,value:0n,nonce:Number(BigInt(nonce)),
          gasLimit:BigInt(gas),gasPrice:BigInt(gasPrice)});
        signed.signature=wallet.signingKey.sign(signed.unsignedHash);
        state.financeTransactions.set(batchId,{status:'SIGNED_PENDING',hash:signed.hash,anchor,chainId,
          generation:lease.generation,checkpoint:lease.checkpoint,
          tx:{from:operator,to:batch,data:tx.data,value:'0x0',nonce}});
        return {hash:signed.hash,raw:signed.serialized};
      });
    },
    async reconcile(batchId,signatures) {
      store.assertLease(lease);
      const row=currentRow(store.load().state,batchId);
      if(!row)throw Error('Unknown Finance transaction');
      if(!pending.has(row.status))return {status:row.status};
      // A conflict must be re-observed from the original scan position before it is closed.
      const found=await searchFinalizedTransaction(paired,row);
      if(found.status==='REPLACED'){
        const evidence=await replacementEvidence(row,found);
        const message=conflictMessage(batchId,row,evidence);
        if(signatures){
          if(!Array.isArray(signatures)||signatures.length!==2||
             new Set(signatures.map(signature=>verifyMessage(message,signature))).size!==2||
             !signatures.every(signature=>reviewers.has(verifyMessage(message,signature))))
            throw Error('Two Finance conflict approvals required');
        }
        return store.mutate(lease,'finance-reconcile',(state,{consume})=>{
          const current=currentRow(state,batchId);
          if(!pending.has(current.status))return {status:current.status};
          if(current.conflict&&canonical(current.conflict)!==canonical(evidence))
            throw Error('Finance conflict evidence changed');
          current.conflict=evidence;
          current.status=signatures?'CONFLICT_CLOSED':'CONFLICT_PENDING';
          if(signatures){
            consume('finance-conflict',batchId);
            current.confirmation={message,signatures,confirmedAt:new Date().toISOString()};
          }
          return {status:current.status,message};
        });
      }
      if(row.status==='CONFLICT_PENDING')throw Error('Previously observed Finance conflict changed');
      if(found.status==='FOUND'){
        if(found.receipt.status==='0x1'){
          const [,,items]=batchAbi.decodeFunctionData('approveAtEpoch',row.tx.data);
          const at={blockHash:found.receipt.blockHash,requireCanonical:true};
          const approvals=await Promise.all(items.map(({payout})=>readVault('payoutApproval',[payout.id],at)));
          if(approvals.some((digest,index)=>digest!==items[index].digest))throw Error('Finance approval ledger mismatch');
        }
        return store.mutate(lease,'finance-reconcile',(state,{consume})=>{
          const current=currentRow(state,batchId);
          if(current.status!=='SIGNED_PENDING')return {status:current.status};
          consume('finance-receipt',found.hash);
          current.status=found.receipt.status==='0x1'?'FINALIZED_APPROVAL':'FINALIZED_REVERT';
          current.receipt={hash:found.hash,blockHash:found.receipt.blockHash,number:toQuantity(BigInt(found.receipt.blockNumber))};
          return {status:current.status};
        });
      }
      if(found.checkpoint)store.mutate(lease,'finance-reconcile',state=>{
        const current=currentRow(state,batchId);
        if(current.status==='SIGNED_PENDING'&&(!current.recoveryScan||
            BigInt(found.checkpoint.number)>BigInt(current.recoveryScan.number)))current.recoveryScan=found.checkpoint;
      });
      return {status:found.status};
    },
  });
}
