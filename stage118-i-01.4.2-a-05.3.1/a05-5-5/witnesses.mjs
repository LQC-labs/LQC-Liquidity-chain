// SPDX-License-Identifier: MIT
import {toQuantity} from '../../dex/node_modules/ethers/lib.esm/index.js';

export function pairedRpc(primary, witness) {
  return async (method,params=[])=>{
    const [a,b]=await Promise.all([primary(method,params),witness(method,params)]);
    if (JSON.stringify(a)!==JSON.stringify(b)) throw Error('RPC disagreement: '+method);
    return a;
  };
}

export function localWitness(endpoint) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint)) throw Error('Local witness endpoint required');
  return async (method,params=[])=>{
    if (!['eth_chainId','eth_getBlockByNumber','eth_call','eth_getCode',
      'eth_getTransactionCount','eth_getTransactionReceipt','eth_getTransactionByHash'].includes(method)) throw Error('Read-only RPC');
    const response=await fetch(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(1500),
      headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
    const data=await response.json();
    if (!response.ok||data.id!==1||!Object.hasOwn(data,'result')) throw Error('Witness unavailable');
    return data.result;
  };
}

export async function finalizedPair(primary,witness,chainId,genesisHash) {
  const block=(rpc,tag)=>rpc('eth_getBlockByNumber',[tag,false]);
  const heads=await Promise.all([primary,witness].map(async rpc=>{
    const [chain,genesis,final,latest]=await Promise.all([
      rpc('eth_chainId'),block(rpc,'0x0'),block(rpc,'finalized'),block(rpc,'latest'),
    ]);
    if (BigInt(chain)!==BigInt(chainId)||genesis?.hash!==genesisHash) throw Error('RPC network changed');
    const now=BigInt(Math.floor(Date.now()/1000));
    if (!final?.hash||!latest?.hash||BigInt(final.number)>BigInt(latest.number)||
        now-BigInt(final.timestamp)>180n||BigInt(latest.timestamp)>now+120n) throw Error('Stale or invalid RPC head');
    return final;
  }));
  const height=toQuantity(heads.reduce((a,b)=>BigInt(a.number)<=BigInt(b.number)?a:b).number);
  const [a,b]=await Promise.all([primary,witness].map(rpc=>block(rpc,height)));
  if (!a?.hash||a.hash!==b?.hash||a.number!==height||b.number!==height) throw Error('Finalized block disagreement');
  return {number:height,hash:a.hash};
}
