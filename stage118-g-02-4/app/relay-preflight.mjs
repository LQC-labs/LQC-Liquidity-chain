// SPDX-License-Identifier: MIT
import { checkRecovery } from './check-recovery.mjs';
const hash = x => typeof x === 'string' && /^0x[0-9a-f]{64}$/.test(x);
const addr = x => typeof x === 'string' && /^0x[0-9a-f]{40}$/.test(x) && !/^0x0+$/.test(x);
const quantity = x => { if (typeof x !== 'string' || !/^0x(0|[1-9a-f][0-9a-f]*)$/.test(x)) throw Error('Invalid RPC quantity'); return BigInt(x); };
const require = (ok,msg) => { if(!ok) throw Error(msg); };
const eq = (a,b) => a === b;
const fields=['commitment','incidentNonce','authorityEpoch','policy','gateEpoch','recoveryNonce','governance','held'];
function sameState(actual, expected) {
  return actual && fields.every(k => eq(actual[k],expected[k]));
}
const methods=new Set(['eth_chainId','eth_getBlockByNumber','eth_call','eth_getCode']);
function bounded(w) {
  return { ...w, async rpc(method,params=[]) {
    require(methods.has(method),'Read only');
    let timer;
    try { return await Promise.race([w.rpc(method,params),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('RPC timeout')),5000);})]); }
    finally { clearTimeout(timer); }
  }};
}
function header(b) {
  require(hash(b?.hash),'Invalid block hash');
  return {number:b.number,hash:b.hash,time:quantity(b.timestamp),height:quantity(b.number)};
}
function fresh(h,now,maxAge) {
  require(h.time<=now && now-h.time<=maxAge,'Block freshness');
}
/// Read-only candidate. Trusted application must supply reviewed ABI state reader and exact
/// Governance transaction simulation (including wallet execution path), not a boolean from a UI.
/// No signing or sending. Evidence is not an authorization or durable replay lock.
export async function verifyRelayPreflight({witnesses,chainId,genesis,request,readState,simulate,clock=()=>BigInt(Math.floor(Date.now()/1000))}) {
  const r=structuredClone(request);
  require(Array.isArray(witnesses)&&witnesses.length===2&&witnesses.every(w=>typeof w.operator==='string'&&w.operator.trim()&&typeof w.rpc==='function'),'Two witnesses required');
  require(witnesses[0].operator!==witnesses[1].operator&&new URL(witnesses[0].endpoint).origin!==new URL(witnesses[1].endpoint).origin,'Independent witnesses required');
  require(witnesses.every(w=>new URL(w.endpoint).protocol==='https:'),'HTTPS required');
  require(typeof chainId==='bigint'&&chainId>0n&&hash(genesis)&&!/^0x0+$/.test(genesis),'Chain binding');
  require(['legacy','space'].includes(r.scope)&&addr(r.relay)&&addr(r.governance)&&hash(r.commitment)&&!/^0x0+$/.test(r.commitment)&&hash(r.evidence)&&!/^0x0+$/.test(r.evidence)&&
    ['incidentNonce','authorityEpoch','policy','gateEpoch','recoveryNonce','deadline'].every(k=>typeof r[k]==='bigint'&&r[k]>=0n),'Invalid recovery request');
  const expected={...r,held:true}; Object.freeze(r);
  const ws=witnesses.map(bounded);
  const maxAge=120n, margin=30n;
  const now=clock();
  require(typeof now==='bigint'&&r.deadline-now>=margin,'Deadline margin');
  async function examine(w,pin) {
    const state=await readState(w.rpc,pin,r);
    require(sameState(state,expected),'Recovery state mismatch');
    require(await simulate(w.rpc,pin,r)===true,'Recovery simulation failed');
    return state.commitment;
  }
  const anchor=await checkRecovery({witnesses:ws,chainId,genesis,expected:r.commitment,
    read:async(rpc,pin)=>{const state=await readState(rpc,pin,r);require(sameState(state,expected),'Recovery state mismatch');return state.commitment;},
    simulate:(rpc,pin)=>simulate(rpc,pin,r)});
  const finalized=await Promise.all(ws.map(async w=>header(await w.rpc('eth_getBlockByNumber',[anchor.number,false]))));
  for(const h of finalized) {
    require(h.hash===anchor.hash&&h.number===anchor.number,'Finalized anchor changed');
    fresh(h,clock(),maxAge);
    require(r.deadline-h.time>=margin,'Deadline margin');
  }
  require(finalized[0].time===finalized[1].time,'Finalized timestamp mismatch');
  const heads=await Promise.all(ws.map(async w=>header(await w.rpc('eth_getBlockByNumber',['latest',false]))));
  // Pin a common recent head. No fallback to unpinned latest on unsupported EIP-1898.
  const head=heads[0].height<=heads[1].height?heads[0]:heads[1];
  require(head.height>=finalized[0].height,'Head behind finalized');
  fresh(head,clock(),30n);
  const assertHead=async w=>{
    const h=header(await w.rpc('eth_getBlockByNumber',[head.number,false]));
    require(h.hash===head.hash&&h.time===head.time&&h.number===head.number,'Latest block disagreement');
  };
  await Promise.all(ws.map(assertHead));
  const pin={blockHash:head.hash,requireCanonical:true};
  await Promise.all(ws.map(w=>examine(w,pin)));
  await Promise.all(ws.map(assertHead));
  // Require state to remain at the checked head; callers must repeat preflight for new heads.
  await Promise.all(ws.map(async w=>{
    const h=header(await w.rpc('eth_getBlockByNumber',['latest',false]));
    require(h.hash===head.hash&&h.time===head.time&&h.number===head.number,'Latest head advanced');
  }));
  const end=clock();
  require(end>=now&&end-now<=15n&&r.deadline-end>=margin,'Deadline or verification window');
  fresh(head,end,30n);
  return Object.freeze({status:'VERIFIED_READ_ONLY',scope:r.scope,relay:r.relay,governance:r.governance,commitment:r.commitment,
    incidentNonce:String(r.incidentNonce),authorityEpoch:String(r.authorityEpoch),policy:String(r.policy),gateEpoch:String(r.gateEpoch),recoveryNonce:String(r.recoveryNonce),evidence:r.evidence,deadline:String(r.deadline),
    chainId:String(chainId),genesis,finalizedHash:anchor.hash,finalizedNumber:anchor.number,headHash:head.hash,headNumber:head.number,checkedAt:String(end),operators:ws.map(w=>w.operator),
    submission:'NOT_AUTHORIZED'});
}
