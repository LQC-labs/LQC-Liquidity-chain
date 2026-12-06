// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Interface,JsonRpcProvider,Wallet,Transaction,ZeroHash,id,keccak256,parseEther,toQuantity} from '../../dex/node_modules/ethers/lib.esm/index.js';
import {openMonthlyAdmission} from '../app/monthly-admission.mjs';

const endpoint=process.argv[2];
assert.match(endpoint,/^http:\/\/127\.0\.0\.1:\d+$/);
const node=new JsonRpcProvider(endpoint,97,{staticNetwork:true,batchMaxCount:1,cacheTimeout:-1});
const rpc=(method,params=[])=>node.send(method,params);
const store=mkdtempSync(join(tmpdir(),'lqc-budget-'));
const path=join(store,'monthly.sqlite');
const E=parseEther, fee=1_000_000_000n;
const root=new URL('../../lqc-system-e2e-32-stage118-e-04/out/',import.meta.url);
const artifact=name=>JSON.parse(readFileSync(new URL(name+'.sol/'+name+'.json',root)));
const abi=name=>artifact(name).abi;
const relayAbi=abi('LQCSponsoredRelay'),proofAbi=abi('LQCGaslessProofSettlement');
const relayInterface=new Interface(relayAbi),proofInterface=new Interface(proofAbi);
const accounts=Array.from({length:6},(_,i)=>new Wallet(id('118-G-02.2 local-only worker '+i)));
let budget;
async function receive(hash){
  for(let tries=0;tries<80;tries++){
    const row=await rpc('eth_getTransactionReceipt',[hash]);
    if(row)return row;
    await new Promise(resolve=>setTimeout(resolve,20));
  }
  throw Error('Missing local receipt');
}
const nextNonce=async wallet=>BigInt(await rpc('eth_getTransactionCount',[wallet.address,'pending']));
const settle=async tx=>{
  await receive(tx.hash);
  await rpc('anvil_mine',['0x4']);
  return budget.reconcile(tx.operation);
};

