import {isDeepStrictEqual} from 'node:util';
const hex=(x,n)=>{if(typeof x!=='string'||!new RegExp(`^0x[0-9a-f]{${n}}$`,'i').test(x))throw Error('invalid hex');return x.toLowerCase()};
const qty=x=>{if(typeof x!=='string'||!/^0x(?:0|[1-9a-f][0-9a-f]*)$/i.test(x))throw Error('invalid quantity');return BigInt(x)};
const data=x=>{if(typeof x!=='string'||!/^0x(?:[0-9a-f]{2})+$/i.test(x))throw Error('invalid calldata');return x.toLowerCase()};
const block=b=>({hash:hex(b?.hash,64),number:qty(b?.number),timestamp:qty(b?.timestamp)});
// Trusted operator supplies the original handoff and independently recorded tx hash.
// Read-only evidence: never releases a reservation, signs, or sends a transaction.
export async function reviewReceipt({primary,secondary,chainId,transaction,txHash,timeoutMs=5000,maxAgeSeconds=120}){
 if(!primary?.id||!secondary?.id||primary.id===secondary.id||typeof primary.rpc!=='function'||typeof secondary.rpc!=='function'||primary.rpc===secondary.rpc)throw Error('distinct RPC required');
 if(typeof chainId!=='bigint'||chainId<=0n||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000||!Number.isSafeInteger(maxAgeSeconds)||maxAgeSeconds<1)throw Error('policy');
 const hash=hex(txHash,64),expected={from:hex(transaction.from,40),to:hex(transaction.to,40),input:data(transaction.data)};
 if(/^0x0+$/.test(hash))throw Error('zero hash');
 const read=async(method,params,normalize)=>{let timer;try{const values=await Promise.race([Promise.all([primary,secondary].map(async p=>normalize(await p.rpc(method,structuredClone(params))))),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('RPC timeout')),timeoutMs)})]);if(!isDeepStrictEqual(...values))throw Error('RPC disagreement: '+method);return values[0]}finally{clearTimeout(timer)}};
 const checkChain=async()=>{if(await read('eth_chainId',[],qty)!==chainId)throw Error('chain mismatch')};
 await checkChain();
 const tx=await read('eth_getTransactionByHash',[hash],t=>t===null?null:{hash:hex(t.hash,64),from:hex(t.from,40),to:hex(t.to,40),input:data(t.input),value:qty(t.value),blockHash:t.blockHash===null?null:hex(t.blockHash,64),blockNumber:t.blockNumber===null?null:qty(t.blockNumber),index:t.transactionIndex===null?null:qty(t.transactionIndex)});
 if(tx&&(tx.hash!==hash||tx.from!==expected.from||tx.to!==expected.to||tx.input!==expected.input||tx.value!==0n))throw Error('transaction mismatch');
 const r=await read('eth_getTransactionReceipt',[hash],r=>r===null?null:{hash:hex(r.transactionHash,64),from:hex(r.from,40),to:hex(r.to,40),blockHash:hex(r.blockHash,64),number:qty(r.blockNumber),index:qty(r.transactionIndex),status:qty(r.status)});
 if(!r){await checkChain();return {status:'UNRESOLVED',retryAllowed:false}}
 if(!tx||r.hash!==hash||r.from!==expected.from||r.to!==expected.to||r.blockHash!==tx.blockHash||r.number!==tx.blockNumber||r.index!==tx.index||![0n,1n].includes(r.status))throw Error('receipt mismatch');
 const final=await read('eth_getBlockByNumber',['finalized',false],block);
 const now=BigInt(Math.floor(Date.now()/1000));if(final.timestamp>now||now-final.timestamp>BigInt(maxAgeSeconds))throw Error('finalized head freshness');
 if(r.number>final.number){await checkChain();return {status:'UNFINALIZED',retryAllowed:false}}
 const canonical=await read('eth_getBlockByNumber',['0x'+r.number.toString(16),false],block);
 if(canonical.hash!==r.blockHash||canonical.number!==r.number||canonical.timestamp>final.timestamp||(r.number===final.number&&canonical.hash!==final.hash))throw Error('noncanonical receipt');
 const again=await read('eth_getBlockByNumber',['finalized',false],block);if(!isDeepStrictEqual(final,again))throw Error('finalized head changed');
 await checkChain();return Object.freeze({status:r.status===1n?'FINALIZED_SUCCESS':'FINALIZED_REVERT',txHash:hash,blockHash:r.blockHash,blockNumber:r.number,retryAllowed:false});
}
