// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as e from '../../dex/node_modules/ethers/lib.esm/index.js';

const endpoint=process.argv[2];
assert.match(endpoint,/^http:\/\/127\.0\.0\.1:\d+$/);
const node=new e.JsonRpcProvider(endpoint,97,{staticNetwork:true,batchMaxCount:1,cacheTimeout:-1});
const rpc=(method,params=[])=>node.send(method,params);
const base='lqc-system-e2e-32-stage113-z', intent='lqc-system-e2e-32-stage117-e-14-8';
const E=e.parseEther, evidence=e.id('118-G-02.5 local emergency');
const artifact=(name,stage=base,file=name)=>JSON.parse(readFileSync(new URL(
  '../../'+stage+'/out/'+file+'.sol/'+name+'.json',import.meta.url)));
const wait=async promise=>{const receipt=await (await promise).wait();assert.equal(receipt.status,1);return receipt;};
const now=async()=>Number((await node.getBlock('latest')).timestamp);
const advance=async timestamp=>{await rpc('evm_setNextBlockTimestamp',[timestamp]);await rpc('anvil_mine',['0x1']);};
const attach=(name,address,signer,stage)=>new e.Contract(address,artifact(name,stage).abi,signer);

async function run(){
  assert.equal(await rpc('eth_chainId'),'0x61');
  assert.match(await rpc('web3_clientVersion'),/anvil/i);
  const [g,relayer,guardian,buyer,secondBuyer]=await Promise.all(
    [0,1,2,3,4].map(index=>node.getSigner(index)));
  const [gov,guardianAddress,user,user2]=await Promise.all(
    [g,guardian,buyer,secondBuyer].map(signer=>signer.getAddress()));
  const wallet=e.getCreateAddress({from:await relayer.getAddress(),nonce:0});
  async function deploy(name,args=[],stage=base,file=name,signer=g){
    const a=artifact(name,stage,file);
    const c=await new e.ContractFactory(a.abi,a.bytecode.object,signer).deploy(...args);
    await wait(c.deploymentTransaction());
    return c;
  }
  const token=await deploy('MockERC20',['Collateral','COL']);
  const payment=await deploy('MockERC20',['Payment','PAY']);
  const risk=await deploy('LQCRiskRegistry',[gov,guardianAddress],intent);
  const dex=await deploy('LQCDexRegistry',[gov],intent);
  const router=await deploy('LQCExecutionRouter',[dex.target,risk.target],intent);
  const records=await deploy('LQCExecutionReceipt',[gov],intent);
  const solvers=await deploy('LQCSolverRegistry',[payment.target,gov,guardianAddress,E('1'),E('100')],intent);
  const bonds=await deploy('LQCSolverBondVault',[gov,guardianAddress,payment.target,token.target,solvers.target],intent);
  const assignment=await deploy('LQCSolverAssignment',[gov,bonds.target],intent);
  const reputation=await deploy('LQCSolverReputation',[solvers.target,gov,5000],intent);
  const nonce=await g.getNonce('pending');
  const at=offset=>e.getCreateAddress({from:gov,nonce:nonce+offset});
  const escrow=await deploy('LQCSignedIntentEscrow',[at(3)],intent);
  const internal=await deploy('LQCInternalSolver',[at(2),router.target],intent);
  const binding=await deploy('LQCIntentSolverBinding',[at(3),internal.target,escrow.target,records.target],intent);
  const hub=await deploy('LQCCompetitiveIntentHub',[escrow.target,binding.target,assignment.target,solvers.target,
    bonds.target,reputation.target,gov,wallet],intent);

  const fixtures=[];
  for(let i=0;i<4;i++)fixtures.push(await deploy('ServiceFixture',[],'stage118-g-02-4'));
  const [governance,futures,lending,launch]=fixtures;
  const relay=await deploy('LQCServiceEmergencyRelay',[governance.target,guardianAddress,
    [risk.target,futures.target,lending.target,e.ZeroAddress,launch.target,hub.target],1,evidence],
    'stage118-g-02-4','LQCServiceEmergencyRelay',relayer);
  assert.equal(relay.target,wallet);
  assert.equal(await escrow.intentHub(),hub.target);
  assert.equal(await hub.escrow(),escrow.target);

  const deadline=(await now())+120;
  const cancellation=e.id('signed escrow cancellation'), expiration=e.id('signed escrow expiration');
  await wait(payment.mint(user,E('3')));
  await wait(payment.connect(buyer).approve(escrow.target,E('3')));
  await assert.rejects(escrow.connect(buyer).lockSignedFor.staticCall(cancellation,user,payment.target,E('1'),0,deadline));
  // Production locking and settlement are atomic. Seed pending slots solely to exercise
  // recovery of a pre-existing balance through the real Signed Intent Escrow bytecode.
  await rpc('anvil_impersonateAccount',[hub.target]);
  await rpc('anvil_setBalance',[hub.target,e.toQuantity(E('1'))]);
  try {
    const fixtureHub=new e.JsonRpcSigner(node,hub.target);
    await wait(escrow.connect(fixtureHub).lockSignedFor(cancellation,user,payment.target,E('1'),0,deadline));
    await wait(escrow.connect(fixtureHub).lockSignedFor(expiration,user,payment.target,E('2'),1,deadline));
  } finally {
    await rpc('anvil_stopImpersonatingAccount',[hub.target]);
  }
  assert.equal(await payment.balanceOf(escrow.target),E('3'));
  assert.equal(await payment.balanceOf(user),0n);
  await wait(relay.connect(guardian).restrict(6,1,0,evidence,(await now())+60));
  assert.equal(await hub.executionPaused(),true);
  await assert.rejects(escrow.connect(secondBuyer).cancelAndRefund.staticCall(cancellation));
  await wait(escrow.connect(buyer).cancelAndRefund(cancellation));
  assert.equal(await payment.balanceOf(user),E('1'));
  assert.equal((await escrow.escrows(cancellation)).amount,0n);
  await assert.rejects(escrow.connect(buyer).cancelAndRefund.staticCall(cancellation));
  await assert.rejects(escrow.connect(secondBuyer).expireAndRefund.staticCall(expiration));

  const thirdPartyBefore=await payment.balanceOf(user2);
  await advance(deadline+1);
  await wait(escrow.connect(secondBuyer).expireAndRefund(expiration));
  assert.equal(await payment.balanceOf(user2),thirdPartyBefore);
  assert.equal(await payment.balanceOf(user),E('3'));
  assert.equal(await payment.balanceOf(escrow.target),0n);
  assert.equal((await escrow.escrows(expiration)).amount,0n);
  await assert.rejects(escrow.connect(secondBuyer).expireAndRefund.staticCall(expiration));
  assert.equal(await hub.executionPaused(),true);
  console.log('PASS actual Signed Intent Escrow: owner cancellation, expiry refund to original depositor and replay prevention under Relay halt');
}
try {await run();} finally {node.destroy();}
