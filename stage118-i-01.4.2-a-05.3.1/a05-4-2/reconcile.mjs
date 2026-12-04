// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';

export function checkedWindow(logs, address, start, end) {
    assert.ok(Array.isArray(logs) && logs.length < 1000, 'Log cap or malformed response');
    return logs.map(log => {
        const {address: emitter, blockHash, blockNumber, transactionHash, logIndex, topics, data, removed} = log;
        assert.ok(emitter.toLowerCase() === address.toLowerCase() && removed === false &&
            /^0x[0-9a-f]{64}$/i.test(blockHash) && /^0x[0-9a-f]{64}$/i.test(transactionHash) &&
            Number(blockNumber) >= start && Number(blockNumber) <= end &&
            /^0x[0-9a-f]+$/i.test(logIndex) && Array.isArray(topics) &&
            topics.every(topic => /^0x[0-9a-f]{64}$/i.test(topic)) &&
            /^0x(?:[0-9a-f]{2})*$/i.test(data), 'Invalid log evidence');
        return {address:emitter.toLowerCase(),blockHash,blockNumber,transactionHash,logIndex,topics,data};
    }).sort((a,b)=>Number(a.blockNumber)-Number(b.blockNumber)||Number(a.logIndex)-Number(b.logIndex));
}

export function validateCoverage(ranges, from, end) {
    let next=from;
    const all=[];
    const seen=new Set();
    for (const range of ranges) {
        assert.ok(range.start===next && range.end>=range.start && range.end<=end,'Log coverage gap or overlap');
        for (const row of range.logs) {
            const key=Number(row.blockNumber)+':'+Number(row.logIndex);
            assert.ok(!seen.has(key),'Duplicate log position');
            seen.add(key);
            all.push(row);
        }
        next=range.end+1;
    }
    assert.equal(next,end+1,'Incomplete log coverage');
    return all;
}

export function rewardStatus({confirmed, paidLog, migrationLog, paid, migrated, dispositionVerified}) {
    if(!confirmed || (paid && migrated) || paid!==Boolean(paidLog) ||
        migrated!==Boolean(migrationLog) || ((paid || migrated) && !dispositionVerified))return 'UNVERIFIED';
    return paid?'PAID':migrated?'MIGRATED':'UNPAID';
}

export function reconcileAsset({actual, assigned, budget, unpaid, paid, unallocated}, totals) {
    const values=[actual,assigned,budget,unpaid,paid,unallocated,...Object.values(totals)].map(BigInt);
    assert.ok(values.every(n=>n>=0n),'Negative accounting amount');
    assert.equal(BigInt(actual),BigInt(assigned)+BigInt(unallocated),'Cash does not reconcile');
    assert.equal(BigInt(assigned),BigInt(budget)+BigInt(unpaid),'Assigned balance does not reconcile');
    assert.equal(BigInt(unpaid),BigInt(totals.unpaid),'Unpaid rewards do not reconcile');
    assert.equal(BigInt(paid),BigInt(totals.paid),'Paid rewards do not reconcile');
    return true;
}
