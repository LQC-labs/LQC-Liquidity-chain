// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as e from '../dex/node_modules/ethers/lib.esm/index.js';

const endpoint=process.argv[2];
assert.match(endpoint,/^http:\/\/127\.0\.0\.1:\d+$/);
const node=new e.JsonRpcProvider(endpoint,97,{staticNetwork:true,batchMaxCount:1,cacheTimeout:-1});
const rpc=(method,params=[])=>node.send(method,params);
const base='lqc-system-e2e-32-stage113-z', intent='lqc-system-e2e-32-stage117-e-14-8';
const futures='lqc-system-e2e-32-stage117-e-14-4-2', launch='lqc-system-e2e-32-stage113-l';
const E=e.parseEther, evidence=e.id('118-G-02.5 local emergency');
const artifact=(name,stage=base,file=name)=>JSON.parse(readFileSync(new URL(
  '../'+stage+'/out/'+file+'.sol/'+name+'.json',import.meta.url)));
const wait=async promise=>{const receipt=await (await promise).wait();assert.equal(receipt.status,1);return receipt;};
const now=async()=>Number((await node.getBlock('latest')).timestamp);
const advance=async timestamp=>{await rpc('evm_setNextBlockTimestamp',[timestamp]);await rpc('anvil_mine',['0x1']);};
const attach=(name,address,signer,stage)=>new e.Contract(address,artifact(name,stage).abi,signer);

