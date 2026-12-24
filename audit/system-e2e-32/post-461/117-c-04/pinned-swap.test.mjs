import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {Interface} from '../../../../dex/node_modules/ethers/lib.esm/index.js';
import {preparePinnedSmokeSwap} from './pinned-swap.mjs';

const live=JSON.parse(readFileSync(new URL('./bsc97-readiness.json',import.meta.url)));
const input={wallet:'0x0000000000000000000000000000000000000042',minimumOut:1n,
    deadline:BigInt(live.finalized.timestamp)+100n,allowance:1n};
test('observed unset Executor prevents construction',()=>{
    assert.throws(()=>preparePinnedSmokeSwap(live,input),/PinnedSwapPolicyNotReady/);
});
test('ready configuration encodes exact approval and user-owned direct swap',()=>{
    const ready=structuredClone(live);
    const d=ready.dex;
    d.executor=d.router;
    d.entries=[{enabled:true,id:d.dexId,address:d.adapter}];
    for(const row of d.policy) Object.assign(row.observed,{allowed:true,perTxRaw:'1000000000000',
        perDayRaw:'2000000000000',routeCapRaw:'1000000000000',remainingDailyRaw:'1000000000000'});
    const result=preparePinnedSmokeSwap(ready,input);
    const abi=new Interface(['function approve(address,uint256)',
        'function swapExactInput(bytes32,address,address,uint256,uint256,address,uint256,bytes)']);
    assert.deepEqual(result.approvals.map(tx=>abi.decodeFunctionData('approve',tx.data)[1]),[0n,1000000000000n]);
    const decoded=abi.decodeFunctionData('swapExactInput',result.swap.data);
    assert.equal(decoded[5],input.wallet);
    assert.equal(decoded[4],input.minimumOut);
    assert.equal(decoded[3],1000000000000n);
    d.entries.push({enabled:true,id:'alternate',address:d.adapter});
    assert.throws(()=>preparePinnedSmokeSwap(ready,input),/PinnedSwapPolicyNotReady/);
});
