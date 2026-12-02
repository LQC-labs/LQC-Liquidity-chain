// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ContractFactory,JsonRpcProvider,ZeroAddress,id,keccak256} from '../../dex/node_modules/ethers/lib.esm/index.js';
import {checkRecovery} from '../app/check-recovery.mjs';

const endpoint=process.argv[2];
assert.match(endpoint,/^http:\/\/127\.0\.0\.1:\d+$/);
const node=new JsonRpcProvider(endpoint,97,{staticNetwork:true,batchMaxCount:1,cacheTimeout:-1});
const rpc=(method,params=[])=>node.send(method,params);
const artifact=(name,relative='../out/')=>JSON.parse(readFileSync(new URL(relative+name+'.sol/'+name+'.json',import.meta.url)));
const wait=async promise=>{const receipt=await (await promise).wait();assert.equal(receipt.status,1);return receipt;};
const E=id('local incident evidence');
try {
  const sender=await node.getSigner(0), guardian=await node.getSigner(1);
  const fixture=artifact('ServiceFixture'), current=artifact('LQCServiceEmergencyRelay');
  const previous=artifact('LQCServiceEmergencyRelay','../../lqc-system-e2e-32-stage113-z/out/');
  async function deploy(a,args=[]){
    const contract=await new ContractFactory(a.abi,a.bytecode.object,sender).deploy(...args);
    return {contract,receipt:await wait(contract.deploymentTransaction())};
  }
  const services=[];
  for(let i=0;i<9;i++)services.push((await deploy(fixture)).contract);
  const [gov,dex,futures,lending,gate,launch,hub,router,child]=services;
  await wait(hub.configureGraph(router.target,child.target,child.target,ZeroAddress,ZeroAddress));
  await wait(child.configureGraph(ZeroAddress,ZeroAddress,ZeroAddress,hub.target,ZeroAddress));
  await wait(router.configureGraph(ZeroAddress,ZeroAddress,ZeroAddress,ZeroAddress,dex.target));
  const targets=[dex.target,futures.target,lending.target,gate.target,launch.target,hub.target];
  const args=[gov.target,await guardian.getAddress(),targets,1,E];
  const old=(await deploy(previous,args)).receipt;
  const full=(await deploy(current,args)).receipt;
  targets[3]=ZeroAddress;
  const {contract:relay,receipt:partial}=await deploy(current,args);
  for(const service of [dex,futures,lending,gate,launch,hub])await wait(service.configure(relay.target));
  await wait(futures.unsetMarket());
  await wait(lending.unsetMarket());
  const deadline=(await node.getBlock('latest')).timestamp+120;
  const restrict=(scope,epoch,nonce)=>relay.connect(guardian).restrict(scope,epoch,nonce,E,deadline);
  await assert.rejects(relay.bundleCommitment());
  await assert.rejects(restrict(1,1,0));
  await assert.rejects(restrict(2,1,0));
  await assert.rejects(restrict(3,1,0));
  assert.equal(await relay.incidentNonce(),0n);
  await wait(restrict(0,1,0));
  await wait(restrict(5,1,1));
  await wait(restrict(6,1,2));
  assert.ok(await dex.paused() && await launch.paused() && await hub.paused());
  console.log('PASS missing Gate and unregistered markets preserve independent restrictions and incident nonce');

  const hash=keccak256(await node.getCode(gate.target));
  const govern=(name,args)=>gov.governanceCall(relay.target,relay.interface.encodeFunctionData(name,args));
  await assert.rejects(relay.connect(guardian).bindPayout(gate.target,hash,1));
  await assert.rejects(govern('bindPayout',[gate.target,E,1]));
  await wait(govern('bindPayout',[gate.target,hash,1]));
  await assert.rejects(govern('bindPayout',[gate.target,hash,2]));
  await assert.rejects(restrict(3,1,3));
  await wait(restrict(3,2,3));
  const commitment=await relay.creatorRecoveryCommitment();
  const recovery=[commitment,2,4,1,await gate.epoch(),0,E,deadline];
  await wait(govern('recoverCreator',[recovery]));
  assert.equal(await gate.held(),false);
  assert.equal(await relay.incidentNonce(),5n);
  await assert.rejects(govern('recoverCreator',[recovery]));
  assert.equal(await launch.paused(),true);
  assert.equal(await hub.paused(),true);
  console.log('PASS one-time Governance Gate binding, stale epoch rejection and scoped recovery');

  await rpc('anvil_mine',['0x4']);
  const genesis=(await rpc('eth_getBlockByNumber',['0x0',false])).hash;
  const pin=async (r,tag)=>relay.interface.decodeFunctionResult('creatorRecoveryCommitment',
    await r('eth_call',[{to:relay.target,data:relay.interface.encodeFunctionData('creatorRecoveryCommitment')},tag]))[0];
  const expected=await relay.creatorRecoveryCommitment();
  const one={operator:'Anvil',endpoint,rpc};
  await assert.rejects(checkRecovery({witnesses:[one,{...one,operator:'alias'}],chainId:97,genesis,expected,read:pin}),/independent/);
  let simulationCalled=false;
  // The second observation is fault-injected against a real Anvil read, never counted as independent operational RPC.
  const mismatch={operator:'fixture witness',endpoint:'http://127.0.0.1:18625',
    rpc:async (method,params)=>method==='eth_call'?E:rpc(method,params)};
  await assert.rejects(checkRecovery({witnesses:[one,mismatch],chainId:97,genesis,expected,read:pin,
    simulate:async()=>{simulationCalled=true;return true;}}),/disagree/);
  assert.equal(simulationCalled,false);
  console.log('PASS duplicate RPC origin and divergent recovery evidence fail closed');
  console.log(JSON.stringify({old:String(old.gasUsed),full:String(full.gasUsed),partial:String(partial.gasUsed)}));
} finally {node.destroy();}
