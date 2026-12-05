import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyRelayPreflight as verify} from '../app/relay-preflight.mjs';
const H=n=>'0x'+n.toString(16).padStart(64,'0');
const A=n=>'0x'+n.toString(16).padStart(40,'0');
const now=1780000000n;
const q=n=>'0x'+n.toString(16);
const request={scope:'space',relay:A(1),governance:A(2),commitment:H(3),evidence:H(4),incidentNonce:2n,authorityEpoch:3n,policy:1n,gateEpoch:4n,recoveryNonce:1n,deadline:now+60n};
const f={hash:H(10),number:'0xa',timestamp:q(now-20n)};
const h={hash:H(11),number:'0xb',timestamp:q(now-1n)};
function witness(i,o={}) {
  let latestCalls=0;
  return {operator:'operator'+i,endpoint:'https://rpc'+i+'.invalid',async rpc(method,params){
    if(o.offline)throw Error('offline');
    if(method==='eth_chainId')return o.chain??'0x61';
    if(method==='eth_call')return '0x';
    assert.equal(method,'eth_getBlockByNumber');
    if(params[0]==='0x0')return {hash:H(1)};
    if(params[0]==='finalized'||params[0]==='0xa')return {...f,...o.final};
    if(params[0]==='latest'){latestCalls++;return o.advance&&latestCalls>1?{...h,hash:H(12),number:'0xc'}:h;}
    if(params[0]==='0xb')return {...h,...o.head};
    throw Error('unexpected block');
  }};
}
function options(extra={}) {
  return {witnesses:[witness(1),witness(2)],chainId:97n,genesis:H(1),request,
    clock:()=>now,readState:async(rpc,pin,r)=>{assert.equal(pin.requireCanonical,true);return {...r,held:true};},
    simulate:async(rpc,pin,r)=>{assert.equal(r.governance,A(2));assert.equal(pin.requireCanonical,true);return await rpc('eth_call',[{from:r.governance,to:r.relay,data:'0x12345678'},pin])==='0x';},...extra};
}
test('valid dual final and head verification stays read only',async()=>{
  const r=await verify(options());assert.equal(r.status,'VERIFIED_READ_ONLY');assert.equal(r.submission,'NOT_AUTHORIZED');assert.equal(r.headHash,H(11));assert.equal(r.finalizedHash,H(10));
});
test('duplicate witnesses rejected',async()=>{await assert.rejects(verify(options({witnesses:[witness(1),witness(1)]})),/Independent/);});
test('chain mismatch rejected',async()=>{await assert.rejects(verify(options({witnesses:[witness(1),witness(2,{chain:'0x38'})]})),/chain/);});
test('finalized hash disagreement rejected',async()=>{await assert.rejects(verify(options({witnesses:[witness(1),witness(2,{final:{hash:H(99)}})]})),/disagreement/);});
test('old finalized block rejected',async()=>{const final={timestamp:q(now-121n)};await assert.rejects(verify(options({witnesses:[witness(1,{final}),witness(2,{final})]})),/freshness/);});
test('nonce replay rejected',async()=>{await assert.rejects(verify(options({readState:async()=>({...request,held:true,incidentNonce:3n})})),/state mismatch/);});
test('changed epoch rejected',async()=>{await assert.rejects(verify(options({readState:async()=>({...request,held:true,gateEpoch:5n})})),/state mismatch/);});
test('deadline margin rejected',async()=>{await assert.rejects(verify(options({request:{...request,deadline:now+29n}})),/Deadline/);});
test('RPC failure rejected',async()=>{await assert.rejects(verify(options({witnesses:[witness(1),witness(2,{offline:true})]})),/offline/);});
test('latest disagreement rejected',async()=>{await assert.rejects(verify(options({witnesses:[witness(1),witness(2,{head:{hash:H(99)}})]})),/Latest block disagreement/);});
test('latest state change rejected',async()=>{await assert.rejects(verify(options({readState:async(rpc,pin)=>({...request,held:pin.blockHash===H(10)})})),/state mismatch/);});
test('governance mismatch rejected',async()=>{await assert.rejects(verify(options({readState:async()=>({...request,held:true,governance:A(99)})})),/state mismatch/);});
test('latest simulation failure rejected',async()=>{await assert.rejects(verify(options({simulate:async(rpc,pin)=>pin.blockHash===H(10)})),/simulation failed/);});
test('advanced head requires fresh verification',async()=>{await assert.rejects(verify(options({witnesses:[witness(1),witness(2,{advance:true})]})),/head advanced/);});
test('write RPC blocked before transport',async()=>{await assert.rejects(verify(options({simulate:async rpc=>rpc('eth_sendRawTransaction',['0x00'])})),/Read only/);});
