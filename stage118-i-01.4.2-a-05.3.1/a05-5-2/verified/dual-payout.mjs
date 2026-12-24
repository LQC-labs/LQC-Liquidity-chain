import {preparePinnedApproval} from './pinned-payout.mjs';
import {isDeepStrictEqual} from 'node:util';
import {performance} from 'node:perf_hooks';
const quantity=x=>{if(typeof x!=='string'||!/^0x(?:0|[1-9a-f][0-9a-f]*)$/i.test(x))throw Error('invalid quantity');return BigInt(x)};
const allowed=new Set(['eth_chainId','eth_getBlockByNumber','eth_getCode','eth_call']);
function comparable(method,value){
 if(method==='eth_getBlockByNumber')return {hash:value?.hash?.toLowerCase(),number:quantity(value?.number),timestamp:quantity(value?.timestamp)};
 if(typeof value!=='string'||!/^0x[0-9a-f]*$/i.test(value))throw Error('invalid RPC response');
 return value.toLowerCase();
}
export async function prepareDualApproval({primary,secondary,codec,policy,request,plan,limits}){
 if(typeof primary?.rpc!=='function'||typeof secondary?.rpc!=='function'||primary.rpc===secondary.rpc||typeof primary.id!=='string'||typeof secondary.id!=='string'||!primary.id.trim()||!secondary.id.trim()||primary.id===secondary.id)throw Error('distinct RPC required');
 const {maxAgeSeconds,maxFutureSeconds,timeoutMs,maxTotalMs}=limits??{};
 if(![maxAgeSeconds,maxFutureSeconds,timeoutMs,maxTotalMs].every(Number.isSafeInteger)||maxAgeSeconds<=0||maxFutureSeconds<0||timeoutMs<=0||maxTotalMs<timeoutMs||maxTotalMs>120000)throw Error('invalid limits');
 const start=performance.now();let finalized;
 const timeCheck=b=>{const now=BigInt(Math.floor(Date.now()/1000));if(b.timestamp>now+BigInt(maxFutureSeconds)||now-b.timestamp>BigInt(maxAgeSeconds))throw Error('block freshness')};
 const rpc=async(method,params)=>{
  if(!allowed.has(method))throw Error('read only');
  const remaining=maxTotalMs-(performance.now()-start);if(remaining<=0)throw Error('total timeout');
  let timer;try{
   const [a,b]=await Promise.race([Promise.all([primary.rpc(method,structuredClone(params)),secondary.rpc(method,structuredClone(params))]),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('RPC timeout')),Math.min(timeoutMs,remaining))})]);
   const x=comparable(method,a),y=comparable(method,b);if(!isDeepStrictEqual(x,y))throw Error('RPC disagreement: '+method);
   if(method==='eth_getBlockByNumber'&&params[0]==='finalized'){timeCheck(x);if(finalized&&!isDeepStrictEqual(finalized,x))throw Error('finalized head changed');finalized=x;}
   return a;
  }finally{clearTimeout(timer)}
 };
 const result=await preparePinnedApproval({rpc,codec,policy,request,plan});
 await rpc('eth_getBlockByNumber',['finalized',false]);
 await rpc('eth_chainId',[]).then(x=>{if(quantity(x)!==policy.chainId)throw Error('chain changed')});
 timeCheck(finalized);if(performance.now()-start>maxTotalMs)throw Error('total timeout');
 if(request.deadline<=BigInt(Math.floor(Date.now()/1000)))throw Error('expired at local clock');
 return Object.freeze({...result,status:'DUAL_SIMULATED_ONLY'});
}
// For pre-submit use: re-run full verification against the original plan, never send here.
export async function revalidateDualApproval(input,previous){
 if(previous?.status!=='DUAL_SIMULATED_ONLY')throw Error('previous verification required');
 const next=await prepareDualApproval({...input,plan:previous.plan});
 if(!isDeepStrictEqual(next.transaction,previous.transaction))throw Error('transaction changed');
 return next;
}
