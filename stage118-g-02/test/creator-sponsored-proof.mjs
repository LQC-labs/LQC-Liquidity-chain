// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as e from '../../dex/node_modules/ethers/lib.esm/index.js';
import {encodeHeader,encodeReceipt} from '../../lqc-system-e2e-32-stage118-e-01/indexed-trie.mjs';
import {proofAt} from '../../lqc-system-e2e-32-stage118-e-04/proof-nodes.mjs';

const endpoint=process.argv[2];
assert.match(endpoint,/^http:\/\/127\.0\.0\.1:\d+$/);
const node=new e.JsonRpcProvider(endpoint,97,{staticNetwork:true,batchMaxCount:1,cacheTimeout:-1});
const rpc=(method,params=[])=>node.send(method,params);
const E=e.parseEther,zero=e.ZeroAddress,reviewEvidence=e.id('local fixture review');
const price=2_000_000_000n,gas=2_500_000n,cost=price*gas;
const owner=new e.Wallet(e.id('118-I-01.3 local fixture owner'));
const proofOnly=process.argv[3]!=='baseline';
const oldRoot=process.argv[4];
const artifact=(name,file=name)=>JSON.parse(readFileSync(new URL('../out/'+file+'.sol/'+name+'.json',import.meta.url)));
const readRaw=name=>JSON.parse(readFileSync(oldRoot+'/'+name+'.sol/'+name+'.json'));
const wait=async tx=>{const receipt=await (await tx).wait();assert.equal(receipt.status,1);return receipt;};
const now=async()=>Number((await node.getBlock('latest')).timestamp);
const hash=async address=>e.keccak256(await node.getCode(address));
const sign=digest=>owner.signingKey.sign(digest).serialized;
try {
  assert.equal(await rpc('eth_chainId'),'0x61');
  assert.match(await rpc('web3_clientVersion'),/anvil/i);
  const [g,payer,risk,finance,treasury,batch,attestor,reviewer]=await Promise.all(
    Array.from({length:8},(_,i)=>node.getSigner(i)));
  const [gov,payAddr,riskAddr,fin,tre,batchAddr,att,review]=await Promise.all(
    [g,payer,risk,finance,treasury,batch,attestor,reviewer].map(s=>s.getAddress()));
  async function deploy(name,args=[],file=name,archived=false){
    const a=archived?readRaw(name):artifact(name,file);
    const contract=await new e.ContractFactory(a.abi,a.bytecode.object,g).deploy(...args);
    await wait(contract.deploymentTransaction());
    return contract;
  }
  const token=await deploy('MockERC20',['Token','TOK']);
  const localQuote=await deploy('LocalQuote');
  await wait(localQuote.setPrice(E('600')));
  const ercFactory=await deploy('LQCAccountFactory');
  await wait(ercFactory.create(owner.address,zero,zero,e.ZeroHash));
  const accountAddress=await ercFactory.predict(owner.address,zero,zero,e.ZeroHash);
  const account=new e.Contract(accountAddress,artifact('LQCSmartAccount').abi,node);
  const legacy=await deploy('LegacyFixture',[],'CreatorIntegration.t');
  const vault=await deploy('CreatorSpaceVault',[tre,fin,gov,legacy.target,att]);
  const guardian=await deploy('RecoveryFixture',[],'CreatorIntegration.t');
  await wait(vault.configurePayoutGate(riskAddr,guardian.target));
  const gate=new e.Contract(await vault.payoutGate(),artifact('LQCPayoutGate').abi,risk);
  await wait(guardian.resume(gate.target));
  const campaignRegistry=await deploy('CampaignFixture',[vault.target],'CreatorIntegration.t');
  await wait(vault.bindSpaceRegistry(campaignRegistry.target));
  await wait(vault.setAsset(token.target,true));
  await wait(vault.connect(attestor).setLegacyClearance(reviewEvidence));
  const campaign=await campaignRegistry.campaign(1);
  await wait(token.mint(tre,E('100')));
  await wait(token.connect(treasury).approve(vault.target,E('100')));
  await wait(vault.connect(treasury).fund(campaign,2,token.target,E('100')));

  const raw=await deploy('AggregatorFixture',[],'CreatorAuthenticatedFeed.t');
  const secondary=await deploy('AggregatorFixture',[],'CreatorAuthenticatedFeed.t');
  const proxy=await deploy('ProxyFeedFixture',[raw.target],'CreatorAuthenticatedFeed.t');
  const p=e.id('primary local'), w=e.id('witness local');
  const feed=async(source,underlying,id)=>deploy('LQCCreatorAuthenticatedFeedAdapter',[[97,token.target,
    await hash(token.target),18,source,await hash(source),8,e.id('ASSET / USD'),id,underlying,
    underlying===zero?e.ZeroHash:await hash(underlying)]]);
  const a=await feed(proxy.target,raw.target,p), b=await feed(secondary.target,zero,w);
  const binding=async (c,id)=>[c.target,id,await hash(c.target),await c.configurationHash()];
  const guard=await deploy('LQCCreatorPriceGuard',[token.target,18,await binding(a,p),await binding(b,w),120,30,500]);
  const reviewed=await deploy('LQCReviewedCreatorQuote',[[guard.target,await hash(guard.target),token.target,97,
    a.target,await hash(a.target),await a.configurationHash(),b.target,await hash(b.target),await b.configurationHash(),reviewEvidence]]);
  const approval=await deploy('LQCCreatorQuoteApproval',[gov,reviewed.target,await hash(reviewed.target),
    await reviewed.configurationHash(),reviewEvidence,token.target,97]);
  const adapter=await deploy('LQCGaslessSpaceCreatorAdapter',[vault.target,ercFactory.target,approval.target,batchAddr]);
  await wait(vault.bindPayoutExecutor(adapter.target));
  await wait(vault.setPaymentsEnabled(true));
  const registry=await deploy('LQCGaslessServiceRegistry',proofOnly?[gov,review]:[gov],
    'LQCGaslessServiceRegistry',!proofOnly);
  if(proofOnly){
    const creator=[adapter.target,await hash(adapter.target),approval.target,await hash(approval.target),
      await reviewed.configurationHash(),reviewEvidence,token.target];
    await wait(registry.connect(reviewer).reviewCreator(await registry.creatorBindingHash(creator)));
    await wait(registry.bindCreator(creator));
  }else{
    await wait(registry.bind(adapter.target,adapter.interface.getFunction('claim').selector,
      adapter.target,await hash(adapter.target),await hash(adapter.target)));
  }
  const policy=await deploy('LQCGaslessPolicy',[gov,riskAddr,97,E('1'),cost,cost*20n,5]);
  const args=[gov,riskAddr,ercFactory.target,policy.target,localQuote.target];
  if(proofOnly)args.push(registry.target,await hash(registry.target));
  const relay=await deploy('LQCSponsoredRelay',args,'LQCSponsoredRelay',!proofOnly);
  const settlement=new e.Contract(await relay.proofSettlement(),artifact('LQCGaslessProofSettlement').abi,g);
  await wait(policy.beginOwnershipTransfer(relay.target));await wait(relay.acceptPolicy());
  await wait(relay.setToken(token.target,true));await wait(relay.setSponsor(payAddr,cost*20n));
  await wait(relay.setExtensionTarget(adapter.target,true));
  await wait(relay.setSettlementAuthority(settlement.target));
  await wait(relay.setMonthlyPolicy(localQuote.target,E('1000'),E('100'),E('50')));
  if(!proofOnly)await wait(relay.bindExtensions(registry.target,await hash(registry.target)));
  await wait(relay.resume());

  const source=e.id('local funded payout'), amount=E('20'), financial=vault.connect(finance);
  const id=await financial.confirm.staticCall(source,campaign,2,token.target,accountAddress,amount);
  await wait(financial.confirm(source,campaign,2,token.target,accountAddress,amount));
  const payout={id,asset:token.target,recipient:accountAddress,amount,nonce:0,deadline:(await now())+95};
  await wait(financial.approvePayout(payout));
  const digest=await vault.payoutDigest(payout);
  await wait(gate.permitWithEvidence(digest,await gate.policyVersion(),await gate.epoch(),reviewEvidence,payout.deadline));
  const t=await now();
  await wait(raw.setRound(1,100000000,t,t,1));await wait(secondary.setRound(1,100000000,t,t,1));
  const calls=[{to:adapter.target,value:0,data:adapter.interface.encodeFunctionData('claim',
    [payout,sign(await account.signatureDigest(digest))])}];
  const auth={callsHash:await account.callsHash(calls),executor:relay.target,nonce:0,epoch:await account.epoch(),
    deadline:payout.deadline,maxGasPrice:price};
  const executionDigest=await account.executionDigest(auth), sig=sign(executionDigest);
  const sponsor={account:accountAddress,payer:payAddr,token:token.target,maxTokenAmount:amount,
    executionDigest,executionSignatureHash:e.keccak256(sig),maxExecutionGas:1_500_000,maxGas:gas,maxGasPrice:price,
    maxCost:cost,policyVersion:await relay.policyVersion()};
  const sponsorDigest=await relay.sponsorshipDigest(sponsor);
  const receipt=await wait(relay.connect(payer).sponsor(calls,auth,sig,sponsor,
    sign(await account.signatureDigest(sponsorDigest)),{gasLimit:gas,gasPrice:price,type:0}));
  assert.equal(await token.balanceOf(accountAddress),amount);
  assert.equal(await vault.accounted(token.target),E('80'));
  assert.equal(await relay.pendingUsdE18(),cost*600n);
  const txHash=receipt.hash;
  const r=await rpc('eth_getTransactionReceipt',[txHash]);
  const block=await rpc('eth_getBlockByNumber',[r.blockNumber,false]);
  assert.deepEqual(block.transactions,[txHash]);
  const rawTx=await rpc('eth_getRawTransactionByHash',[txHash]);
  const encoded=encodeReceipt(r);
  const eventIndex=name=>r.logs.findIndex(item=>item.topics[0]===relay.interface.getEvent(name).topicHash);
  const evidence={height:r.blockNumber,index:0,header:encodeHeader(block),transaction:rawTx,
    unsignedTransaction:e.Transaction.from(rawTx).unsignedSerialized,transactionNodes:proofAt([rawTx],0),
    receipt:encoded,receiptNodes:proofAt([encoded],0),previousReceipt:'0x',previousNodes:[],
    reserveLog:eventIndex('SponsorshipReserved'),resultLog:eventIndex('SponsoredResult')};
  assert.ok(evidence.reserveLog>=0&&evidence.resultLog>=0);
  await rpc('anvil_mine',['0x1']);
  const settled=await wait(settlement.settle(evidence,{gasLimit:4_000_000}));
  assert.equal(await relay.pendingUsdE18(),0n);
  assert.equal(await relay.settledReceipt(txHash),true);
  await assert.rejects(settlement.settle.staticCall(evidence));
  const budget=new e.Contract(await relay.budgetManager(),artifact('LQCGaslessBudgetManager').abi,node);
  const month=await budget.monthAt(BigInt(block.timestamp));
  assert.equal(await budget.monthlySpentUsdE18(month),BigInt(r.gasUsed)*BigInt(r.effectiveGasPrice)*600n);
  console.log(JSON.stringify({status:'PASS',path:proofOnly?'reviewed':'baseline',payoutTxGas:String(receipt.gasUsed),
    proofTxGas:String(settled.gasUsed),sameReceiptReplay:'REJECTED'}));
} finally {node.destroy();}
