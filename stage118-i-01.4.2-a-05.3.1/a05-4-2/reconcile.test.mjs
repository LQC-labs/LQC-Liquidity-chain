// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {validateCoverage,rewardStatus,reconcileAsset} from './reconcile.mjs';

test('rejects incomplete cover, skipped blocks and repeated log positions',()=>{
    assert.deepEqual(validateCoverage([{start:4,end:7,logs:[]},{start:8,end:9,logs:[]}],4,9),[]);
    assert.throws(()=>validateCoverage([{start:4,end:7,logs:[]}],4,9),/Incomplete/);
    assert.throws(()=>validateCoverage([{start:4,end:7,logs:[]},{start:9,end:9,logs:[]}],4,9),/gap/);
    const log={blockNumber:'0x4',logIndex:'0x0'};
    assert.throws(()=>validateCoverage([{start:4,end:9,logs:[log,{...log,transactionHash:'other'}]}],4,9),/Duplicate/);
});
test('a storage bit alone cannot attest paid or migrated disposition',()=>{
    const row={confirmed:true,paid:false,migrated:false,dispositionVerified:true};
    assert.equal(rewardStatus(row),'UNPAID');
    assert.equal(rewardStatus({...row,paid:true}),'UNVERIFIED');
    assert.equal(rewardStatus({...row,paid:true,paidLog:{}}),'PAID');
    assert.equal(rewardStatus({...row,migrated:true,migrationLog:{}}),'MIGRATED');
    assert.equal(rewardStatus({...row,migrated:true,migrationLog:{},dispositionVerified:false}),'UNVERIFIED');
    assert.equal(rewardStatus({...row,paid:true,migrated:true,paidLog:{},migrationLog:{}}),'UNVERIFIED');
});
test('rejects duplicate unpaid obligations and unsourced cash totals',()=>{
    const cash={actual:150,assigned:100,budget:65,unpaid:35,paid:2,unallocated:50};
    assert.ok(reconcileAsset(cash,{unpaid:35,paid:2}));
    assert.throws(()=>reconcileAsset(cash,{unpaid:70,paid:2}),/Unpaid/);
    assert.throws(()=>reconcileAsset({...cash,actual:149},{unpaid:35,paid:2}),/Cash/);
});
