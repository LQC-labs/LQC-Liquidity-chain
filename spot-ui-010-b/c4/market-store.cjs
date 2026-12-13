'use strict';

const assert = require('node:assert/strict');
const {createHash, randomUUID} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {intervals, bucketStart} = require('../dex/app/spot-market-data.js');

const scope = Object.freeze({
  chain:97, pool:'0x0000000000000000000000000000000000000001',
  token0:'0x0000000000000000000000000000000000000002',
  token1:'0x0000000000000000000000000000000000000003', decimals:18,
  topic:'0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822'
});
const source = 'LQC Flow local synthetic market';
const hash = value => createHash('sha256').update(value).digest('hex');
const hashField = value => typeof value === 'string' && /^0x[0-9a-f]{64}$/.test(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const eventKey = trade => `${trade.blockHash}:${trade.txHash}:${trade.logIndex}`;
const compareTrade = (a,b) => a.height-b.height || a.txIndex-b.txIndex || a.logIndex-b.logIndex;
const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);

function validateBatch(batch) {
  assert.equal(batch.version,1);
  assert.deepEqual(batch.scope,scope);
  assert.ok(typeof batch.evidence === 'string' && /^[0-9a-f]{64}$/.test(batch.evidence));
  assert.ok(integer(batch.verifiedAt) && Array.isArray(batch.trades));
  const {coverage} = batch;
  if (coverage) {
    assert.ok([coverage.first,coverage.last,coverage.from,coverage.to].every(integer));
    assert.ok(coverage.first <= coverage.last && coverage.from <= coverage.to && coverage.to <= batch.verifiedAt);
    assert.ok(hashField(coverage.firstHash) && hashField(coverage.lastHash));
  } else {
    assert.equal(batch.trades.length,1,'Receipt evidence must contain one verified trade');
  }
  for (const trade of batch.trades) {
    assert.ok([trade.height,trade.time,trade.txIndex,trade.logIndex].every(integer));
    assert.ok(hashField(trade.blockHash) && hashField(trade.txHash));
    assert.ok(trade.time <= batch.verifiedAt && trade.amounts.length === 4);
    assert.ok(trade.amounts.every(value => typeof value === 'string' &&
      /^(0|[1-9][0-9]{0,77})$/.test(value) && BigInt(value) < 2n**256n));
    if (coverage) {
      assert.ok(trade.height>=coverage.first && trade.height<=coverage.last);
      assert.ok(trade.time>=coverage.from && trade.time<=coverage.to);
      if (trade.height===coverage.first) assert.equal(trade.blockHash,coverage.firstHash);
      if (trade.height===coverage.last) assert.equal(trade.blockHash,coverage.lastHash);
    }
  }
}

function combine(batches) {
  const ranges = [], trades = new Map(), positions = new Map(), blocks = new Map();
  function block(height, blockHash, time) {
    const prior = blocks.get(height);
    assert.ok(!prior || equal(prior,[blockHash,time]),'Conflicting block identity or timestamp');
    blocks.set(height,[blockHash,time]);
  }
  for (const batch of batches) {
    validateBatch(batch);
    if (batch.coverage) {
      const range = batch.coverage;
      block(range.first,range.firstHash,range.from);
      block(range.last,range.lastHash,range.to);
      const overlap = ranges.find(prior => prior.first<=range.last && range.first<=prior.last);
      assert.ok(!overlap || equal(overlap,range),'Overlapping block evidence requires review');
      if (!overlap) ranges.push(range);
    }
    const included = new Set();
    for (const trade of batch.trades) {
      block(trade.height,trade.blockHash,trade.time);
      const key = eventKey(trade), position = `${trade.height}:${trade.logIndex}`;
      assert.ok(!positions.has(position) || positions.get(position)===key,'Conflicting event position');
      assert.ok(!trades.has(key) || equal(trades.get(key),trade),'Conflicting original event');
      positions.set(position,key);
      trades.set(key,trade);
      included.add(key);
    }
    assert.equal(included.size,batch.trades.length,'Duplicate events in a single evidence batch');
  }
  const ordered = [...trades.values()].sort(compareTrade);
  for (const batch of batches.filter(batch => batch.coverage)) {
    const {first,last} = batch.coverage;
    const expected = ordered.filter(trade => first<=trade.height && trade.height<=last);
    assert.deepEqual([...batch.trades].sort(compareTrade),expected,'Range evidence omits a verified event');
  }
  const known = [...blocks].sort(([a],[b])=>a-b);
  assert.ok(known.every(([,value],i)=>!i || value[1]>=known[i-1][1][1]),'Block timestamps out of order');
  const coverage = [];
  for (const range of ranges.sort((a,b)=>a.first-b.first)) {
    const previous = coverage.at(-1);
    if (previous?.last+1===range.first) {
      previous.last=range.last;
      previous.to=range.to;
      previous.lastHash=range.lastHash;
    } else coverage.push({...range});
  }
  return {coverage,trades:ordered};
}

