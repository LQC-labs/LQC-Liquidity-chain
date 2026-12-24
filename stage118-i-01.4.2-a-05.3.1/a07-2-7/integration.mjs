// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

import * as E from '../../dex/node_modules/ethers/lib.esm/index.js';
import {encodeHeader,encodeReceipt,proofAt} from '../../lqc-system-e2e-32-stage118-e-04/proof-nodes.mjs';

const endpoint=process.argv[2];
assert.match(endpoint,/^http:\/\/127\.0\.0\.1:\d+$/);
const provider=new E.JsonRpcProvider(endpoint,31337,{staticNetwork:true,cacheTimeout:-1});
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const Z=E.ZeroAddress;
const inventory=JSON.parse(readFileSync(new URL('deployment-inventory.json',import.meta.url)));
const evidence=[...inventory.direct,...inventory.internal].map(r=>({...r,name:r.contract,initcodeWithStaticArguments:r.initcodeBytesWithArguments}));
const artifact=name=>{
  const prefix=['LQCServiceRevenueLedger','LQCServiceRevenueProof'].includes(name)?'out/src/':'out/';
  return JSON.parse(readFileSync(new URL(`${prefix}${name}.sol/${name}.json`,import.meta.url)));
};
const rows=[];
try{
  assert.equal(await provider.send('eth_chainId',[]),'0x7a69');
  assert.match(await provider.send('web3_clientVersion',[]),/anvil/i);
  const [sender,treasury,finance,attestor,risk,operator,reporter,reviewer,executor,guard]=
    await Promise.all(Array.from({length:10},(_,index)=>provider.getSigner(index)));
  const send=async tx=>{const r=await (await tx).wait();assert.equal(r.status,1);return r;};
  async function deploy(name,args=[],kind='direct'){
    const art=artifact(name), factory=new E.ContractFactory(art.abi,art.bytecode.object,sender);
    const tx=await factory.getDeployTransaction(...args);
    const nonce=await provider.getTransactionCount(sender.address);
    const predicted=E.getCreateAddress({from:sender.address,nonce});
    const estimate=await provider.estimateGas({...tx,from:sender.address});
    const contract=await factory.deploy(...args);
    const receipt=await send(contract.deploymentTransaction());
    assert.equal(contract.target,predicted);
    if(kind!=='fixture'){
      const runtime=await provider.getCode(contract.target);
      const baseline=evidence.find(row=>row.name===name);
      if(baseline){
        assert.equal(E.dataLength(runtime),baseline.runtimeBytes);
        assert.equal(E.dataLength(tx.data),baseline.initcodeWithStaticArguments);
      }
      assert.ok(E.dataLength(runtime)<=24576&&E.dataLength(tx.data)<=49152);
      rows.push({name,mode:kind,address:contract.target,nonce,args,estimateGas:String(estimate),
        actualGas:String(receipt.gasUsed),runtimeBytes:E.dataLength(runtime),
        initcodeBytes:E.dataLength(tx.data),initcodeSha256:hash(E.getBytes(tx.data)),runtimeSha256:hash(E.getBytes(runtime))});
    }
    return contract;
  }
  const gov=await deploy('DeploymentFixture',[],'fixture');
  const fixture=()=>deploy('DeploymentFixture',[],'fixture');
  // Deploy fixture contracts in sequence so each local sender nonce is unambiguous.
  const f=[];
  for(let i=0;i<9;i++)f.push(await fixture());
  const [src,dx,fu,le,la,hub,rt,qb,sv]=f;
  await send(rt.link(dx.target,Z,Z,Z,Z));
  await send(qb.link(Z,Z,Z,Z,hub.target));
  await send(sv.link(Z,Z,Z,Z,hub.target));
  await send(hub.link(Z,rt.target,qb.target,sv.target,Z));
  const legacy=await deploy('LQCCreatorRewardVault',[treasury.address,finance.address,gov.target],'local-existing-fixture');
  const reservedLocal=E.getCreateAddress({from:guard.address,nonce:0});
  assert.equal(await provider.getCode(reservedLocal),'0x');
  const oldActivation=(await legacy.activationAuthority());
  assert.equal(oldActivation,gov.target);
  await send(gov.forward(legacy.target,legacy.interface.encodeFunctionData('configurePayoutGate',[risk.address,reservedLocal])));
  const oldGate=new E.Contract(await legacy.payoutGate(),artifact('LQCPayoutGate').abi,provider);
  const legacyGuardBefore=await Promise.all([oldGate.guardian(),oldGate.held(),oldGate.epoch(),oldGate.recoveryNonce(),provider.getCode(oldGate.target)]);
  const legacyBefore=await Promise.all([legacy.paymentsEnabled(),legacy.migrationSealed(),legacy.outstandingRewards(),
    legacy.payoutGate(),provider.getCode(legacy.target),provider.getBalance(legacy.target)]);
  const collateral=await deploy('MockERC20',['Local collateral','LC'],'fixture');
  const debt=await deploy('MockERC20',['Local debt','LD'],'fixture');
  const oracle=await deploy('LQCOracleManager',[gov.target,guard.address],'fixture');
  const c1=await deploy('LQCTestnetPriceFeed',[operator.address,8,100000000],'fixture');
  const c2=await deploy('LQCTestnetPriceFeed',[operator.address,18,E.parseEther('1')],'fixture');
  const d1=await deploy('LQCTestnetPriceFeed',[operator.address,8,100000000],'fixture');
  const d2=await deploy('LQCTestnetPriceFeed',[operator.address,18,E.parseEther('1')],'fixture');
  const marketRegistry=await deploy('LQCLendingMarketRegistry',[gov.target,guard.address,oracle.target]);
  const rate=await deploy('LQCFreshInterestRateModel',[gov.target,guard.address]);
  const index=await deploy('LQCFreshLendingInterestIndex',[operator.address,rate.target]);
  const core=await deploy('LQCLendingCore',[gov.target,marketRegistry.target,index.target]);
  const coreReceipt=await core.deploymentTransaction().wait();
  const liquidation=await deploy('LQCLiquidationEngine',[core.target]);
  const market=await marketRegistry.marketId(collateral.target,debt.target);
  const forward=(contract,method,args)=>send(gov.forward(contract.target,contract.interface.encodeFunctionData(method,args)));
  const connectionGas={};
  const record=async(name,tx)=>connectionGas[name]=String((await tx).gasUsed);
  await record('indexBindCore',send(index.connect(operator).setCore(core.target)));
  const rateConfig=[200,800,9000,8000,1000,true];
  await record('configureRate',forward(rate,'configureRate',[market,rateConfig]));
  await record('bindLiquidation',forward(core,'setLiquidationEngine',[liquidation.target]));
  for(const [asset,p,s] of [[collateral,c1,c2],[debt,d1,d2]]){
    await assert.rejects(oracle.connect(guard).configureAsset.staticCall(asset.target,p.target,s.target,120,500));
    await record(asset===collateral?'configureCollateralOracle':'configureDebtOracle',
      forward(oracle,'configureAsset',[asset.target,p.target,s.target,120,500]));
  }
  assert.equal(await liquidation.core(),core.target);
  assert.equal(await core.liquidationEngine(),liquidation.target);

  const marketInput=[collateral.target,debt.target,18,18,4000,7000,500,E.parseEther('1000'),E.parseEther('500'),
    E.parseEther('.01'),false];
  await record('registerDisabledMarket',forward(marketRegistry,'configureMarket',[marketInput]));
  await record('indexInitializeMarket',send(index.connect(operator).initializeMarket(market)));
  const start=BigInt(await provider.send('eth_blockNumber',[]))+64n;
  await record('configureFreshRevenue',forward(core,'configureFreshRevenue',[market,start]));
  const proof=await deploy('FreshMarketRevenueProof',[core.target,E.keccak256(await provider.getCode(core.target)),31337,
    E.id('local deployment proof fixture'),2,market,debt.target,treasury.address,
    1,[index.target,marketRegistry.target,collateral.target,coreReceipt.blockNumber,coreReceipt.blockHash,start]]);
  const proofHash=E.keccak256(await provider.getCode(proof.target));
  const economic=await deploy('EconomicReceiptRegistry',[attestor.address,proof.target,proofHash]);
  const ledger=await deploy('LQCServiceRevenueLedger',[reporter.address,finance.address,economic.target]);
  const ledgerHash=E.keccak256(await provider.getCode(ledger.target));
  const allocation=await deploy('LQCCreatorRevenueAllocation',[ledger.target,gov.target,reviewer.address,ledgerHash]);
  const batch=await deploy('SpaceFinanceBatchV3',[operator.address]);
  const vault=await deploy('CreatorSpaceVault',[treasury.address,batch.target,gov.target,legacy.target,attestor.address]);
  const spaces=await deploy('LQCCreatorSpaces',[gov.target,treasury.address,vault.target,attestor.address]);
  const relay=await deploy('LQCServiceEmergencyRelay',[gov.target,guard.address,[dx.target,fu.target,le.target,Z,la.target,hub.target],1,E.id('local lending fixture')]);
  const vaultHash=E.keccak256(await provider.getCode(vault.target));
  const allocationHash=E.keccak256(await provider.getCode(allocation.target));
  await record('ledgerProposeVerifier',send(ledger.connect(reporter).proposeVerifier(proof.target,proofHash)));
  await record('ledgerBindVerifier',send(ledger.connect(finance).bindVerifier(proof.target,proofHash)));
  await assert.rejects(economic.connect(finance).admit.staticCall(ledger.target,ledgerHash));
  assert.equal(await economic.ledgerCodeHash(ledger.target),E.ZeroHash);
  await record('admitLedger',send(economic.connect(attestor).admit(ledger.target,ledgerHash)));
  await record('ledgerProposeAllocator',send(ledger.connect(reporter).proposeAllocator(allocation.target,allocationHash)));
  await record('ledgerBindAllocator',send(ledger.connect(finance).bindAllocator(allocation.target,allocationHash)));
  const wrongEconomic=await deploy('EconomicReceiptRegistry',[attestor.address,proof.target,proofHash],'fixture');
  const wrongLedger=await deploy('LQCServiceRevenueLedger',[reporter.address,finance.address,wrongEconomic.target],'fixture');
  const wrongLedgerHash=E.keccak256(await provider.getCode(wrongLedger.target));
  await send(wrongLedger.connect(reporter).proposeVerifier(proof.target,proofHash));
  await send(wrongLedger.connect(finance).bindVerifier(proof.target,proofHash));
  await assert.rejects(economic.connect(attestor).admit.staticCall(wrongLedger.target,wrongLedgerHash));
  await assert.rejects(gov.forward.staticCall(vault.target,vault.interface.encodeFunctionData('bindAuthenticatedRevenue',
    [allocation.target,allocationHash,wrongLedger.target,wrongLedgerHash,proof.target,proofHash])));
  await record('vaultBindAuthenticatedRevenue',forward(vault,'bindAuthenticatedRevenue',[
    allocation.target,allocationHash,ledger.target,ledgerHash,proof.target,proofHash]));
  await record('batchBindVault',send(batch.connect(operator).bindVault(vault.target,vaultHash)));
  await record('vaultBindSpaceRegistry',forward(vault,'bindSpaceRegistry',[spaces.target]));
  assert.equal(await vault.authenticatedLedger(),ledger.target);
  assert.equal(await vault.authenticatedVerifier(),proof.target);
  assert.equal(await vault.revenueAllocation(),allocation.target);
  assert.equal(await allocation.ledger(),ledger.target);
  assert.equal(await ledger.economicReceipts(),economic.target);
  assert.equal(await economic.scopedVerifier(),proof.target);
  assert.equal(await economic.ledgerCodeHash(ledger.target),ledgerHash);
  assert.equal(await ledger.recordCount(),0n);
  assert.equal((await marketRegistry.getMarket(market)).enabled,false);

  const configGate=await forward(vault,'configurePayoutGate',[risk.address,relay.target]);
  const gateAddress=await vault.payoutGate();
  const gate=new E.Contract(gateAddress,artifact('LQCPayoutGate').abi,provider);
  const gateCode=await provider.getCode(gate.target);
  assert.notEqual(relay.target,reservedLocal);
  assert.equal(await relay.payout(),Z);
  await assert.rejects(gov.forward.staticCall(relay.target,relay.interface.encodeFunctionData('bindPayout',[
    oldGate.target,E.keccak256(await provider.getCode(oldGate.target)),await relay.authorityEpoch()])));
  const bind=await forward(relay,'bindPayout',[gate.target,E.keccak256(gateCode),await relay.authorityEpoch()]);
  const obligation=await vault.obligationRegistry();
  assert.equal(obligation,E.getCreateAddress({from:vault.target,nonce:1}));
  assert.equal(gate.target,E.getCreateAddress({from:vault.target,nonce:2}));
  const registry=new E.Contract(obligation,artifact('CreatorObligationRegistry').abi,provider);
  assert.equal(await registry.legacyVault(),legacy.target);
  assert.equal(await registry.spaceVault(),vault.target);
  assert.equal(await batch.vault(),vault.target);
  assert.equal(await vault.approver(),batch.target);
  assert.equal(await spaces.vault(),vault.target);
  assert.equal(await gate.vault(),vault.target);
  assert.equal(await gate.guardian(),relay.target);
  assert.equal(await gate.held(),true);
  assert.equal(await relay.payout(),gate.target);
  assert.equal(await vault.paymentsEnabled(),false);
  assert.equal(await vault.payoutExecutor(),Z);
  assert.deepEqual(await Promise.all([legacy.paymentsEnabled(),legacy.migrationSealed(),legacy.outstandingRewards(),
    legacy.payoutGate(),provider.getCode(legacy.target),provider.getBalance(legacy.target)]),legacyBefore);
  assert.deepEqual(await Promise.all([oldGate.guardian(),oldGate.held(),oldGate.epoch(),oldGate.recoveryNonce(),provider.getCode(oldGate.target)]),legacyGuardBefore);
  assert.equal(await provider.getCode(reservedLocal),'0x');

  for(const [name,address,args,gas] of [
    ['CreatorObligationRegistry',obligation,[gov.target,attestor.address,legacy.target],null],
    ['LQCPayoutGate',gate.target,[vault.target,risk.address,relay.target],String(configGate.gasUsed)],
  ]){
    const art=artifact(name);
    const code=await provider.getCode(address);
    const init=(await new E.ContractFactory(art.abi,art.bytecode.object,sender).getDeployTransaction(...args)).data;
    const baseline=evidence.find(row=>row.name===name);
    assert.equal(E.dataLength(code),baseline.runtimeBytes);
    assert.equal(E.dataLength(init),baseline.initcodeWithStaticArguments);
    rows.push({name,mode:'internal',address,args,actualGas:gas,includedIn:gas?'configurePayoutGate':'CreatorSpaceVault',
      runtimeBytes:E.dataLength(code),initcodeBytes:E.dataLength(init),initcodeSha256:hash(E.getBytes(init)),runtimeSha256:hash(E.getBytes(code))});
  }
  const x=E.parseEther;
  const chainTime=async()=>BigInt((await provider.send('eth_getBlockByNumber',['latest',false])).timestamp);
  const refresh=async(collateralPrice=x('1'))=>{
    for(const [feed,value] of [[c1,collateralPrice/10n**10n],[c2,collateralPrice],[d1,100000000],[d2,x('1')]])
      await send(feed.connect(operator).setAnswer(value));
  };
  const activate=async()=>forward(marketRegistry,'recoverMarket',[market,await marketRegistry.recoveryEpoch(market),
    await marketRegistry.recoveryNonce(market),await marketRegistry.recoveryConfigHash(market),E.id('isolated test recovery'),
    (await chainTime())+1000n]);
  await activate();
  await provider.send('anvil_mine',['0x40']);
  await refresh();
  for(const [token,who,value] of [[collateral,finance,x('15')],[debt,treasury,x('50')],[debt,finance,x('1')],[debt,executor,x('20')]]){
    await send(token.mint(who.address,value));
    await send(token.connect(who).approve(core.target,value+(who.address===finance.address?x('10'):0n)));
  }
  await send(core.connect(treasury).supplyLiquidity(market,x('50')));
  await send(core.connect(finance).depositCollateral(market,x('15')));
  await send(core.connect(finance).borrow(market,x('5'),finance.address));
  assert.ok(await core.debtOf(market,finance.address)>=x('5'));
  await assert.rejects(core.connect(finance).withdrawCollateral.staticCall(market,x('10'),finance.address));
  assert.equal(await core.realizedReserves(market),0n);
  await provider.send('evm_increaseTime',[864000]);
  await provider.send('evm_mine',[]);
  await assert.rejects(rate.connect(guard).setRateEnabled.staticCall(market,false));
  await assert.rejects(gov.forward.staticCall(rate.target,rate.interface.encodeFunctionData('configureRate',
    [market,[...rateConfig.slice(0,5),false]])));
  await send(marketRegistry.connect(guard).setMarketEnabled(market,false));
  await send(core.connect(finance).repay(market,x('2'),finance.address));
  assert.equal(await core.realizedReserves(market),0n);
  await send(core.connect(finance).repay(market,x('8'),finance.address));
  assert.equal(await core.debtOf(market,finance.address),0n);
  const realized=await core.realizedReserves(market);
  assert.ok(realized>0n);
  await send(core.connect(finance).withdrawCollateral(market,x('15'),finance.address));

  const fee=(await send(gov.forward(core.target,core.interface.encodeFunctionData('withdrawReserves',
    [market,realized/2n,treasury.address]),{type:0})));
  const rpc=(method,params=[])=>provider.send(method,params);
  await rpc('anvil_mine',['0x2']);
  const r=await rpc('eth_getTransactionReceipt',[fee.hash]);
  const block=await rpc('eth_getBlockByNumber',[r.blockNumber,false]);
  assert.deepEqual(block.transactions,[fee.hash]);
  const transaction=await rpc('eth_getRawTransactionByHash',[fee.hash]);
  const receipt=encodeReceipt(r);
  const logIndex=r.logs.findIndex(log=>log.topics[0]===core.interface.getEvent('ReservesWithdrawn').topicHash);
  assert.ok(logIndex>0);
  const inclusion={height:r.blockNumber,txIndex:0,logIndex,header:encodeHeader(block),transaction,receipt,
    transactionNodes:proofAt([transaction],0),receiptNodes:proofAt([receipt],0)};
  const doc=E.id('local reproducible integration');
  const verified=await proof.verify(inclusion);
  assert.equal(verified.gross,realized/2n);
  await send(ledger.connect(reporter).reportVerified(inclusion,0,doc));
  await assert.rejects(ledger.connect(reporter).reportVerified.staticCall(inclusion,0,doc));
  await assert.rejects(wrongLedger.connect(reporter).reportVerified.staticCall(inclusion,0,doc));
  await send(ledger.connect(finance).review(verified.id,true,doc));
  const terms=[executor.address,finance.address,treasury.address,await spaces.campaign(1),3000,2000,doc];
  await send(allocation.connect(reviewer).propose(1,terms));
  await forward(allocation,'activate',[1,terms]);
  await send(allocation.allocate(verified.id));
  const assigned=await allocation.payoutAllocation(verified.id);
  assert.equal(assigned.asset,debt.target);
  assert.equal(assigned.creatorAmount,verified.gross*3000n/10000n);
  assert.equal(assigned.spaceAmount,verified.gross*2000n/10000n);
  assert.equal(await vault.authenticatedLedger(),ledger.target);
  assert.equal(await vault.paymentsEnabled(),false);
  assert.equal(await vault.payoutExecutor(),Z);
  assert.equal(await gate.held(),true);
  console.log('PASS clean build: actual accrued reserve receipt reaches the pinned Ledger and Allocation; alternate Registry and replay blocked, Vault remains held');
  writeFileSync(fileURLToPath(new URL('.local/anvil-evidence.json',import.meta.url)),JSON.stringify({
    chainId:31337,syntheticServiceTargets:true,rows,connectionGas,gateBindingGas:String(bind.gasUsed),legacyUnchanged:true,legacyGuardianPreserved:true,legacyGateRejected:true,
    payoutsEnabled:false,proof:proof.target,allocation:allocation.target,marketPolicy:'SYNTHETIC_FEEDS',realizedBeforeImpairment:String(realized)},(_key,value)=>typeof value==='bigint'?value.toString():value,2)+'\n');
  assert.equal(rows.filter(r=>r.mode==='direct').length,13);
  assert.equal(rows.filter(r=>r.mode==='internal').length,2);
  console.log('PASS clean build: 13 explicit direct contracts and two Vault children satisfy both EIP size caps; legacy untouched');
}finally{provider.destroy();}
