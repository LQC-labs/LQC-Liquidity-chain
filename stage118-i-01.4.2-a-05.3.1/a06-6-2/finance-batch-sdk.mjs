// SPDX-License-Identifier: MIT
import {Interface,getAddress,keccak256} from '../../dex/node_modules/ethers/lib.esm/index.js';

const batchAbi=new Interface([
  'function approveAtEpoch(address expectedVault,uint256 epoch,((bytes32 id,address asset,address recipient,uint256 amount,uint256 nonce,uint64 deadline) payout,bytes32 digest)[] items)',
  'function operator() view returns (address)',
]);
const chainId=31337;

// Local rehearsal only. The caller supplies the A-06.6.1 payout SDK and fenced SQLite handle.
export async function prepareLocalFinanceBatch({
  sdk,store,lease,rpc,vault,batch,operator,batchRuntimeHash,epoch,requests,
}) {
  if(sdk.reviewOnly)throw Error('Restored journal is review-only');
  if(!Array.isArray(requests)||requests.length<1||requests.length>26)throw Error('Invalid Finance batch size');
  store.assertLease(lease);
  vault=getAddress(vault);
  batch=getAddress(batch);
  operator=getAddress(operator);
  epoch=BigInt(epoch);
  if (!lease || typeof rpc!=='function' || await rpc('eth_chainId',[])!=='0x7a69') {
    throw Error('Local Finance batch required');
  }
  const ids=new Set();
  for(const {id} of requests){
    if(!/^0x[0-9a-fA-F]{64}$/.test(id)||ids.has(id.toLowerCase()))throw Error('Invalid or duplicate reward ID');
    ids.add(id.toLowerCase());
  }
  const plans=await Promise.all(requests.map(async ({id,deadline,digest})=>{
    const plan=await sdk.prepareApproval({id,deadline});
    if(plan.digest!==digest||plan.epoch!==epoch||plan.unsigned.chainId!==chainId||
       plan.unsigned.to!==vault||plan.unsigned.from!==batch)throw Error('Finance batch approval changed');
    return plan;
  }));
  plans.sort((a,b)=>a.request.id.toLowerCase()<b.request.id.toLowerCase()?-1:1);
  const anchor=plans[0].block;
  if(plans.some(plan=>plan.block.hash!==anchor.hash))throw Error('Finance batch anchor changed');
  const selector={blockHash:anchor.hash,requireCanonical:true};
  const code=await rpc('eth_getCode',[batch,selector]);
  if(code==='0x'||keccak256(code)!==batchRuntimeHash)throw Error('Wrong Finance batch runtime');
  const result=await rpc('eth_call',[{to:batch,data:batchAbi.encodeFunctionData('operator')},selector]);
  if(batchAbi.decodeFunctionResult('operator',result)[0]!==operator)throw Error('Wrong Finance batch operator');
  const data=batchAbi.encodeFunctionData('approveAtEpoch',[vault,epoch,plans.map(plan=>[plan.request,plan.digest])]);
  const unsigned={from:operator,to:batch,value:'0x0',data};
  await rpc('eth_call',[unsigned,selector]);
  const batchId=keccak256(data);
  store.mutate(lease,'approval-request',(state,{consume})=>{
    state.spaceApprovalRequests??=new Map();
    for(const plan of plans){
      const key=`${chainId}:${vault.toLowerCase()}:${plan.request.id.toLowerCase()}`;
      if(state.spaceApprovalRequests.has(key))throw Error('Reward approval already recorded');
      consume('approval-digest',plan.digest);
      state.spaceApprovalRequests.set(key,{
        generation:lease.generation,checkpoint:lease.checkpoint,epoch:String(epoch),
        digest:plan.digest,deadline:String(plan.request.deadline),anchor,account:operator,batchId,
      });
    }
    consume('finance-batch',batchId);
  });
  return {batchId,epoch,anchor,unsigned:{...unsigned,chainId}};
}