async function run(){
  assert.equal(await rpc('eth_chainId'),'0x61');
  assert.match(await rpc('web3_clientVersion'),/anvil/i);
  for(const wallet of accounts)await rpc('anvil_setBalance',[wallet.address,toQuantity(E('10'))]);
  // Anvil receipt fixtures use the reviewed selectors. Contract integrations are covered by 118-G-02.1.
  const body='0x60005415600a575f5ffd5b00';
  async function deploy(){
    const [deployer]=await rpc('eth_accounts');
    const hash=await rpc('eth_sendTransaction',[{from:deployer,gas:'0x20000',data:'0x600c600c600039600c6000f3'+body.slice(2)}]);
    const receipt=await receive(hash);
    assert.equal(receipt.status,'0x1');
    assert.equal(await rpc('eth_getCode',[receipt.contractAddress,'latest']),body);
    return {address:receipt.contractAddress,hash:keccak256(body)};
  }
  const [relay,proof]=[await deploy(),await deploy()];
  const [deployer]=await rpc('eth_accounts');
  async function deployArtifact(name,args=[]){
    const {abi,bytecode}=artifact(name);
    const data=bytecode.object+new Interface(abi).encodeDeploy(args).slice(2);
    const receipt=await receive(await rpc('eth_sendTransaction',[{from:deployer,gas:'0x200000',data}]));
    assert.equal(receipt.status,'0x1');
    return receipt.contractAddress;
  }
  const primary=await deployArtifact('LocalQuote');
  const witness=await deployArtifact('LocalQuote');
  const guard=await deployArtifact('LQCGaslessNativePriceGuard',[primary,witness,500]);
  const nativeQuote={address:guard,hash:keccak256(await rpc('eth_getCode',[guard,'latest']))};
  const genesis=(await rpc('eth_getBlockByNumber',['0x0',false])).hash;
  const profile={chainId:97,genesis,relay,proof,nativeQuote,relayAbi,proofAbi,maxGasPrice:fee,
    maxGas:{execution:4_000_000n,proof:4_000_000n,header:4_000_000n},
    payers:{execution:accounts.map(w=>w.address),proof:[accounts[1].address],header:[accounts[2].address]}};
  let authenticated=true;
  const cfg={path,profile,rpc,attestQuoteSources:async ({guard:queriedGuard,block})=>
    authenticated&&queriedGuard===guard&&Boolean(block.hash)};
  budget=openMonthlyAdmission(cfg);
  const month=async()=>new Date(Number(BigInt((await rpc('eth_getBlockByNumber',['latest',false])).timestamp))*1000)
    .toISOString().slice(0,7);
  const contractCall=(wallet,nonce,recipient=proof.address)=>relayInterface.encodeFunctionData('sponsor',[
    [{to:recipient,value:0n,data:'0x'}],
    {callsHash:ZeroHash,executor:relay.address,nonce,epoch:1n,deadline:2_000_000_000n,maxGasPrice:fee},
    '0x',
    {account:accounts[5].address,payer:wallet.address,token:proof.address,maxTokenAmount:0n,executionDigest:ZeroHash,
      executionSignatureHash:ZeroHash,maxExecutionGas:10n,maxGas:4_000_000n,maxGasPrice:fee,maxCost:4_000_000n*fee,policyVersion:1n},
    '0x',
  ]);
  const evidence=(raw,header='0x')=>proofInterface.encodeFunctionData('settle',[{
    height:1,index:0,header,transaction:raw,unsignedTransaction:'0x',transactionNodes:[],
    receipt:'0x',receiptNodes:[],previousReceipt:'0x',previousNodes:[],reserveLog:0,resultLog:0,
  }]);
  async function reserve(wallet,to,data,gasLimit=100_000n,signer){
    const nonce=await nextNonce(wallet);
    return budget.reserveAndSign({payer:wallet.address,to,data,nonce,gasLimit,gasPrice:fee,
      sign:signer??(tx=>wallet.signTransaction(tx))});
  }
  const send=raw=>rpc('eth_sendRawTransaction',[raw]);
  const current=await month();
  authenticated=false;
  await assert.rejects(reserve(accounts[0],relay.address,contractCall(accounts[0],1)),/quote unavailable/);
  assert.equal(budget.totals(current).pending,0n);
  authenticated=true;
  const first=await reserve(accounts[0],relay.address,contractCall(accounts[0],1),100_000n,async tx=>{
    assert.ok(budget.totals(current).pending>0n,'Reserve must precede signing');
    return accounts[0].signTransaction(tx);
  });
  assert.equal(await send(first.raw),first.hash);
  const paid=await settle(first);
  assert.equal(paid.status,'CONFIRMED');
  await assert.rejects(budget.reconcile(first.operation),/already reconciled/);
  await assert.rejects(reserve(accounts[0],relay.address,contractCall(accounts[0],1,relay.address)),/UNIQUE/);

  const failure=await reserve(accounts[0],relay.address,contractCall(accounts[0],2));
  await rpc('anvil_setStorageAt',[relay.address,'0x0','0x'+'00'.repeat(31)+'01']);
  await send(failure.raw);
  const failed=await settle(failure);
  assert.equal(failed.status,'REVERTED');
  assert.ok(failed.chargedUsdE18>0n);
  assert.equal(failed.kind,'execution');
  console.log('PASS reserve-before-sign and actual successful/reverted execution fees without duplicate charge');

  const submission=await reserve(accounts[1],proof.address,evidence(failure.raw));
  const headerData=proofInterface.encodeFunctionData('archiveHeader',[10,'0x11']);
  const archive=await reserve(accounts[2],proof.address,headerData);
  await send(submission.raw);
  await send(archive.raw);
  const [proven,archived]=[await settle(submission),await settle(archive)];
  assert.equal(proven.kind,'proof');
  assert.equal(archived.kind,'header');
  assert.equal(budget.totals(current).spent,[paid,failed,proven,archived].reduce((a,b)=>a+b.chargedUsdE18,0n));
  await assert.rejects(reserve(accounts[1],proof.address,evidence(failure.raw,'0x22')),/UNIQUE/);
  await assert.rejects(reserve(accounts[2],proof.address,proofInterface.encodeFunctionData('archiveHeader',[10,'0x22'])),/UNIQUE/);
  await assert.rejects(reserve(accounts[0],proof.address,evidence(first.raw)),/not authorized/);
  assert.equal(budget.totals(current).pending,0n);
  console.log('PASS actual proof and header fees share the cap without recursive settlement or repeated logical work');

  const jobs=await Promise.allSettled([3,4,5].map(i=>
    reserve(accounts[i],relay.address,contractCall(accounts[i],10+i),4_000_000n)));
  assert.equal(jobs.filter(job=>job.status==='fulfilled').length,2);
  assert.match(jobs.find(job=>job.status==='rejected').reason.message,/limit exhausted/);
  const live=jobs.filter(job=>job.status==='fulfilled').map(job=>job.value);
  assert.equal(budget.totals(current).pending,E('960'));
  budget.close();
  budget=openMonthlyAdmission(cfg);
  assert.equal(budget.totals(current).pending,E('960'));
  assert.equal((await budget.reconcile(live[0].operation)).status,'PENDING_FINALITY');
  const [year,number]=current.split('-').map(Number);
  await rpc('evm_setNextBlockTimestamp',[Date.UTC(year,number,1)/1000]);
  await rpc('anvil_mine',['0x4']);
  const following=await month();
  assert.notEqual(following,current);
  assert.equal(budget.totals(following).available,E('40'));
  await assert.rejects(reserve(accounts[1],proof.address,evidence(first.raw),4_000_000n),/limit exhausted/);
  await send(live[0].raw);
  const resumed=await settle(live[0]);
  assert.equal(resumed.period,following);
  assert.equal(budget.totals(following).pending,E('480'));
  assert.ok(budget.totals(following).spent+budget.totals(following).pending<=E('1000'));
  assert.equal(Transaction.from(live[1].raw).hash,live[1].hash);
  console.log('PASS concurrent USD cap, durable reservations, rollover, finality and unused reservation release');

  const chosen=accounts[1];
  const data=evidence(first.raw,'0x4455');
  await assert.rejects(reserve(chosen,proof.address,data,100_000n,async tx=>chosen.signTransaction({...tx,gasLimit:tx.gasLimit+1n})),/deviated/);
  const operation='proof:'+keccak256(first.raw);
  assert.equal((await budget.reconcile(operation)).status,'PENDING_SIGNATURE');
  assert.equal(budget.totals(following).pending,E('492'));
  console.log('PASS signer envelope substitution is refused and ambiguous signature keeps budget locked');
}
try{await run();}
finally{budget?.close();node.destroy();rmSync(store,{recursive:true,force:true});}
