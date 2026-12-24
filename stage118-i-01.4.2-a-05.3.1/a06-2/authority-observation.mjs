// SPDX-License-Identifier: MIT
import {toQuantity,isHexString} from '../../dex/node_modules/ethers/lib.esm/index.js';
import {pairedRpc} from '../a05-5-5/witnesses.mjs';

const allowed=new Set(['eth_chainId','eth_getBlockByNumber','eth_getCode','eth_call']);
const quantity=value=>typeof value==='string'&&/^0x(?:0|[1-9a-f][0-9a-f]*)$/i.test(value);
function validate(block,now,maxAgeSeconds) {
  if(!isHexString(block?.hash,32)||!quantity(block.number)||!quantity(block.timestamp)) {
    throw Error('Malformed RPC block');
  }
  if(BigInt(block.timestamp)>now+5n||now-BigInt(block.timestamp)>BigInt(maxAgeSeconds)) {
    throw Error('Stale or future RPC block');
  }
  return {number:block.number,hash:block.hash,timestamp:block.timestamp};
}

export async function observeAuthority({providers,chainId,genesis,readState,clock=Date.now,
                                        timeoutMs=5000,maxAgeSeconds=180}) {
  if(providers.length!==2||!providers[0]?.operator||!providers[1]?.operator||
     providers[0].operator===providers[1].operator||providers[0].rpc===providers[1].rpc) {
    throw Error('Independent RPC providers required');
  }
  const [a,b]=providers.map(({rpc})=>async(method,params=[])=>{
    if(!allowed.has(method))throw Error('Read-only RPC required');
    let timer;
    try {
      return await Promise.race([Promise.resolve().then(()=>rpc(method,params)),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('RPC deadline exceeded')),timeoutMs);
      })]);
    } finally {clearTimeout(timer);}
  });
  const pair=pairedRpc(a,b);
  const block=(rpc,height)=>rpc('eth_getBlockByNumber',[height,false]);
  const now=BigInt(Math.floor(clock()/1000));
  const heads=await Promise.all([a,b].map(async rpc=>{
    const [chain,first,final,latest]=await Promise.all([
      rpc('eth_chainId'),block(rpc,'0x0'),block(rpc,'finalized'),block(rpc,'latest'),
    ]);
    if(!quantity(chain)||BigInt(chain)!==BigInt(chainId)||first?.hash!==genesis)throw Error('Wrong chain or genesis');
    const f=validate(final,now,maxAgeSeconds), l=validate(latest,now,maxAgeSeconds);
    if(BigInt(f.number)>BigInt(l.number)||BigInt(f.timestamp)>BigInt(l.timestamp))throw Error('Invalid finality order');
    return {final:f,latest:l};
  }));
  async function shared(tag) {
    const [x,y]=heads.map(h=>h[tag]);
    const height=toQuantity(BigInt(x.number)<BigInt(y.number)?BigInt(x.number):BigInt(y.number));
    const [first,second]=await Promise.all([a,b].map(rpc=>block(rpc,height)
       .then(raw=>validate(raw,now,maxAgeSeconds))));
    if(first.number!==height||second.number!==height||first.hash!==second.hash||
        first.timestamp!==second.timestamp||[x,y].some(h=>h.number===height&&h.hash!==first.hash)) {
      throw Error('RPC common block disagreement');
    }
    return first;
  }
  const [anchor,latest]=await Promise.all([shared('final'),shared('latest')]);
  const pinned=(snapshot)=>({blockHash:snapshot.hash,requireCanonical:true});
  const state=await readState(pair,pinned(anchor));
  if(latest.hash!==anchor.hash) {
    const recent=await readState(pair,pinned(latest));
    if(JSON.stringify(state)!==JSON.stringify(recent))throw Error('Authority state changed before finality');
  }
  await Promise.all([anchor,latest].map(async snapshot=>{
    const blocks=await Promise.all([a,b].map(rpc=>block(rpc,snapshot.number)));
    if(blocks.some(h=>h?.hash!==snapshot.hash||h?.number!==snapshot.number))throw Error('Authority anchor changed');
  }));
  const chains=await Promise.all([a,b].map(rpc=>rpc('eth_chainId')));
  if(chains.some(c=>!quantity(c)||BigInt(c)!==BigInt(chainId)))throw Error('RPC chain changed');
  for(const snapshot of [anchor,latest])validate(snapshot,BigInt(Math.floor(clock()/1000)),maxAgeSeconds);
  return {chainId,providers:providers.map(p=>p.operator),anchor,latest,state};
}
