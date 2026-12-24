// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as ethers from '../../dex/node_modules/ethers/lib.esm/index.js';
import {sponsorshipSigningPayload} from '../../lqc-system-e2e-32-stage117-e-15/app/sponsored-relay.mjs';
import {encodeHeader,encodeReceipt} from '../../lqc-system-e2e-32-stage118-e-01/indexed-trie.mjs';
import {proofAt} from '../../lqc-system-e2e-32-stage118-e-04/proof-nodes.mjs';

const endpoint=process.argv[2];
assert.match(endpoint,/^http:\/\/127\.0\.0\.1:\d+$/);
const node=new ethers.JsonRpcProvider(endpoint,97,{staticNetwork:true,batchMaxCount:1,cacheTimeout:-1});
const rpc=(method,params=[])=>node.send(method,params);
const root=new URL('../../',import.meta.url);
const read=path=>JSON.parse(readFileSync(new URL(path,root)));
const prior='lqc-system-e2e-32-stage118-e-04';
const previousSpace='lqc-system-e2e-32-stage118-g-01/candidate-artifacts/';
const current='stage118-g-02';
const E=ethers.parseEther;
const owner=new ethers.Wallet(ethers.id('118-G-02.1 isolated Creator account'));
const GAS=2_500_000n, PRICE=2_000_000_000n, COST=GAS*PRICE, NATIVE_USD=10_000n;
const txOptions={gasLimit:GAS,gasPrice:PRICE,type:0};
const proofOptions={gasLimit:4_000_000};
const now=async()=>Number((await node.getBlock('latest')).timestamp);
const one=(target,data)=>[{to:target,value:0n,data}];
const sign=digest=>owner.signingKey.sign(digest).serialized;
const fee=r=>BigInt(r.gasUsed)*BigInt(r.effectiveGasPrice);
function artifact(name,stage=prior,file=name){
  return read(`${stage}/out/${file}.sol/${name}.json`);
}
const use=(name,address,signer=node,stage=prior,file=name)=>new ethers.Contract(address,artifact(name,stage,file).abi,signer);
async function receipt(hash){
  for(let i=0;i<40;i++){
    const r=await rpc('eth_getTransactionReceipt',[hash]);
    if(r)return r;
    await new Promise(r=>setTimeout(r,25));
  }
  throw Error('Anvil receipt missing');
}
async function mined(tx,status='0x1'){
  const r=await receipt((await tx).hash);
  assert.equal(r.status,status,r.transactionHash);
  return r;
}
async function buildProof(relay,r){
  const index=Number(BigInt(r.transactionIndex));
  const block=await rpc('eth_getBlockByNumber',[r.blockNumber,false]);
  const receipts=await Promise.all(block.transactions.map(receipt));
  const raws=await Promise.all(block.transactions.map(hash=>rpc('eth_getRawTransactionByHash',[hash])));
  const enc=receipts.map(encodeReceipt);
  const find=name=>Math.max(r.logs.findIndex(log=>log.topics[0]===relay.interface.getEvent(name).topicHash),0);
  return {height:r.blockNumber,index,header:encodeHeader(block),transaction:raws[index],
    unsignedTransaction:ethers.Transaction.from(raws[index]).unsignedSerialized,transactionNodes:proofAt(raws,index),
    receipt:enc[index],receiptNodes:proofAt(enc,index),previousReceipt:index===0?'0x':enc[index-1],
    previousNodes:index===0?[]:proofAt(enc,index-1),reserveLog:find('SponsorshipReserved'),resultLog:find('SponsoredResult')};
}
const parse=(contract,event,r)=>r.logs.filter(log=>log.address.toLowerCase()===contract.target.toLowerCase()&&
  log.topics[0]===contract.interface.getEvent(event).topicHash).map(log=>contract.interface.parseLog(log).args);

