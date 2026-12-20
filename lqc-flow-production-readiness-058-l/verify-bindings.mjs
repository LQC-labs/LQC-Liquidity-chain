import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ethers} from './ethers.mjs';

// The launcher supplies approved archival JSON on stdin and saves stdout privately.
const inputs=JSON.parse(readFileSync(0,'utf8'));
const json=name=>{assert.ok(Object.hasOwn(inputs,name),'Missing approved input');return inputs[name];};
import {createHash} from 'node:crypto';

const reports={};
const save=(name,value)=>{reports[name]=value;};
const old=json('058-e-deployment.json'),oldPins=json('058-e-bindings.json'),registry={},checks=[];
function add(label,chain,checkpoint,lineage,bindings){const byAddress=new Map(),entries={};for(const [name,b] of Object.entries(bindings)){
    assert.ok(ethers.isAddress(b.address),name);assert.match(b.runtimeHash,/^0x[\da-f]{64}$/i);assert.ok(b.runtimeBytes>0&&b.runtimeBytes<=24576,name);const abi=new ethers.Interface(b.abi),functions=abi.fragments.filter(f=>f.type==='function').map(f=>({selector:f.selector,signature:f.format('sighash')}));entries[name]={...b,functions,abiSHA256:createHash('sha256').update(JSON.stringify(b.abi)).digest('hex')};const key=b.address.toLowerCase(),all=byAddress.get(key)??[];assert.ok(all.every(x=>x.runtimeHash===b.runtimeHash),'conflicting same-lineage runtime pin');all.push({...entries[name],name,abiObject:abi});byAddress.set(key,all);
}registry[label]={chain,checkpoint,lineage,count:Object.keys(entries).length,bindings:entries};return byAddress;}
const base={};for(const [id,bindings] of Object.entries(old)){const p=oldPins.chains.find(x=>x.chain===Number(id));base[id]=add('058-E/F-'+id,+id,p.checkpoint,p.lineage,bindings);}
assert.equal(Object.keys(old['97']).length+Object.keys(old['31337']).length,199);
const candidate={};for(const [name,path,expected] of [['058-J','058-j-checkpoint.json',38],['058-K-primary','058-k-checkpoint.json',45],['058-K-eligible-Space','058-k-space-checkpoint.json',45],['058-L','058-l-checkpoint.json',null]]){
    const c=json(path),lineage=c.records.find(x=>x.Height===499).Hash;if(expected!==null)assert.equal(Object.keys(c.bindings).length,expected);candidate[name]=add(name,97,c.anchor.hash,lineage,c.bindings);
}
function verify(stage,record,index){const b=record.binding,tx=ethers.Transaction.from(record.row.Raw);assert.equal(tx.hash,record.hash);assert.equal(tx.chainId,BigInt(b.chain));const targets=index.get(tx.to.toLowerCase());assert.ok(targets?.length,'receipt target not in archived bindings');const selector=tx.data.slice(0,10);assert.ok(targets.some(x=>x.abiObject.getFunction(selector)),`${stage}/${record.service} actual transaction selector ${selector}`);
    const pins=Object.entries(b.hashes??{}).map(([name,p])=>{if(!p.address||!p.hash)return {name,state:'UNRESOLVED_FORMAT'};const found=index.get(p.address.toLowerCase());const matched=found?.some(x=>x.runtimeHash===p.hash);return {name,address:p.address,runtimeHash:p.hash,matched:!!matched};});
    checks.push({stage,service:record.service,operation:record.operation,txHash:tx.hash,target:tx.to,actualSelector:selector,declaredExecutionSelector:b.selector,chain:b.chain,genesis:b.genesis,lineage:b.lineage,policyVersion:b.policyVersion,executionEpoch:b.generation,keyEpoch:b.epoch,receiptState:record.receiptState,pinChecks:pins});
}
for(const e of json('058-e-transactions.json'))verify('058-E',{...e,service:e.binding.service,operation:'supply',receiptState:'LOCAL_EXECUTION_FINALIZED'},base[e.binding.chain]);
for(const r of json('058-f-transactions.json'))verify('058-F',r,base[r.binding.chain]);
for(const [stage,path] of [['058-J','058-j-transactions.json'],['058-K-primary','058-k-transactions.json'],['058-K-eligible-Space','058-k-space-transactions.json'],['058-L','058-l-transactions.json']])for(const r of json(path))verify(stage,r,candidate[stage]);
for(const r of json('058-l-quota-transactions.json')){const tx=ethers.Transaction.from(r.row.Raw),expected=registry['058-L'].bindings[r.plan.relay];assert.equal(tx.hash,r.row.Hash);assert.equal(tx.to.toLowerCase(),expected.address.toLowerCase());assert.ok(new ethers.Interface(expected.abi).getFunction(tx.data.slice(0,10)));checks.push({stage:'058-L',service:r.service,operation:r.plan.kind==='earn'?'supply':'stake',txHash:tx.hash,target:tx.to,actualSelector:tx.data.slice(0,10),policyVersion:r.plan.request.policyVersion,executionEpoch:r.plan.order.transportEpoch,keyEpoch:r.plan.auth.epoch,receiptState:r.financialFinality,pinChecks:[{name:r.plan.relay,address:expected.address,runtimeHash:expected.runtimeHash,matched:true}]});}
const unresolved=checks.flatMap(c=>c.pinChecks.filter(p=>p.matched!==true).map(p=>({stage:c.stage,service:c.service,transaction:c.txHash,...p})));save('BINDING-REGISTRY.json',registry);save('BINDING-CHECK.json',{scope:'archived actual deployment bindings and signed local execution receipt comparison; separate lineages',contractCounts:Object.fromEntries(Object.entries(registry).map(([n,b])=>[n,b.count])),transactionChecks:checks,unresolved,productionRuntimeVerification:'HOLD'});
process.stdout.write(JSON.stringify(reports)+'\n');
