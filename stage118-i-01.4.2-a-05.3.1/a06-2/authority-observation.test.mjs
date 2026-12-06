// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {observeAuthority} from './authority-observation.mjs';

const hash=n=>'0x'+n.repeat(64);
const clock=()=>1780000000000;
const block=(number,digit,age=0)=>({number,hash:hash(digit),timestamp:'0x'+(1780000000-age).toString(16)});
const base=block('0xa','a'), head=block('0xb','b'),genesis=hash('0');
function fixture(options={}) {
  const calls=[];
  function rpc(which) {
    return async(method,params)=>{
      if(options.delay&&which===1)return new Promise(resolve=>setTimeout(()=>resolve(null),40));
      if(method==='eth_chainId')return '0x61';
      if(method==='eth_call'){
        calls.push(params[1]);
        return options.roleChange&&params[1].blockHash===head.hash?'role2':'role1';
      }
      assert.equal(method,'eth_getBlockByNumber');
      const at=params[0];
      if(at==='0x0') return {hash:genesis};
      if(at==='latest') return head;
      if(options.stale&&(at==='finalized'||at==='0xa'))return block('0xa','a',181);
      if(options.mismatch&&which===1&&(at==='finalized'||at==='0xa'))return block('0xa','c');
      if(at==='finalized'||at==='0xa')return base;
      if(at==='0xb')return head;
      throw Error('Unexpected request');
    };
  }
  const providers=[{operator:'mock-a',rpc:rpc(0)},{operator:'mock-b',rpc:rpc(1)}];
  const observe=()=>observeAuthority({providers,chainId:97,genesis,clock,timeoutMs:15,
    readState:(rpc,pin)=>rpc('eth_call',[{},pin])});
  return {observe,calls,providers};
}

test('common finalized and tip reads pin state to canonical hashes',async()=>{
  const {observe,calls}=fixture();
  assert.equal((await observe()).anchor.hash,base.hash);
  assert.deepEqual(calls,[base,base,head,head].map(x=>({blockHash:x.hash,requireCanonical:true})));
});
test('different common finalized block fails before state reads',async()=>{
  const {observe,calls}=fixture({mismatch:true});
  await assert.rejects(observe(),/common block disagreement/);
  assert.deepEqual(calls,[]);
});
test('stale finalized block fails before state reads',async()=>{
  const {observe,calls}=fixture({stale:true});
  await assert.rejects(observe(),/Stale or future/);
  assert.deepEqual(calls,[]);
});
test('provider deadline expires without retry',async()=>{
  const {observe}=fixture({delay:true});
  await assert.rejects(observe(),/deadline exceeded/);
});
test('changed authority on the latest block is held until finality',async()=>{
  await assert.rejects(fixture({roleChange:true}).observe(),/Authority state changed/);
});
test('same RPC function cannot masquerade as independent provider',async()=>{
  const {observe,providers}=fixture();
  providers[1].rpc=providers[0].rpc;
  await assert.rejects(observe(),/Independent RPC providers required/);
});