async function run(){
  assert.equal(await rpc('eth_chainId'),'0x61');
  assert.match(await rpc('web3_clientVersion'),/anvil/i);
  const [gov,payer,guardian,proofOperator,finance,risk,treasury,batch,legacyAttestor,exitAttestor]=await rpc('eth_accounts');
  const [g,p,guard,proofSigner,f,r,t,,legacySigner,exitSigner]=await Promise.all(
    [gov,payer,guardian,proofOperator,finance,risk,treasury,batch,legacyAttestor,exitAttestor].map(a=>node.getSigner(a)));
  const metrics={};
  async function deploy(a,args=[],label){
    const factory=new ethers.ContractFactory(a.abi,a.bytecode.object??a.bytecode,g);
    const contract=await factory.deploy(...args);
    const row=await mined(contract.deploymentTransaction());
    if(label){
      const code=await node.getCode(contract.target);
      metrics[label]={gas:String(BigInt(row.gasUsed)),runtimeBytes:ethers.dataLength(code),
        initcodeBytes:ethers.dataLength(contract.deploymentTransaction().data)};
    }
    return contract;
  }
  const codehash=async x=>ethers.keccak256(await node.getCode(x.target));
  const token=await deploy(artifact('MockERC20'),['Fixture Creator','FCR']);
  const factory=await deploy(artifact('LQCAccountFactory'));
  await mined(factory.create(owner.address,ethers.ZeroAddress,ethers.ZeroAddress,ethers.ZeroHash));
  const account=use('LQCSmartAccount',await factory.predict(owner.address,ethers.ZeroAddress,ethers.ZeroAddress,ethers.ZeroHash));
  const primary=await deploy(artifact('LocalQuote')), witness=await deploy(artifact('LocalQuote'));
  await mined(primary.setPrice(E(String(NATIVE_USD))));
  await mined(witness.setPrice(E(String(NATIVE_USD))));
  const nativeGuard=await deploy(artifact('LQCGaslessNativePriceGuard'),[primary.target,witness.target,500]);
  const legacy=await deploy(artifact('LQCCreatorRewardVault','lqc-system-e2e-32-stage107-candidate'),[treasury,finance,gov]);
  const vault=await deploy(artifact('CreatorSpaceVault',current),[treasury,finance,gov,legacy.target,legacyAttestor],'newVault');
  const recover=await deploy(artifact('RecoveryFixture',current,'CreatorIntegration.t'));
  await mined(vault.configurePayoutGate(risk,recover.target));
  const gate=use('LQCPayoutGate',await vault.payoutGate(),r,'lqc-system-e2e-32-stage107-candidate');
  await mined(recover.resume(gate.target));
  const adapter=await deploy(artifact('LQCGaslessSpaceCreatorAdapter',current),
    [vault.target,factory.target,primary.target,batch],'newAdapter');
  await mined(vault.bindPayoutExecutor(adapter.target));
  const spaces=await deploy(read(previousSpace+'LQCCreatorSpaces.json'),[gov,proofOperator,vault.target,exitAttestor]);
  await mined(vault.bindSpaceRegistry(spaces.target));
  await mined(vault.setAsset(token.target,true));
  await assert.rejects(vault.setPaymentsEnabled.staticCall(true));
  await mined(vault.connect(legacySigner).setLegacyClearance(ethers.id('local-only legacy review')));
  await mined(vault.setPaymentsEnabled(true));
  const campaign=await spaces.campaign(1);
  await mined(token.mint(treasury,E('100')));
  await mined(token.connect(t).approve(vault.target,E('100')));
  await mined(vault.connect(t).fund(campaign,2,token.target,E('100')));
  async function accountCall(name,args){
    const calls=one(spaces.target,spaces.interface.encodeFunctionData(name,args));
    const auth={callsHash:await account.callsHash(calls),executor:gov,nonce:await account.nonce(),
      epoch:await account.epoch(),deadline:(await now())+120,maxGasPrice:PRICE};
    return mined(account.connect(g).execute(calls,auth,sign(await account.executionDigest(auth)),txOptions));
  }
  const manager=new ethers.Wallet(ethers.id('118-G-02.1 isolated Manager'));
  await rpc('anvil_impersonateAccount',[manager.address]);
  await rpc('anvil_setBalance',[manager.address,'0x56bc75e2d63100000']);
  const managerSigner=await node.getSigner(manager.address).catch(()=>new ethers.JsonRpcSigner(node,manager.address));
  const registrationDeadline=(await now())+500;
  const managerDigest=await spaces.registrationDigest(manager.address,1,true,registrationDeadline);
  await mined(spaces.registerManager(manager.address,1,registrationDeadline,manager.signingKey.sign(managerDigest).serialized));
  const registration=await spaces.registrationDigest(account.target,1,false,registrationDeadline);
  await accountCall('applyCreator',[1,registrationDeadline,sign(await account.signatureDigest(registration))]);
  await mined(spaces.connect(managerSigner).approveCreator(account.target,1));
  await accountCall('activateCreator',[1]);

  const policy=await deploy(artifact('LQCGaslessPolicy'),[gov,guardian,97,E('1'),COST,COST*20n,5]);
  const relay=await deploy(artifact('LQCSponsoredRelay'),[gov,guardian,factory.target,policy.target,primary.target]);
  await mined(policy.beginOwnershipTransfer(relay.target));
  await mined(relay.acceptPolicy());
  await mined(relay.setToken(token.target,true));
  await mined(relay.setSponsor(payer,COST*20n));
  await mined(relay.setSettlementAuthority(await relay.proofSettlement()));
  await mined(relay.setMonthlyPolicy(nativeGuard.target,E('1000'),E('100'),E('50')));
  const registry=await deploy(artifact('LQCGaslessServiceRegistry'),[gov]);
  const adapterHash=await codehash(adapter);
  await mined(registry.bind(adapter.target,adapter.interface.getFunction('claim').selector,adapter.target,adapterHash,adapterHash));
  await mined(relay.setExtensionTarget(adapter.target,true));
  await mined(relay.bindExtensions(registry.target,await codehash(registry)));
  await mined(relay.resume());
  const module=use('LQCGaslessProofSettlement',await relay.proofSettlement(),proofSigner);
  const managerBudget=use('LQCGaslessBudgetManager',await relay.budgetManager());
  const costs=use('LQCGaslessCostSettlement',await relay.costSettlement());

  async function grant(label,amount){
    const source=ethers.id(label), scoped=vault.connect(f);
    const id=await scoped.confirm.staticCall(source,campaign,2,token.target,account.target,amount);
    await mined(scoped.confirm(source,campaign,2,token.target,account.target,amount));
    return {id,asset:token.target,recipient:account.target,amount,nonce:await vault.payoutNonce(account.target),
      deadline:(await now())+300};
  }
  async function approve(request){
    await mined(vault.connect(f).approvePayout(request));
    return vault.payoutDigest(request);
  }
  async function permit(digest){
    await mined(gate.permitWithEvidence(digest,await gate.policyVersion(),await gate.epoch(),
      ethers.id('fixture independent risk evidence'),(await now())+110));
  }
  async function signed(request,signature){
    const payoutSignature=signature??sign(await account.signatureDigest(await vault.payoutDigest(request)));
    const calls=one(adapter.target,adapter.interface.encodeFunctionData('claim',[request,payoutSignature]));
    const auth={callsHash:await account.callsHash(calls),executor:relay.target,nonce:await account.nonce(),
      epoch:await account.epoch(),deadline:(await now())+110,maxGasPrice:PRICE};
    const digest=await account.executionDigest(auth), executionSignature=sign(digest);
    const sponsorship={account:account.target,payer,token:token.target,maxTokenAmount:request.amount,
      executionDigest:digest,executionSignatureHash:ethers.keccak256(executionSignature),maxExecutionGas:'1500000',
      maxGas:GAS,maxGasPrice:PRICE,maxCost:COST,policyVersion:await relay.policyVersion()};
    const payload=sponsorshipSigningPayload(ethers,97,relay.target,sponsorship,auth.epoch);
    return [calls,auth,executionSignature,sponsorship,sign(await account.signatureDigest(payload.digest))];
  }
  const sponsor=args=>relay.connect(p).sponsor(...args,txOptions);
  const checkStatic=args=>relay.connect(p).sponsor.staticCall(...args,txOptions);
  async function settle(tx){
    const evidence=await buildProof(relay,tx);
    await rpc('anvil_mine',['0x1']);
    const proof=await mined(module.settle(evidence,proofOptions));
    assert.equal(await relay.settledReceipt(tx.transactionHash),true);
    await assert.rejects(module.settle.staticCall(evidence));
    return proof;
  }
  const first=await grant('space claim success',E('20'));
  await assert.rejects(checkStatic(await signed(first)));
  const firstDigest=await approve(first);
  await assert.rejects(checkStatic(await signed(first)));
  await permit(firstDigest);
  await assert.rejects(checkStatic(await signed(first,'0x1234')));
  await accountCall('requestExit',[1]);
  assert.equal(await spaces.creatorStatus(account.target),3n);
  await assert.rejects(spaces.connect(exitSigner).attestExit.staticCall(account.target,1,ethers.id('early')));
  const firstReceipt=await mined(sponsor(await signed(first)));
  assert.equal(parse(relay,'SponsoredResult',firstReceipt)[0].success,true);
  assert.equal(parse(vault,'Paid',firstReceipt)[0].amount,E('20'));
  assert.equal(await vault.payoutNonce(account.target),1n);
  assert.equal(await token.balanceOf(account.target),E('20'));
  assert.equal(await vault.accounted(token.target),E('80'));
  const firstProof=await settle(firstReceipt);
  console.log('PASS actual Relay → Smart Account → Creator Adapter → Space Vault and inclusion proof');

  const second=await grant('space claim failure then recovery',E('25'));
  const priorDigest=await approve(second);
  await permit(priorDigest);
  await mined(token.setShortCredit(true));
  const failure=await mined(sponsor(await signed(second)));
  assert.equal(parse(relay,'SponsoredResult',failure)[0].success,false);
  assert.equal(parse(vault,'Paid',failure).length,0);
  assert.equal((await vault.rewards(second.id)).paid,false);
  assert.equal(await vault.payoutNonce(account.target),1n);
  assert.equal(await token.balanceOf(account.target),E('20'));
  assert.equal(await vault.accounted(token.target),E('80'));
  const failedProof=await settle(failure);
  const month=await managerBudget.monthAt(await now());
  assert.equal(await managerBudget.pendingUsdE18(),0n);
  assert.equal(await managerBudget.monthlyCapUsdE18(),E('1000'));
  const approvedCost=(fee(firstReceipt)+fee(failure))*NATIVE_USD;
  assert.equal(await managerBudget.monthlySpentUsdE18(month),approvedCost);
  assert.ok(fee(firstProof)+fee(failedProof)>0n);
  assert.equal(await vault.accounted(token.target),E('80'));
  console.log('PASS internal failure preserves principal/nonce and records only its network fee; proof sender fees sit outside the USD cap');

  await mined(token.setShortCredit(false));
  const priorEnvelope=await signed(second);
  const priorSignature=sign(await account.signatureDigest(priorDigest));
  await mined(relay.connect(guard).pause());
  await mined(gate.setHold(true));
  await assert.rejects(checkStatic(priorEnvelope));
  await mined(relay.resume());
  await mined(recover.resume(gate.target));
  await assert.rejects(checkStatic(priorEnvelope));
  await assert.rejects(checkStatic(await signed(second)));
  await mined(vault.setPaymentsEnabled(false));
  await mined(vault.setPaymentsEnabled(true));
  await mined(vault.connect(f).revokePayout(second.id));
  const renewed=await approve(second);
  assert.notEqual(renewed,priorDigest);
  await permit(renewed);
  await assert.rejects(checkStatic(await signed(second,priorSignature)));
  const recovered=await mined(sponsor(await signed(second)));
  assert.equal(parse(relay,'SponsoredResult',recovered)[0].success,true);
  assert.equal(await token.balanceOf(account.target),E('45'));
  const recoveredProof=await settle(recovered);
  console.log('PASS Relay and Gate stop/recovery requires fresh approvals and rejects stale policy and payout signatures');

  const monthlyBeforeOuter=await managerBudget.monthlySpentUsdE18(month);
  const outer=await mined(sponsor(priorEnvelope),'0x0');
  const outerEvidence=await buildProof(relay,outer);
  await rpc('anvil_mine',['0x1']);
  const archive=await mined(module.archiveHeader(outerEvidence.height,outerEvidence.header));
  const outerProof=await settle(outer);
  assert.equal(await costs.unpricedOuterWei(),fee(outer));
  assert.equal(await managerBudget.monthlySpentUsdE18(month),monthlyBeforeOuter);
  assert.equal(await vault.accounted(token.target),E('55'));
  assert.ok(fee(archive)+fee(outerProof)>0n);
  console.log('PASS outer revert fee is recorded without a Creator payout or monthly USD debit');

  const cutoff=await spaces.exitCutoff(account.target);
  await rpc('evm_setNextBlockTimestamp',[Number(cutoff)]);
  await rpc('anvil_mine',['0x1']);
  await assert.rejects(accountCall('completeExit',[1]));
  assert.equal(await spaces.occupied(1),1n);
  await mined(spaces.connect(exitSigner).attestExit(account.target,1,ethers.keccak256(ethers.concat([
    firstReceipt.transactionHash,recovered.transactionHash,firstProof.transactionHash,recoveredProof.transactionHash,
  ]))));
  await accountCall('completeExit',[1]);
  assert.equal((await spaces.members(account.target))[0],0n);
  assert.equal(await spaces.occupied(1),0n);
  console.log('PASS final payout and independent exit attestation precede wallet removal');

  await deploy(read(previousSpace+'CreatorSpaceVault.json'),[treasury,finance,gov,legacy.target,legacyAttestor],'priorVault');
  await deploy(artifact('LQCGaslessCreatorAdapter'),[legacy.target,factory.target,primary.target],'priorAdapter');
  await deploy(read(previousSpace+'SpaceExecutionBatch.json'),[batch,vault.target],'priorBatch');
  const oldGas=['priorVault','priorAdapter','priorBatch'].reduce((sum,key)=>sum+BigInt(metrics[key].gas),0n);
  const newGas=BigInt(metrics.newVault.gas)+BigInt(metrics.newAdapter.gas);
  for(const item of Object.values(metrics))assert.ok(item.runtimeBytes<=24576&&item.initcodeBytes<=49152);
  console.log(JSON.stringify({metrics,oldGas:String(oldGas),newGas:String(newGas),deltaGas:String(newGas-oldGas),
    gas:{success:firstReceipt.gasUsed,failed:failure.gasUsed,settleSuccess:firstProof.gasUsed,settleFailed:failedProof.gasUsed,outer:outer.gasUsed,archive:archive.gasUsed,settleOuter:outerProof.gasUsed},
    preservedCandidateSlots:24,combinedCandidateSlots:23,legacyOuterFeeAndArchiveIncludedInCap:false,
    proofSenderFeesIncludedInCap:false}));
  console.log('PASS replacement creation gas and code-size bounds');
}
try {await run();}catch(error){console.error(error.shortMessage??error.message,error.data??'');console.error(error.stack?.split('\n').slice(-5).join('\n'));process.exitCode=1;}finally{node.destroy();}
