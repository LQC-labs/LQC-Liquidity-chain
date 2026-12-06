// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as E from '../../dex/node_modules/ethers/lib.esm/index.js';

const read=path=>JSON.parse(readFileSync(new URL(path,import.meta.url)));
const inventory=read('deployment-inventory.json');
const canonical={
  LQCServiceRevenueLedger:'out/src/LQCServiceRevenueLedger.sol/LQCServiceRevenueLedger.json',
};
function shape(layout){
  function storageType(id){
    const value=layout.types[id];
    return {label:value.label,bytes:value.numberOfBytes,encoding:value.encoding,
      key:value.key?storageType(value.key):undefined,
      value:value.value?storageType(value.value):undefined,
      base:value.base?storageType(value.base):undefined,
      members:value.members?.map(field)};
  }
  function field(row){return {slot:row.slot,offset:row.offset,label:row.label,type:storageType(row.type)};}
  return layout.storage.map(field);
}
function words(input){
  if(input.type==='tuple')return input.components.reduce((sum,c)=>sum+words(c),0);
  const arr=input.type.match(/^(\w+)\[(\d+)\]$/);
  if(arr)return Number(arr[2])*words({type:arr[1]});
  assert.match(input.type,/^(address|bool|bytes\d+|u?int\d+)$/);
  return 1;
}
const names=[
  'LQCLendingMarketRegistry','LQCFreshInterestRateModel','LQCFreshLendingInterestIndex','LQCLendingCore',
  'LQCLiquidationEngine','FreshMarketRevenueProof','EconomicReceiptRegistry','LQCServiceRevenueLedger',
  'LQCCreatorRevenueAllocation','SpaceFinanceBatchV3','CreatorSpaceVault','LQCCreatorSpaces','LQCServiceEmergencyRelay',
];
assert.deepEqual(inventory.direct.map(r=>r.contract),names);
assert.deepEqual(inventory.internal.map(r=>r.contract),['CreatorObligationRegistry','LQCPayoutGate']);
assert.equal(inventory.connections.length,16);
assert.equal(inventory.conditionalOracleConnections.length,2);
assert.equal(inventory.deploymentStatus,'BLOCKED');
assert.equal(inventory.statusOfPayout,'BLOCKED');
assert.deepEqual(inventory.eligibleRevenue,['AUTHENTICATED_FRESH_LENDING_RESERVE_WITHDRAWAL']);
assert.equal(inventory.direct.at(-1).nonce,21);
assert.equal(inventory.legacyGuardian.nonce,26);
assert.notEqual(inventory.direct.at(-1).address,inventory.legacyGuardian.address);
assert.equal(inventory.ledgerConsumers.activatedProductionConsumers.length,0);
for(const [k,r] of inventory.direct.entries())
  assert(r.dependsOn.every(name=>names.indexOf(name)>=0&&names.indexOf(name)<k));
for(const row of [...inventory.direct,...inventory.internal]){
  const name=row.contract;
  const src=canonical[name]??`out/${name}.sol/${name}.json`;
  const art=read(src);
  const metadata=typeof art.metadata==='string'?JSON.parse(art.metadata):art.metadata;
  const compilerSources=Object.keys(metadata.sources);
  assert.ok(compilerSources.every(source=>!source.includes('a07-2-4-2')&&!source.includes('a07-2-4-3')&&!source.includes('TestnetPriceFeed')));
  assert.deepEqual(art.abi,row.abi,name+' ABI');
  assert.deepEqual(shape(art.storageLayout),shape(row.storageLayout),name+' storage');
  const constructor=art.abi.find(item=>item.type==='constructor');
  const size=E.dataLength(art.deployedBytecode.object);
  const init=E.dataLength(art.bytecode.object)+(constructor?.inputs.reduce((n,x)=>n+words(x),0)??0)*32;
  assert.equal(size,row.runtimeBytes,name+' runtime');
  assert.equal(init,row.initcodeBytesWithArguments,name+' initcode');
  assert.ok(size<=24576&&init<=49152,name+' size caps');
}
assert.equal(inventory.oracleEvidence.operatingApproved,false);
assert.ok(inventory.oracleEvidence.assetConfigs.every(v=>!v.config.at(-1)));
assert.ok(inventory.oracleEvidence.debtPriceAgeSeconds>120);
assert.equal(inventory.oracleDecision.localFeeds,'SYNTHETIC_LQC_TESTNET_FEEDS');
console.log('PASS clean build: 15 ABIs, storage layouts and EIP limits match; research and synthetic feeds excluded from the deployment inventory');
