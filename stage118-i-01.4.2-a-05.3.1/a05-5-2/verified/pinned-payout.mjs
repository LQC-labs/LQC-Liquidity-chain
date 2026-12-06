import {prepareApproval,approvalCall} from './payout-epoch.mjs';
const addr=x=>{if(typeof x!=='string'||!/^0x[0-9a-f]{40}$/i.test(x)||/^0x0{40}$/i.test(x))throw Error('address');return x.toLowerCase()};
const hash=x=>{if(typeof x!=='string'||!/^0x[0-9a-f]{64}$/i.test(x)||/^0x0{64}$/i.test(x))throw Error('hash');return x.toLowerCase()};
const qty=x=>{if(typeof x!=='string'||!/^0x(?:0|[1-9a-f][0-9a-f]*)$/i.test(x))throw Error('quantity');return BigInt(x)};
// codec is a trusted ABI adapter: encodeRead, decodeRead, encodeApproval.
// expectedRuntime is the full reviewed runtime bytecode, not a proxy implementation.
export async function preparePinnedApproval({rpc,codec,policy,request,plan}) {
 const vault=addr(policy.vault), approver=addr(policy.approver);
 if(typeof policy.chainId!=='bigint'||policy.chainId<=0n||!/^0x(?:[0-9a-f]{2})+$/i.test(policy.expectedRuntime))throw Error('policy');
 const chain=async()=>{if(qty(await rpc('eth_chainId',[]))!==policy.chainId)throw Error('chain changed')};
 await chain();
 const b=await rpc('eth_getBlockByNumber',['finalized',false]);
 const blockHash=hash(b?.hash), number=qty(b.number), timestamp=qty(b.timestamp);
 const pin=Object.freeze({blockHash,requireCanonical:true});
 const code=await rpc('eth_getCode',[vault,pin]);
 if(typeof code!=='string'||code.toLowerCase()!==policy.expectedRuntime.toLowerCase())throw Error('runtime mismatch');
 const read=async(name,args=[])=>codec.decodeRead(name,await rpc('eth_call',[{to:vault,data:codec.encodeRead(name,args)},pin]));
 if(addr(await read('approver'))!==approver)throw Error('approver mismatch');
 const reward=await read('rewards',[request.id]);
 const s={chainId:policy.chainId,vault,timestamp,rewardId:request.id,asset:reward.asset,recipient:reward.recipient,amount:reward.amount,paid:reward.paid,
 epoch:await read('payoutEpoch'),approvalEpoch:await read('payoutApprovalEpoch',[request.id]),approval:await read('payoutApproval',[request.id]),
 nonce:await read('payoutNonce',[request.recipient]),authenticated:await read('checkRevenueAuthentication'),enabled:await read('paymentsEnabled')};
 const fresh=prepareApproval(request,s);
 if(plan && (Object.keys(fresh.request).some(k=>fresh.request[k]!==plan.request[k])))throw Error('plan request changed');
 const selected=plan??fresh;
 const call=approvalCall(selected,s);
 const tx={from:approver,to:vault,data:codec.encodeApproval(call)};
 if(!/^0x(?:[0-9a-f]{2})+$/i.test(tx.data))throw Error('calldata');
 if(await rpc('eth_call',[tx,pin])!=='0x')throw Error('unexpected simulation result');
 const again=await rpc('eth_getBlockByNumber',[b.number,false]);
 if(hash(again?.hash)!==blockHash||qty(again.number)!==number)throw Error('canonical block changed');
 await chain();
 return Object.freeze({blockHash,number,plan:selected,transaction:Object.freeze(tx),status:'SIMULATED_ONLY'});
}
