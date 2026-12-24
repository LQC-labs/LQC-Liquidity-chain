// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {Interface,keccak256} from '../../dex/node_modules/ethers/lib.esm/index.js';

const load=path=>JSON.parse(readFileSync(new URL(path,import.meta.url)));
const prior=load('../a06-6/contract-inventory.json');
const descriptions=[
  ['LQCCreatorSpaces','./out/'],['SpaceFinanceBatchV3','./out/'],['LQCServiceEmergencyRelay','./out/'],
  ...['CreatorSpaceVault','CreatorObligationRegistry','LQCCreatorRewardVault','LQCPayoutGate',
    'LQCServiceRevenueProof','LQCServiceRevenueLedger','LQCCreatorRevenueAllocation']
    .map(name=>[name,'../build/.generated/vault/']),
];
const clean=type=>type.replace(/\)\d+/g,')');
const slot=({label,slot,offset,type})=>({label,slot,offset,type:clean(type)});
const output=descriptions.map(([name,path])=>{
  const artifact=load(`${path}${name}.sol/${name}.json`);
  const {abi,storageLayout,bytecode,deployedBytecode}=artifact;
  const ctor=abi.find(item=>item.type==='constructor')?.inputs??[];
  const staticWords=type=>{
    const array=/^(.*)\[(\d+)\]$/.exec(type);
    if(array)return staticWords(array[1])*Number(array[2]);
    assert.ok(['address','bytes32','bool'].includes(type)||/^u?int\d+$/.test(type));
    return 1;
  };
  const runtime=(deployedBytecode.object.length-2)/2;
  const initcode=(bytecode.object.length-2)/2+32*ctor.reduce((sum,{type})=>sum+staticWords(type),0);
  assert.ok(runtime<=24576&&initcode<=49152);
  const functions=new Interface(abi).fragments.filter(fragment=>fragment.type==='function')
    .map(fragment=>fragment.format('sighash')).sort();
  const storage=storageLayout.storage.map(slot);
  const baseline=prior.find(row=>row.name===name);
  if(baseline){
    const shape=entries=>entries.map(({name,inputs})=>`${name}(${inputs.map(input=>typeof input==='string'?input:input.type).join(',')})`).sort();
    assert.deepEqual(shape(abi.filter(row=>row.type==='function')),shape(baseline.functions),name);
    assert.deepEqual(ctor.map(input=>input.type),baseline.constructorInputs.map(input=>input.type),name);
    assert.deepEqual(storage,baseline.storage.map(slot),name);
    assert.equal(runtime,baseline.runtimeBytes,name);
    assert.equal(initcode,baseline.initcodeWithStaticArguments,name);
  }else{
    assert.equal(runtime,2203);
    assert.equal(initcode,2420);
    assert.deepEqual(storage.map(({label,slot})=>[label,slot]),[['vault','0'],['vaultRuntimeHash','1']]);
  }
  return {name,runtimeBytes:runtime,initcodeWithStaticArguments:initcode,
    eip170Remaining:24576-runtime,eip3860Remaining:49152-initcode,abi,storage,
    functions,runtimeTemplateKeccak256:keccak256(deployedBytecode.object)};
});
writeFileSync('.local/measurements.json',JSON.stringify(output,null,2)+'\n');
console.log('PASS compiled ABI, storage and size checks for',output.length,'contracts');
