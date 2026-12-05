// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {encodeRlp,keccak256,toBeHex} from '../../dex/node_modules/ethers/lib.esm/index.js';
import {encodeReceipt,indexedRoot} from '../../lqc-system-e2e-32-stage118-e-01/indexed-trie.mjs';
import {verifyReceiptCoverage,eventKey,verifyCrosswalk} from './receipt-coverage.mjs';

const hex=(byte,count)=>'0x'+byte.repeat(count);
const zero32=hex('00',32), bloom=hex('00',256), vault=hex('12',20);
const empty=keccak256('0x80');
const q=n=>BigInt(n)===0n?'0x':toBeHex(BigInt(n));

function block(number,parentHash,transactions){
  const rawTransactions=transactions.map(t=>t.raw);
  const receipts=transactions.map((t,i)=>({type:'0x0',status:'0x1',cumulativeGasUsed:'0x5208',
    logsBloom:bloom,logs:t.logs,transactionHash:keccak256(t.raw),transactionIndex:toBeHex(i)}));
  const header={parentHash,sha3Uncles:zero32,miner:vault,stateRoot:zero32,
    transactionsRoot:rawTransactions.length?indexedRoot(rawTransactions):empty,
    receiptsRoot:receipts.length?indexedRoot(receipts.map(encodeReceipt)):empty,
    logsBloom:bloom,difficulty:0,number,gasLimit:30000000,gasUsed:21000,
    timestamp:1000+number,extraData:'0x',mixHash:zero32,nonce:hex('00',8)};
  header.hash=keccak256(encodeRlp([parentHash,zero32,vault,zero32,header.transactionsRoot,header.receiptsRoot,
    bloom,q(0),q(number),q(30000000),q(21000),q(header.timestamp),'0x',zero32,header.nonce]));
  for(const receipt of receipts)receipt.blockHash=header.hash;
  return {header,rawTransactions,receipts};
}

function evidence(){
  const first=block(10,zero32,[{raw:'0xc0',logs:[{address:vault,topics:[hex('ab',32)],data:'0x01'}]}]);
  const end=block(11,first.header.hash,[]);
  return {from:10,anchor:{hash:end.header.hash,number:11},blocks:[first,end],vault};
}

test('anchored ordered receipts prove included logs and complete empty blocks',()=>{
  const data=evidence();
  const logs=verifyReceiptCoverage(data);
  assert.equal(logs.length,1);
  assert.equal(logs[0].transactionHash,keccak256('0xc0'));
  assert.equal(logs[0].logIndex,0);
});

test('incomplete, substituted or unanchored receipt data remains unverified',()=>{
  const gap=evidence();
  gap.blocks.pop();
  assert.throws(()=>verifyReceiptCoverage(gap),/Incomplete/);
  const omitted=evidence();
  omitted.blocks[0].receipts[0].logs=[];
  assert.throws(()=>verifyReceiptCoverage(omitted),/Receipt root mismatch/);
  const swapped=evidence();
  swapped.blocks[0].rawTransactions[0]='0xc180';
  assert.throws(()=>verifyReceiptCoverage(swapped),/Transaction root mismatch/);
  const anchor=evidence();
  anchor.anchor.hash=zero32;
  assert.throws(()=>verifyReceiptCoverage(anchor),/Untrusted final anchor/);
});

test('economic identity stays stable across aliases and amounts; unknown and overlaps stay blocked',()=>{
  const origin={chainId:97,transactionHash:hex('ef',32),logIndex:1};
  const row={origin,creatorAlias:hex('11',32),spaceAlias:hex('22',32),service:vault,
    asset:hex('34',20),creator:hex('56',20),space:hex('78',20),creatorAmount:'7',spaceAmount:'2',status:'NEW_ONLY'};
  const key=eventKey(origin);
  const known=new Map([[key,{...row,legacyOverlap:false}]]);
  assert.equal(verifyCrosswalk([row],known)[0].eligible,true);
  assert.throws(()=>verifyCrosswalk([row,{...row,creatorAlias:hex('33',32)}],known),/Duplicate economic/);
  assert.throws(()=>verifyCrosswalk([{...row,creatorAmount:'8'}],known),/amount changed/);
  assert.throws(()=>verifyCrosswalk([{...row,creatorAlias:hex('33',32)}],known),/Uncertified source alias/);
  assert.throws(()=>verifyCrosswalk([row],new Map()),/Uncertified/);
  known.set(key,{...row,legacyOverlap:true});
  assert.equal(verifyCrosswalk([row],known)[0].eligible,false);
  known.set(key,{...row,status:'UNVERIFIED'});
  assert.equal(verifyCrosswalk([{...row,status:'UNVERIFIED'}],known)[0].eligible,false);
});
