// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFileSync, mkdtempSync, chmodSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openMonthlyAdmission} from '../../stage118-g-02-2/app/monthly-admission.mjs';
import {openCostWallet} from '../app/cost-wallet.mjs';
import * as ethers from '../../dex/node_modules/ethers/lib.esm/index.js';
import {sponsorshipSigningPayload} from '../../lqc-system-e2e-32-stage117-e-15/app/sponsored-relay.mjs';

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
const dedicated=new ethers.Wallet(ethers.id('118-G-02.3 isolated cost wallet'));
const directory=mkdtempSync(join(tmpdir(),'lqc-cost-wallet-'));
const path=join(directory,'ledger.sqlite');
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
const parse=(contract,event,r)=>r.logs.filter(log=>log.address.toLowerCase()===contract.target.toLowerCase()&&
  log.topics[0]===contract.interface.getEvent(event).topicHash).map(log=>contract.interface.parseLog(log).args);

async function run(){
  assert.equal(await rpc('eth_chainId'),'0x61');
  assert.match(await rpc('web3_clientVersion'),/anvil/i);
  const [gov,,guardian,proofOperator,finance,risk,treasury,batch,legacyAttestor,exitAttestor]=await rpc('eth_accounts');
  const payer=dedicated.address;
  await rpc('anvil_setBalance',[payer,ethers.toQuantity(E('1'))]);
  const [g,f,r,t,legacySigner]=await Promise.all(
    [gov,finance,risk,treasury,legacyAttestor].map(a=>node.getSigner(a)));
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
  const module=use('LQCGaslessProofSettlement',await relay.proofSettlement());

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
  const reward=await grant('02.3 actual sponsored payout',E('20'));
  await permit(await approve(reward));
  const args=await signed(reward);
  const request={to:relay.target,data:relay.interface.encodeFunctionData('sponsor',args),
    nonce:0,gasLimit:GAS,gasPrice:PRICE};
  const profile={chainId:97,genesis:(await rpc('eth_getBlockByNumber',['0x0',false])).hash,
    relay:{address:relay.target,hash:await codehash(relay)},
    proof:{address:module.target,hash:await codehash(module)},
    nativeQuote:{address:nativeGuard.target,hash:await codehash(nativeGuard)},
    relayAbi:relay.interface.fragments,proofAbi:module.interface.fragments,maxGasPrice:PRICE,
    maxGas:{execution:GAS,proof:GAS,header:GAS},payers:{execution:[payer],proof:[],header:[]}};
  const password='02.3 synthetic Anvil only';
  const encryptedWallet=await dedicated.encrypt(password);
  const options={path,profile,rpc,attestQuoteSources:async()=>true};
  const config={...options,encryptedWallet,password};
  await assert.rejects(openCostWallet(config),{code:'ENOENT'});
  const budget=openMonthlyAdmission(options);
  budget.close();
  chmodSync(path,0o600);
  let signer=await openCostWallet(config);
  try {
    assert.equal(signer.payer,payer);
    assert.equal(signer.signTransaction,undefined);
    assert.equal(signer.sendTransaction,undefined);
    await assert.rejects(signer.signOperatingTransaction({...request,gasLimit:GAS+1n}),/gas envelope/);
    console.log('PASS signing requires a provisioned budget and admitted transaction');

    const lock=new DatabaseSync(path);
    try {
      lock.exec('BEGIN IMMEDIATE');
      await assert.rejects(signer.signOperatingTransaction(request),/database is locked/);
    } finally {
      lock.exec('ROLLBACK');
      lock.close();
    }
    assert.equal(await rpc('eth_getTransactionCount',[payer,'pending']),'0x0');
    console.log('PASS database write outage fails closed');

    const secondSigner=await openCostWallet(config);
    let submittable;
    try {
      const results=await Promise.allSettled([signer,secondSigner].map(service=>service.signOperatingTransaction(request)));
      assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
      assert.match(results.find(result=>result.status==='rejected').reason.message,/UNIQUE/);
      submittable=results.find(result=>result.status==='fulfilled').value;
    } finally {
      secondSigner.close();
    }
    const tx=ethers.Transaction.from(submittable.raw);
    assert.equal(tx.from,payer);
    assert.equal(tx.to,relay.target);
    console.log('PASS concurrent signers issue only one transaction for the same reservation');

    signer.close();
    signer=await openCostWallet(config);
    const pending=await signer.recover(submittable.operation);
    assert.equal(pending.status,'PENDING_FINALITY');
    assert.equal(pending.hash,submittable.hash);
    assert.equal(await rpc('eth_getTransactionCount',[payer,'pending']),'0x0');
    await assert.rejects(signer.signOperatingTransaction(request),/UNIQUE/);
    const hash=await rpc('eth_sendRawTransaction',[submittable.raw]);
    const result=await receipt(hash);
    assert.equal(result.status,'0x1');
    assert.equal(parse(relay,'SponsoredResult',result)[0].success,true);
    assert.equal(await token.balanceOf(account.target),E('20'));
    await rpc('anvil_mine',['0x4']);
    const settled=await signer.recover(submittable.operation);
    assert.equal(settled.status,'CONFIRMED');
    assert.equal(settled.chargedUsdE18,fee(result)*NATIVE_USD);
    signer.close();
    signer=await openCostWallet(config);
    assert.equal((await signer.recover(submittable.operation)).status,'ALREADY_RECONCILED');
    assert.equal(await rpc('eth_getTransactionCount',[payer,'pending']),'0x1');
    console.log('PASS restart recovers the actual Relay payout and cost without resending or charging twice');
  } finally {
    signer.close();
  }
}
try {await run();}
finally {node.destroy();rmSync(directory,{recursive:true,force:true});}