function readStore(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(name=>/^[0-9a-f]{64}\.json$/.test(name)).sort().map(name=>{
    const raw = fs.readFileSync(path.join(dir,name),'utf8');
    const batch = JSON.parse(raw);
    assert.equal(name,batch.evidence+'.json','Evidence filename mismatch');
    validateBatch(batch);
    return batch;
  });
}

function save(dir,batch) {
  fs.mkdirSync(dir,{recursive:true});
  const lock = path.join(dir,'.import-lock');
  const fd = fs.openSync(lock,'wx',0o600);
  const temporary = path.join(dir,'.'+randomUUID()+'.tmp');
  const target = path.join(dir,batch.evidence+'.json');
  try {
    const stored=readStore(dir);
    const existing=stored.find(entry=>entry.evidence===batch.evidence);
    if (existing) {
      assert.ok(equal(existing,batch),'Evidence digest already identifies a different batch');
      return 'reused';
    }
    combine([...stored,batch]);
    fs.writeFileSync(temporary,JSON.stringify(batch)+'\n',{flag:'wx',flush:true});
    fs.renameSync(temporary,target);
    return 'stored';
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}

function nextBucket(start,interval) {
  if (interval==='1M') {
    const date=new Date(start);
    return Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,1);
  }
  const minutes={'1m':1,'3m':3,'5m':5,'15m':15,'1h':60,'1d':1440,'1w':10080};
  return start+minutes[interval]*60_000;
}

function execution(trade) {
  const [baseIn,quoteIn,baseOut,quoteOut]=trade.amounts.map(BigInt);
  if (baseIn>0n && quoteOut>0n && baseOut===0n && quoteIn===0n) return {base:baseIn,quote:quoteOut};
  if (baseOut>0n && quoteIn>0n && baseIn===0n && quoteOut===0n) return {base:baseOut,quote:quoteIn};
  return null;
}

const comparePrice = (a,b) => a.quote*b.base-b.quote*a.base;
const price = ({base,quote}) => ({numerator:String(quote),denominator:String(base)});

function aggregate(batches, from, to) {
  assert.ok(integer(from) && integer(to) && from<to && to<=8.64e15);
  const {coverage,trades}=combine(batches);
  const periods=intervals.map(interval=>{
    const indexed=new Map();
    for (const trade of trades) {
      const start=bucketStart(trade.time,interval);
      if (start>=to || nextBucket(start,interval)<=from) continue;
      const group=indexed.get(start)??[];
      group.push(execution(trade));
      indexed.set(start,group);
    }
    const buckets=[];
    for(let start=bucketStart(from,interval);start<to;){
      assert.ok(buckets.length<1500,'Request exceeds 1,500 buckets for '+interval);
      const end=nextBucket(start,interval);
      const all=indexed.get(start)??[], usable=all.filter(Boolean);
      // Strict start excludes an unknown preceding block with the same timestamp.
      const full=all.length===usable.length && coverage.some(range=>range.from<start && end<=range.to);
      const status=full ? usable.length?'complete':'no_trades' :
        usable.length?'partial_aggregation':'data_insufficient';
      let sample=null;
      if (usable.length) {
        let high=usable[0],low=usable[0],base=0n,quote=0n;
        for (const item of usable) {
          if (comparePrice(item,high)>0n) high=item;
          if (comparePrice(item,low)<0n) low=item;
          base+=item.base;
          quote+=item.quote;
        }
        sample={open:price(usable[0]),high:price(high),low:price(low),close:price(usable.at(-1)),
          baseAtoms:String(base),quoteAtoms:String(quote)};
      }
      buckets.push({start,end,status,observedSwaps:all.length,unpricedSwaps:all.length-usable.length,
        totalBaseAtoms:full?(sample?.baseAtoms??'0'):null,sample});
      start=end;
    }
    return {interval,buckets};
  });
  return {version:1,kind:'offline_fixture',source,scope,coverage,
    verifiedAt:batches.length?Math.max(...batches.map(batch=>batch.verifiedAt)):null,
    evidence:batches.map(batch=>batch.evidence).sort(),periods};
}

module.exports={scope,source,hash,hashField,integer,combine,readStore,save,aggregate};
