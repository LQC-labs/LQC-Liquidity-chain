import test from 'node:test';
import assert from 'node:assert/strict';
import {Interface,id} from '../../dex/node_modules/ethers/lib.esm/index.js';
import {verifyCreatorRecovery,reconcileCreatorJournal} from '../app/recovery.mjs';

const addr=n=>'0x'+n.toString(16).padStart(40,'0');
const known={hash:id('tx'),from:addr(1),to:addr(2),nonce:3,value:0,data:'0x1122',
  vault:addr(3),id:id('reward'),recipient:addr(4),asset:addr(5),amount:99n};
const chainGenesis='0x6d3c66c5357ec91d5c43af47e234a939b22557cbb552dc45bebbceeed90fbe34';
const sponsored=new Interface(['event SponsoredResult(bytes32 indexed digest,bool success,uint256 measuredGas,uint256 gasPrice)']);
const iface=new Interface(['event Paid(bytes32 indexed id,address indexed recipient,address indexed asset,uint256 amount)']);

function witness(index,{status='0x1',price='0x1',head=id('head'),stdHead=head,
    txInput=known.data,receiptMissing=false,logRemoved=false,internalFailure=false}={}){
  const blockHash=id('block');
  const tx={...known,input:txInput,nonce:'0x3',value:'0x0',chainId:'0x61',blockNumber:'0x9',blockHash,transactionIndex:'0x0'};
  const encoded=iface.encodeEventLog('Paid',[known.id,known.recipient,known.asset,known.amount]);
  const receipt={transactionHash:known.hash,blockHash,blockNumber:'0x9',transactionIndex:'0x0',
    from:known.from,to:known.to,status,gasUsed:'0x5208',effectiveGasPrice:price,
    logs:status==='0x1'?[{...encoded,address:known.vault,transactionHash:known.hash,blockHash,removed:logRemoved}]:[]};
  if(internalFailure){
    const failure=sponsored.encodeEventLog('SponsoredResult',[id('sponsor'),false,500,1]);
    receipt.logs=[{...failure,address:known.to,transactionHash:known.hash,blockHash,removed:false}];
  }
  return {operator:'operator-'+index,endpoint:'https://witness-'+index+'.invalid',rpc:async(method,params=[])=>{
    if(method==='eth_chainId')return '0x61';
    if(method==='eth_getTransactionByHash')return tx;
    if(method==='eth_getTransactionReceipt')return receiptMissing?null:receipt;
    assert.equal(method,'eth_getBlockByNumber');
    if(params[0]==='0x0')return {hash:chainGenesis};
    if(params[0]==='finalized')return {hash:head,number:'0x10'};
    if(params[0]==='0x10')return {hash:stdHead,number:'0x10'};
    if(params[0]==='0x9')return {hash:blockHash,number:'0x9',transactions:[params[1]?tx:known.hash]};
    throw Error('Unexpected block');
  }};
}

test('two agreeing witnesses return payout and separately classified native cost',async()=>{
  const result=await verifyCreatorRecovery(known,[witness(1),witness(2)]);
  assert.equal(result.status,'PAID');
  assert.equal(result.payout.amount,'99');
  assert.equal(result.networkCost.wei,'21000');
  assert.equal(result.networkCost.settlement,'REQUIRES_SEPARATE_COST_PROOF');
});
test('reverted transaction has a fee but cannot create a payout',async()=>{
  const result=await verifyCreatorRecovery(known,[witness(1,{status:'0x0'}),witness(2,{status:'0x0'})]);
  assert.equal(result.status,'REVERTED');
  assert.equal(result.payout,null);
  assert.equal(result.networkCost.wei,'21000');
});
test('unavailable witness, duplicate endpoint, tampered or inconsistent evidence blocks recovery',async()=>{
  assert.equal((await verifyCreatorRecovery(known,[witness(1),witness(2,{receiptMissing:true})])).status,'PENDING_WITNESSES');
  const same={...witness(1),operator:'alias'};
  await assert.rejects(verifyCreatorRecovery(known,[witness(1),same]),/Independent/);
  await assert.rejects(verifyCreatorRecovery(known,[witness(1),witness(2,{price:'0x2'})]),/receipt disagreement/);
  await assert.rejects(verifyCreatorRecovery(known,[witness(1),witness(2,{txInput:'0x4422'})]),/binding/);
  await assert.rejects(verifyCreatorRecovery(known,[witness(1),witness(2,{logRemoved:true})]),/payout log/);
  await assert.rejects(verifyCreatorRecovery(known,[witness(1),witness(2,{head:id('different')})]),/finalized hash disagreement/);
});

test('internal sponsored revert records only cost at the matched digest',async()=>{
  const pair=[witness(1,{internalFailure:true}),witness(2,{internalFailure:true})];
  const result=await verifyCreatorRecovery({...known,sponsorDigest:id('sponsor')},pair);
  assert.equal(result.status,'INTERNAL_FAILED');
  assert.equal(result.payout,null);
  assert.equal(result.networkCost.wei,'21000');
  await assert.rejects(verifyCreatorRecovery({...known,sponsorDigest:id('forged')},pair),/result mismatch/);
});
test('lost transaction hash is recovered only from both witnessed finalized scans',async()=>{
  const input={...known,hash:null,anchor:{number:'0x9',hash:id('block')}};
  const pair=[witness(1),witness(2)];
  assert.equal((await verifyCreatorRecovery({...input,anchor:null},pair)).status,'RECOVERY_ANCHOR_MISSING');
  assert.equal((await verifyCreatorRecovery(input,pair)).hash,known.hash);
  const replacement=[witness(1,{txInput:'0x4433'}),witness(2,{txInput:'0x4433'})];
  assert.equal((await verifyCreatorRecovery(input,replacement)).status,'CONFLICT_PENDING');
});

test('witnessed payment alone updates the Creator journal, and replay cannot release funds twice',async(t)=>{
  const a=witness(1),b=witness(2);
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const rpc=url.includes('publicnode')?a.rpc:b.rpc;
    const {id,method,params}=JSON.parse(options.body);
    return {ok:true,json:async()=>({id,result:await rpc(method,params)})};
  });
  let revision=0;
  let state={accounting:{days:new Map([['1:2026-01-01',[{managerId:'allocation',
    manager:known.recipient,managerAmount:known.amount,asset:known.asset,recipients:[]}]]]),
    reserved:new Map([[known.asset,known.amount]])},payments:new Map()};
  const store={load:()=>({revision,state:structuredClone(state)}),commit:(version,data)=>{
    if(version!==revision)return false;
    revision++;state=data;return true;
  }};
  const source={
    rewardSource:()=>id('source'),campaign:async()=>id('campaign'),assertSnapshot:async()=>{},
    readReward:async (rewardId,anchor)=>{
      assert.equal(rewardId,known.id);
      assert.equal(anchor.hash,id('head'));
      return {source:id('source'),campaign:id('campaign'),category:2n,asset:known.asset,
        recipient:known.recipient,amount:known.amount,paid:true};
    },
  };
  const options={store,source,allocationId:'allocation',expected:known};
  const result=await reconcileCreatorJournal(options);
  assert.equal(result.reconciled.rewardId,known.id);
  assert.equal(state.accounting.reserved.get(known.asset),0n);
  assert.equal(state.payments.size,1);
  assert.equal(result.networkCost.settlement,'REQUIRES_SEPARATE_COST_PROOF');
  await assert.rejects(reconcileCreatorJournal(options),/already reconciled/);
  assert.equal(revision,1);
});