async function run(){
  assert.equal(await rpc('eth_chainId'),'0x61');
  assert.match(await rpc('web3_clientVersion'),/anvil/i);
  const [g,relayer,guardian,buyer,secondBuyer,approver]=await Promise.all(
    [0,1,2,3,4,5].map(index=>node.getSigner(index)));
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

  const oracle=await deploy('LQCOracleManager',[gov,guardianAddress]);
  for(const asset of [token,payment]){
    const primary=await deploy('LQCTestnetPriceFeed',[gov,8,100000000]);
    const witness=await deploy('LQCTestnetPriceFeed',[gov,8,100000000]);
    await wait(oracle.configureAsset(asset.target,primary.target,witness.target,3600,200));
  }
  const lending=await deploy('LQCLendingMarketRegistry',[gov,wallet,oracle.target]);
  const market=await lending.marketId(token.target,payment.target);
  await wait(lending.configureMarket([token.target,payment.target,18,18,5000,7000,500,E('5000'),E('2000'),E('1'),true]));
  const rate=await deploy('LQCInterestRateModel',[gov,guardianAddress]);
  await wait(rate.configureRate(market,[200,800,9000,8000,1000,true]));
  const index=await deploy('LQCLendingInterestIndex',[gov,rate.target]);
  await wait(index.initializeMarket(market));
  const core=await deploy('LQCLendingCore',[gov,lending.target,index.target]);
  await wait(index.setCore(core.target));
  await wait(payment.mint(gov,E('100')));
  await wait(payment.approve(core.target,E('100')));
  await wait(core.supplyLiquidity(market,E('100')));
  for(const [account,signer] of [[user,buyer],[user2,secondBuyer]]){
    await wait(token.mint(account,E('100')));
    await wait(token.connect(signer).approve(core.target,E('100')));
    await wait(core.connect(signer).depositCollateral(market,E('100')));
  }
  await wait(core.connect(secondBuyer).borrow(market,E('30'),user2));

  const fRegistry=await deploy('LQCFuturesMarketRegistry',[gov],futures);
  await wait(fRegistry.setGuardian(wallet));
  const fVault=await deploy('LQCFuturesVault',[gov],futures);
  const engine=await deploy('LQCPerpEngine',[fRegistry.target,fVault.target],futures);
  await wait(fVault.setSupportedCollateral(token.target,true));
  await wait(fVault.setEngine(engine.target));
  const lazer=await deploy('TestLazer',[],futures,'FuturesE2E.t');
  const decoder=await deploy('TestDecoder',[],futures,'FuturesE2E.t');
  const feed=await deploy('TestReference',[],futures,'FuturesE2E.t');
  const boundary=await deploy('LQCDualOracleBoundaryN07',[97,1,lazer.target,decoder.target,feed.target,120,30,500],futures);
  const symbol=e.encodeBytes32String('BTC-USD');
  const session=await deploy('LQCLazerRedStoneSessionN20',[engine.target,fRegistry.target,1,symbol,payment.target,
    token.target,boundary.target,gov,1],futures);
  await wait(fRegistry.addWrapperMarket(symbol,payment.target,token.target,session.target,50000,500));
  await wait(fRegistry.transferOwnership(session.target));
  await wait(session.acceptRegistryOwnership());

  const staking=await deploy('LQCStakingVault',[token.target,gov,guardianAddress,60,3600]);
  const governance=await deploy('ServiceFixture',[],'stage118-g-02-4');
  const projects=await deploy('LQCLaunchProjectRegistry',[staking.target,governance.target],launch);
  const legacy=await deploy('LQCLaunchSaleFactory',[projects.target],launch,'LegacyLaunchSaleFactoryFixture');
  const factory=await deploy('LQCRelayLaunchSaleFactory',[projects.target,legacy.target],launch);
  const relay=await deploy('LQCServiceEmergencyRelay',[governance.target,guardianAddress,
    [risk.target,fRegistry.target,lending.target,e.ZeroAddress,factory.target,hub.target],1,market],
    'stage118-g-02-4','LQCServiceEmergencyRelay',relayer);
  assert.equal(relay.target,wallet);
  const restrict=async scope=>wait(relay.connect(guardian).restrict(scope,1,await relay.incidentNonce(),evidence,(await now())+60));
  const govern=(c,method,args)=>wait(governance.governanceCall(c.target,c.interface.encodeFunctionData(method,args)));

  await govern(projects,'bindApprover',[await approver.getAddress()]);
  await govern(factory,'bindRecoveryRelay',[relay.target,0]);
  for(const asset of [token,payment])await govern(factory,'setAllowedToken',[asset.target,true]);
  const start=(await now())+100,end=start+500;
  const terms=[token.target,payment.target,1,1,E('2'),E('2'),E('2'),start,end];
  async function createSale(id){
    await wait(projects.registerProject(e.id('Project '+id),0));
    await wait(projects.assignSaleOperator(id,user2));
    await wait(projects.submitProject(id));
    await govern(projects,'reviewProject',[id,true,evidence]);
    await wait(projects.connect(approver).decideProject(id,true,evidence));
    await govern(legacy,'disableProject',[id]);
    await wait(factory.connect(secondBuyer).createSale(id,terms));
    const sale=attach('LQCFixedPriceSale',await factory.sales(id),buyer,launch);
    await wait(token.mint(gov,E('2')));
    await wait(token.approve(sale.target,E('2')));
    await wait(sale.connect(secondBuyer).fundInventory());
    return sale;
  }
  const claim=await createSale(1), refund=await createSale(2);
  await advance(start);
  for(const [sale,amount] of [[claim,E('2')],[refund,E('1')]]){
    await wait(payment.mint(user,amount));
    await wait(payment.connect(buyer).approve(sale.target,amount));
    await wait(sale.contribute(amount));
  }
  await restrict(5);
  await assert.rejects(refund.contribute.staticCall(1));
  await govern(refund,'cancel',[]);
  await wait(refund.finalize());
  const payBefore=await payment.balanceOf(user);
  await wait(refund.refund());
  assert.equal(await payment.balanceOf(user),payBefore+E('1'));
  assert.equal(await refund.paymentBalanceRequired(),0n);
  await assert.rejects(refund.refund.staticCall());
  await advance(end);
  await wait(claim.finalize());
  const tokenBefore=await token.balanceOf(user);
  await wait(claim.claim());
  assert.equal(await token.balanceOf(user),tokenBefore+E('2'));
  assert.equal(await claim.saleBalanceRequired(),0n);
  assert.equal(await payment.balanceOf(claim.target),E('2'));
  await assert.rejects(claim.claim.staticCall());
  await assert.rejects(claim.connect(secondBuyer).withdrawProceeds.staticCall());
  console.log('PASS Launchpad halted contribution, valid claim and refund, preserved proceeds and duplicate protection');

  const book=attach('LQCSolverQuoteBook',await hub.quoteBook(),buyer,intent);
  const close=(await now())+100, deadline=close+100;
  const request=[user,payment.target,token.target,user,20,E('1'),1,close,deadline];
  const quote=await book.open.staticCall(request);
  await wait(book.open(request));
  const legacyEscrow=await deploy('LQCSourceEscrow',[hub.target],base);
  await wait(payment.mint(user,E('3')));
  await wait(payment.connect(buyer).approve(legacyEscrow.target,E('3')));
  const cancelled=e.id('open legacy escrow 1'),expired=e.id('open legacy escrow 2');
  await wait(legacyEscrow.connect(buyer).lock(cancelled,payment.target,E('1'),0,deadline));
  await wait(legacyEscrow.connect(buyer).lock(expired,payment.target,E('2'),1,deadline));
  await restrict(6);
  assert.equal(await hub.executionPaused(),true);
  await assert.rejects(book.open.staticCall(request.map((value,i)=>i===4?21:value)));
  await wait(book.cancel(quote));
  await assert.rejects(legacyEscrow.connect(secondBuyer).cancelAndRefund.staticCall(cancelled));
  const balance=await payment.balanceOf(user);
  await wait(legacyEscrow.connect(buyer).cancelAndRefund(cancelled));
  await assert.rejects(legacyEscrow.expireAndRefund.staticCall(expired));
  await advance(deadline+1);
  await wait(legacyEscrow.connect(secondBuyer).expireAndRefund(expired));
  assert.equal(await payment.balanceOf(user),balance+E('3'));
  assert.equal(await payment.balanceOf(legacyEscrow.target),0n);
  await assert.rejects(legacyEscrow.expireAndRefund.staticCall(expired));
  console.log('PASS Intent Hub blocks new orders, owner cancels quotes and existing direct escrow returns principal');

  await restrict(2);
  assert.equal((await lending.getMarket(market)).enabled,false);
  await assert.rejects(core.connect(buyer).depositCollateral.staticCall(market,1));
  await assert.rejects(core.connect(secondBuyer).borrow.staticCall(market,E('1'),user2));
  const colBefore=await token.balanceOf(user);
  await wait(core.connect(buyer).withdrawCollateral(market,E('100'),user));
  assert.equal(await token.balanceOf(user),colBefore+E('100'));
  assert.equal(await core.collateralOf(market,user),0n);
  const available=await core.availableLiquidity(market);
  assert.equal(available,E('70'));
  await assert.rejects(core.withdrawLiquidity.staticCall(market,available+1n,gov));
  const lpBefore=await payment.balanceOf(gov);
  await wait(core.withdrawLiquidity(market,available,gov));
  assert.equal(await payment.balanceOf(gov),lpBefore+available);
  assert.equal(await core.availableLiquidity(market),0n);
  assert.equal(await payment.balanceOf(core.target),0n);
  assert.ok(await core.debtOf(market,user2)>=E('30'));
  console.log('PASS Lending blocks new risk, releases debt-free collateral and limits supplier withdrawal to cash');

  const coder=e.AbiCoder.defaultAbiCoder();
  async function proof(){
    const t=await now();
    await wait(feed.set(E('100'),t));
    return coder.encode(['uint256','bytes','bytes'],[await fRegistry.recoveryApprovalEpoch(1),
      coder.encode(['uint256','uint256'],[E('100'),t]),'0x01']);
  }
  const recover=async (action,validUntil)=>{
    const evidence=await proof();
    await wait(session.recover(action,await fRegistry.recoveryApprovalEpoch(1),await fRegistry.wrapperNominationVersion(1),
      await fRegistry.wrapperApprovalConfigHash(1),validUntil,evidence));
  };
  const setupLease=(await now())+100;
  for(let action=0;action<4;action++)await recover(action,setupLease);
  await wait(token.mint(user,E('100')));
  await wait(token.connect(buyer).approve(fVault.target,E('100')));
  await wait(fVault.connect(buyer).deposit(token.target,E('100')));
  const types={AuthorizedPositionAction:Object.entries({user:'address',marketId:'uint256',action:'uint8',sizeUsd:'uint256',
    margin:'uint256',isLong:'bool',priceLimit:'uint256',positionId:'uint256',deadline:'uint256',nonce:'uint256'})
    .map(([name,type])=>({name,type}))};
  async function order(action,size,margin){
    const p=await proof();
    const req={user,marketId:1,action,sizeUsd:E(size),margin:E(margin),isLong:action===0||action===5,
      priceLimit:E(action===0||action===5?'101':'99'),positionId:await engine.positionIds(user,1),
      deadline:(await now())+60,nonce:await engine.actionNonces(user)};
    const signature=await buyer.signTypedData({name:'LQCPerpEngine',version:'1',chainId:97,verifyingContract:engine.target},
      types,req);
    return [req,signature,p];
  }
  const execute=engine.connect(buyer).executeAuthorizedPositionActionWithProof;
  await wait(execute(...await order(0,'100','30')));
  const locked=await fVault.lockedBalance(user,token.target);
  const free=await fVault.availableBalance(user,token.target);
  await restrict(1);
  assert.equal(await fRegistry.marketMode(1),2n);
  await assert.rejects(execute.staticCall(...await order(1,'25','0')));
  await assert.rejects(execute.staticCall(...await order(2,'100','0')));
  assert.equal(await fVault.lockedBalance(user,token.target),locked);
  assert.equal(await engine.openInterestUsd(1),E('100'));
  await assert.rejects(fVault.connect(buyer).withdraw.staticCall(token.target,free+1n));
  await wait(fVault.connect(buyer).withdraw(token.target,1));
  const recoveryLease=(await now())+100;
  await recover(0,recoveryLease);
  await recover(1,recoveryLease);
  assert.equal(await fRegistry.marketMode(1),1n);
  await assert.rejects(execute.staticCall(...await order(5,'50','20')));
  await wait(execute(...await order(1,'25','0')));
  assert.equal(await engine.openInterestUsd(1),E('75'));
  await wait(execute(...await order(2,'75','0')));
  assert.equal(await engine.openInterestUsd(1),0n);
  assert.equal(await fVault.lockedBalance(user,token.target),0n);
  const rem=await fVault.availableBalance(user,token.target);
  const before=await token.balanceOf(user);
  await wait(fVault.connect(buyer).withdraw(token.target,rem));
  assert.equal(await token.balanceOf(user),before+rem);
  assert.equal(await fVault.availableBalance(user,token.target),0n);
  assert.ok(await fVault.isFullyBacked(token.target));
  console.log('PASS Futures hard halt preserves locked collateral; verified reduce-only permits reducing and closing without new exposure');
}
try {await run();} finally {node.destroy();}
