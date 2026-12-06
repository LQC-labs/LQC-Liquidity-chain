// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {AbiCoder,getAddress,isHexString,keccak256} from '../../dex/node_modules/ethers/lib.esm/index.js';
import {encodeHeader,encodeReceipt,indexedRoot} from '../../lqc-system-e2e-32-stage118-e-01/indexed-trie.mjs';

const root=values=>values.length?indexedRoot(values):keccak256('0x80');
const abi=AbiCoder.defaultAbiCoder();

export function verifyReceiptCoverage({from,anchor,blocks,vault}) {
  assert.ok(isHexString(anchor.hash,32)&&Number.isSafeInteger(from)&&from>=0&&blocks.length>0,'Missing receipt coverage');
  const account=getAddress(vault);
  assert.equal(BigInt(blocks.length),BigInt(anchor.number)-BigInt(from)+1n,'Incomplete receipt coverage');
  let previous;
  const logs=[];
  for(const [i,{header,rawTransactions,receipts}] of blocks.entries()){
    assert.equal(BigInt(header.number),BigInt(from)+BigInt(i),'Block height gap');
    if(previous)assert.equal(header.parentHash,previous,'Header chain mismatch');
    encodeHeader(header);
    assert.equal(rawTransactions.length,receipts.length,'Missing or extra receipts');
    assert.equal(root(rawTransactions),header.transactionsRoot,'Transaction root mismatch');
    assert.equal(root(receipts.map(encodeReceipt)),header.receiptsRoot,'Receipt root mismatch');
    for(const [txIndex,receipt] of receipts.entries()){
      assert.equal(receipt.transactionHash,keccak256(rawTransactions[txIndex]),'Receipt transaction mismatch');
      assert.equal(receipt.blockHash,header.hash,'Receipt block mismatch');
      assert.equal(BigInt(receipt.transactionIndex),BigInt(txIndex),'Receipt position mismatch');
      for(const [logIndex,log] of receipt.logs.entries()){
        if(getAddress(log.address)===account){
          logs.push({blockHash:header.hash,transactionHash:receipt.transactionHash,logIndex,
            topics:log.topics,data:log.data});
        }
      }
    }
    previous=header.hash;
  }
  assert.equal(previous,anchor.hash,'Untrusted final anchor');
  return logs;
}

export function eventKey({chainId,transactionHash,logIndex}) {
  assert.ok(isHexString(transactionHash,32),'Invalid economic event');
  return keccak256(abi.encode(['uint256','bytes32','uint256'],[chainId,transactionHash,logIndex]));
}

export function verifyCrosswalk(rows, verifiedOrigins) {
  const events=new Set(),aliases=new Set();
  const accepted=[];
  for(const row of rows){
    const key=eventKey(row.origin);
    assert.ok(verifiedOrigins.has(key),'Uncertified origin');
    assert.ok(!events.has(key),'Duplicate economic event');
    events.add(key);
    for(const alias of [row.creatorAlias,row.spaceAlias]){
      assert.ok(isHexString(alias,32)&&BigInt(alias)!==0n&&!aliases.has(alias.toLowerCase()),'Duplicate or invalid alias');
      aliases.add(alias.toLowerCase());
    }
    const expected=verifiedOrigins.get(key);
    const terms=[row.service,row.creator,row.space,row.asset].map(getAddress);
    assert.deepEqual(terms,[expected.service,expected.creator,expected.space,expected.asset].map(getAddress),'Economic terms changed');
    assert.deepEqual([row.creatorAmount,row.spaceAmount].map(BigInt),
      [expected.creatorAmount,expected.spaceAmount].map(BigInt),'Economic amount changed');
    assert.deepEqual([row.creatorAlias,row.spaceAlias].map(x=>x.toLowerCase()),
      [expected.creatorAlias,expected.spaceAlias].map(x=>x.toLowerCase()),'Uncertified source alias');
    assert.ok(['NEW_ONLY','UNVERIFIED','UNPAID','PAID','MIGRATED'].includes(row.status),'Unknown legacy disposition');
    assert.equal(row.status,expected.status,'Legacy disposition mismatch');
    const eligible=row.status==='NEW_ONLY'&&expected.legacyOverlap===false;
    accepted.push({eventKey:key,eligible,status:eligible?'NEW_ONLY':row.status==='NEW_ONLY'?'BLOCKED':row.status});
  }
  return accepted;
}
