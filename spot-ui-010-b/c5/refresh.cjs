'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {scope,source,hash,hashField,combine,aggregate}=require('../c4/market-store.cjs');

function checkpoint(batches, window) {
  const {coverage}=combine(batches);
  const range=coverage.find(row=>row.last===window.first-1);
  assert.ok(range,'Missing checkpoint or target already collected');
  assert.equal(range.lastHash,window.anchor);
  assert.equal(range.to,window.anchorTime*1000);
  assert.ok(!coverage.some(row=>row.first<=window.last && row.last>=window.first),'Target overlaps saved blocks');
}

function parseWindow(raw, windowPlan) {
  const rows=raw.trim().split('\n').map(JSON.parse);
  const all=event=>rows.filter(row=>row.event===event);
  function one(event) {
    const group=all(event);
    assert.equal(group.length,1,'Unexpected count for '+event);
    return group[0];
  }
  assert.equal(rows.at(-1)?.event,'complete','Session incomplete');
  const config=one('scope');
  assert.deepEqual(config.plan,windowPlan);
  assert.equal(config.chain,scope.chain);
  assert.equal(config.pool,scope.pool);
  assert.equal(config.topic,scope.topic);
  const attempts=all('attempt');
  const heights=windowPlan.last-windowPlan.first+1;
  const calls=[['eth_chainId',0],...Array.from({length:heights+1},(_,i)=>['eth_getBlockByNumber',20*(i+1)]),['eth_getLogs',20*(heights+1)+60]];
  assert.deepEqual(attempts.map((row,i)=>{
    assert.equal(row.attempt,i+1);
    return [row.method,row.planned_cu];
  }),calls);
  assert.equal(one('complete').attempts,calls.length);
  assert.ok(calls.length<=windowPlan.maxRequests && calls.at(-1)[1]<=windowPlan.maxCu);
  const anchor=one('anchor'), headers=all('header');
  assert.deepEqual([anchor.height,anchor.hash,anchor.timestamp],[windowPlan.first-1,windowPlan.anchor,windowPlan.anchorTime]);
  assert.equal(headers.length,heights);
  let prior=anchor;
  for(const [i,header] of headers.entries()){
    assert.equal(header.height,windowPlan.first+i);
    assert.equal(header.parent_hash,prior.hash);
    assert.ok(hashField(header.hash) && Number.isSafeInteger(header.timestamp) && header.timestamp>=prior.timestamp);
    prior=header;
  }
  const {count,completed}=one('window');
  const logs=all('swap');
  assert.equal(logs.length,count);
  assert.ok(Number.isSafeInteger(completed) && completed>=prior.timestamp);
  const trades=logs.map(row=>{
    const header=headers[row.height-windowPlan.first];
    assert.ok(header && header.hash===row.block_hash && header.timestamp===row.timestamp);
    return {height:row.height,blockHash:row.block_hash,txHash:row.tx_hash,
      txIndex:row.tx_index,logIndex:row.log_index,time:row.timestamp*1000,amounts:row.amounts};
  });
  return {version:1,scope,evidence:hash(raw),verifiedAt:completed*1000,trades,
    coverage:{first:windowPlan.first,last:windowPlan.last,from:headers[0].timestamp*1000,to:prior.timestamp*1000,
      firstHash:headers[0].hash,lastHash:prior.hash}};
}

function snapshot(batches, completedAt) {
  const {coverage,trades}=combine(batches);
  const edge=coverage.at(-1);
  const time=edge?.to??trades.at(-1)?.time??completedAt;
  const latest=trades.findLast(trade=>{
    const [a,b,c,d]=trade.amounts.map(BigInt);
    return (a>0n&&d>0n&&b===0n&&c===0n)||(b>0n&&c>0n&&a===0n&&d===0n);
  });
  const from=Math.max(0,time-3_600_000);
  const last=aggregate(batches,from,time+1);
  const tradePeriods=latest?aggregate(batches,latest.time,latest.time+1).periods:[];
  const periods=last.periods.map(({interval,buckets})=>({
    interval, status:buckets.at(-1).status,
    recent:buckets,
    tradeBucket:tradePeriods.find(period=>period.interval===interval)?.buckets[0]??null
  }));
  return {version:1,kind:'offline_fixture',source,completedAt,
    checkpoint:edge?{height:edge.last,hash:edge.lastHash,time:edge.to}:null,
    latestTrade:latest??null, periods};
}

function writeCache(file,value) {
  const stage=path.join(path.dirname(file),'.'+randomUUID()+'.tmp');
  try {
    fs.writeFileSync(stage,JSON.stringify(value)+'\n',{flag:'wx',flush:true});
    fs.renameSync(stage,file);
  } finally {
    if(fs.existsSync(stage))fs.unlinkSync(stage);
  }
}

module.exports={checkpoint,parseWindow,snapshot,writeCache};
