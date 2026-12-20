import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {resolve} from "node:path";
import {readFileSync,writeFileSync} from "node:fs";
import {fileURLToPath} from "node:url";

const root=new URL("../",import.meta.url);
const bytes=path=>readFileSync(new URL(path,root));
const load=path=>JSON.parse(bytes(path));
const stage=(id,name)=>"lqc-flow-production-readiness-054-"+id+"/"+name;
const sha=value=>createHash("sha256").update(value).digest("hex");
const hex=(value,length)=>typeof value==="string"&&new RegExp("^0x[0-9a-f]{"+length+"}$","i").test(value);
const cap=16_777_216;

const coverage={
  a:["LOCAL_COMPLETE","native Parlia comparison and EVM fork compatibility"],b:["LOCAL_COMPLETE","Jenner gas limits and QShield execution"],
  c:["LOCAL_COMPLETE","independent finality and settlement guard"],d:["LOCAL_COMPLETE","competing branches and isolated restart"],
  e:["LOCAL_COMPLETE","validator system trie evidence"],f:["PARTIAL","pinned historical Chapel profiles and 64-address fixture"],
  g:["LOCAL_COMPLETE","shared MPT proof and bounded session storage"],h:["LOCAL_COMPLETE","native local final settlement"],
  i:["LOCAL_COMPLETE","combined hybrid approval, Gasless and finality"],j:["LOCAL_COMPLETE","bilateral ledger and settlement proofs"],
  k:["LOCAL_COMPLETE","Solver risk limits and parallel allocation"],l:["PARTIAL","12/24 native settlement and 48-request replay"],
  m:["PARTIAL","separated processes and durable authority journal"],n:["PARTIAL","real loopback fencing and transport isolation"],
  o:["PARTIAL","native two-chain authority cutover"],p:["PARTIAL","integrated authenticated recovery and six-ledger gate"],
  q:["PARTIAL","browser, authenticated API, common-root local state and real protected no-asset probe"],
  r:["PARTIAL","real protected local token transfer and Q continuation"]
};
const parts=[];
for(const [id,[status,scope]] of Object.entries(coverage)){
  const path=stage(id,"SHA256SUMS");
  const cwd=fileURLToPath(new URL(".",new URL(path,root)));
  for(const file of id<="b"?["SHA256SUMS"]:["SHA256SUMS","BASELINE-SHA256SUMS"]){
    for(const line of readFileSync(resolve(cwd,file),"utf8").trimEnd().split("\n")){
      const entry=/^([a-f0-9]{64}) [ *](.+)$/.exec(line);
      assert.ok(entry,resolve(cwd,file));
      assert.equal(sha(readFileSync(resolve(cwd,entry[2]))),entry[1],entry[2]);
    }
  }
  parts.push({stage:"054-"+id.toUpperCase(),status,scope,manifest:path,sha256:sha(bytes(path))});
}
console.log("PASS all 18 stage manifests and available input baselines");

const schemas=[
  ["b","DIRECT-GASLESS-RESULT.json","runtime"],["b","ROTATION-SAFE-RESULT.json","runtime"],
  ...["c","d","e","f","g"].map(id=>[id,"RESULT.json","contracts"]),
  ["h","RELEASE.json","release"],...["i","j","k"].map(id=>[id,"RELEASE.json","bindings"]),
  ["l","RELEASE-12.json",null],["l","RELEASE-24.json",null],
  ["o","RESULT.json","contracts"],["q","RESULT.json","bindings"],["r","RESULT.json","bindings"]
];
const bindings=[];
function catalogContracts(path,scope,group){
  for(const [contract,value] of Object.entries(group)){
    if(!value||typeof value!=="object") continue;
    if(scope===null&&value.address===undefined&&(contract==="97"||contract==="31337")){
      catalogContracts(path,Number(contract),value);
      continue;
    }
    const runtime=value.runtimeHash??value.runtimeKeccak256??value.hash;
    const runtimeBytes=value.runtimeBytes??value.bytes;
    if(!value.address) continue;
    assert.ok(hex(value.address,40)&&hex(runtime,64)&&Number.isSafeInteger(runtimeBytes)&&runtimeBytes>0,path+" "+contract);
    const declared=value.dependencies??value.dependency??null;
    const methods=value.abi?.filter(item=>item.type==="function").map(item=>item.name)??null;
    bindings.push({path,chainFixture:scope,contract,address:value.address.toLowerCase(),runtimeHash:runtime.toLowerCase(),
      runtimeBytes,abiSha256:value.abi?sha(JSON.stringify(value.abi)):null,methods,declaredDependencies:declared,
      attribution:"historical fixture manifest; no deployment or ACL attestation"});
  }
}
for(const [id,file,key] of schemas){
  const path=stage(id,file),data=load(path);
  catalogContracts(path,null,key?data[key]:data);
}
catalogContracts(stage("n","RESULT.json"),31337,{FencedRelay:load(stage("n","RESULT.json")).contract});
const rowsFor=(values,path)=>values.filter(row=>row.path===path);
for(const binding of bindings){
  binding.dependencyResolution=binding.declaredDependencies?.map(specifier=>{
    if(typeof specifier!=="string") return {specifier,scope:"unresolved"};
    const split=/^(97|31337):(.+)$/.exec(specifier);
    const chain=split?Number(split[1]):binding.chainFixture,name=split?split[2]:specifier;
    const matched=rowsFor(bindings,binding.path).filter(row=>row.chainFixture===chain&&row.contract===name);
    return matched.length===1?{specifier,chain,contract:name,address:matched[0].address}:{specifier,scope:"unresolved"};
  })??null;
}

const a=load(stage("r","RESULT.json")),q=load(stage("q","RESULT.json")),qFinal=load(stage("r","CONTINUATION.json"));
const archived=load(stage("q","PARLIA-EVIDENCE.json")),extended=load(stage("r","CONTINUATION-EVIDENCE.json"));
for(const chain of [97,31337])assert.deepEqual(extended[chain].records.slice(0,archived[chain].records.length),archived[chain].records);
assert.equal(qFinal.continuation.hash,q.protectedTransaction.hash);
assert.equal(qFinal.continuation.block,q.protectedTransaction.block);
for(const [result,evidence] of [[a.finality,load(stage("r","PARLIA-EVIDENCE.json"))],[qFinal.continuation,extended]]){
  assert.equal(result.state,"CONFIRMED");
  assert.ok(evidence[97].records.at(-1).Finalized>=result.height);
  const evidenceBlock=evidence[97].records.find(row=>row.Height===result.height);
  assert.equal(result.block,evidenceBlock.Hash);
  assert.equal(evidence[97].receipts.filter(row=>row.Hash===result.hash&&row.Height===result.height).length,1);
}
assert.deepEqual(a.browser.views.views.map(x=>[x.width,x.phase,x.hash]),[
  [1280,"CONFIRMATION_PENDING",a.finality.hash],[390,"CONFIRMED",a.finality.hash]]);
assert.deepEqual([a.browser.views.outgoing,a.browser.views.errors,a.browser.views.missing],[[],[],[]]);
assert.equal(a.protectedTransaction.count,1);
assert.equal(a.protectedTransaction.duplicate,0);
const {protectedBefore,protectedAfter,recipientBefore,recipientAfter}=a.accounting.localToken;
assert.equal(protectedBefore-protectedAfter,recipientAfter-recipientBefore);
const original=load(stage("r","HELD-EVIDENCE.json"));
assert.equal(original.records.length,10);
assert.equal(original.released,0);
assert.equal(new Set(original.records.map(row=>row.intent)).size,10);
assert.ok(original.records.every(row=>row.status==="FINALITY_HOLD"&&!row.terminal.finalized&&row.terminal.height>original.anchor.height));
for(const key of ["source","destination"]){
  assert.equal(original.records.reduce((total,row)=>total+BigInt(row.retained[key]),0n),BigInt(original[key]));
  assert.equal(original[key],a.retained[key]);
}
const priorJ=load(stage("j","RESULT.json")).accounting,priorK=load(stage("k","RESULT.json")).accounting,
  priorL=load(stage("l","LIVE-24.json")).accounting,gasless=load(stage("i","RESULT.json")).accounting;
for(const key of ["sourceEscrow","exposure","committed","unconfirmed","destinationVault"])assert.equal(priorJ[key],"0");
const sum=list=>list.reduce((acc,amount)=>acc+BigInt(amount),0n);
assert.equal(sum([...priorK.sourceSolver,...priorK.sourceRefunds,priorK.sourceEscrow,priorK.sourceGate,priorK.registryCustody,
  priorK.vaultBondCustody]),BigInt(priorK.sourceSupply));
assert.equal(sum([...priorK.destinationSolvers,...priorK.destinationUsers,priorK.destinationVault]),BigInt(priorK.destinationSupply));
assert.equal(sum([...priorL.sourceSolvers,...priorL.sourceAccounts,priorL.sourceBond,priorL.sourceCollateral]),BigInt(priorL.sourceSupply));
assert.equal(sum([...priorL.destinationSolvers,...priorL.destinationRecipients]),BigInt(priorL.destinationSupply));
assert.equal(sum([gasless.costWei,gasless.returnedWei]),BigInt(gasless.reservedWei));
const crypto=load("lqc-flow-production-readiness-053-q/RESULT.json").contracts;
for(const [binding,name] of [["cache","MlDsa65Cached"],["independent","IndependentMlDsa65"]])
  assert.equal(a.bindings[97][binding].runtimeHash,crypto[name].runtimeKeccak256);
console.log("PASS held reservations, bilateral and supply identities, Gasless reserve equation, Q→R continuity and R browser hash");

const gasFiles=[
  ...["DIRECT-GASLESS-RESULT.json","ROTATION-SAFE-RESULT.json"].map(f=>stage("b",f)),
  ...["c","d","e","f","g","h","i","j","k","n","o","q","r"].map(id=>stage(id,"RESULT.json")),
  stage("l","LIVE-12.json"),stage("l","LIVE-24.json")
];
const gas=gasFiles.map(path=>{
  const report=load(path),items=[...(report.setup??[]),...(report.transactions??report.receipts??[])];
  assert.ok(items.length>0);
  for(const row of items){
    assert.ok(hex(row.hash,64)&&Number.isSafeInteger(row.gas)&&row.gas>=0&&row.gas<=cap,path);
    if(row.limit!==undefined)assert.ok(row.limit>=row.gas&&row.limit<=cap,path+" "+row.name);
  }
  const max=items.reduce((best,entry)=>entry.gas>best.gas?entry:best,items[0]);
  return {path,examined:items.length,limitsRecorded:items.filter(row=>row.limit!==undefined).length,
    maximum:{label:max.name,gas:max.gas,limit:max.limit??null,hash:max.hash}};
});
console.log("PASS archived signed receipt gas and recorded transaction limits are within Jenner cap");
const addressScopes=new Map();
for(const row of bindings){
  if(row.chainFixture===null) continue;
  const key=row.chainFixture+":"+row.address;
  if(!addressScopes.has(key)) addressScopes.set(key,[]);
  addressScopes.get(key).push({path:row.path,contract:row.contract,runtimeHash:row.runtimeHash});
}
const incompatibleAddressReuse=[...addressScopes].filter(([,rows])=>new Set(rows.map(r=>r.runtimeHash)).size>1)
  .map(([key,rows])=>({key,rows,decision:"preserve separate fixture identity"}));
assert.ok(incompatibleAddressReuse.length>0,"CROSS_FIXTURE_SCOPE_CHECK");
console.log("PASS duplicated local address/Chain ID with differing runtime remains separated by fixture");
const manifest={schemaVersion:1,release:"054-S",designation:"ISOLATED_COMPOSITE_REVIEW_CANDIDATE",
  productionReadiness:"HOLD",operationalFinality:"FINALITY_HOLD",
  stages:parts,gas,bindings,incompatibleAddressReuse,
  deploymentBlockers:[
    {id:"CHAPEL_CHECKPOINT",status:"EXTERNAL_VERIFICATION_PENDING"},
    {id:"ORIGINAL_TEN_TERMINALS",status:"FINALITY_HOLD"},
    {id:"INDEPENDENT_HOSTS_AND_KEYS",status:"EXTERNAL_VERIFICATION_PENDING"},
    {id:"AUDIT_AND_DEPLOYMENT_SUPPLY_CHAIN",status:"PRODUCTION_BLOCKED",inventory:"SUPPLY-CHAIN.json"},
    {id:"OPERATING_LEDGER_MIGRATION",status:"PRODUCTION_BLOCKED"}
  ],
  held:{count:original.records.length,anchor:original.anchor,
    source:original.source,destination:original.destination,released:original.released},
  reopen:{qReceipt:qFinal.continuation,rReceipt:a.finality,browser:a.browser.views.views}};
const file=new URL("./RELEASE-MANIFEST.json",import.meta.url),data=JSON.stringify(manifest,null,2)+"\n";
if(process.argv.includes("--check")) assert.equal(readFileSync(file,"utf8"),data,"CATALOG_DRIFT");
else writeFileSync(file,data);
console.log(JSON.stringify({bindings:bindings.length,abi:bindings.filter(x=>x.abiSha256).length,
  declaredUnresolved:bindings.flatMap(row=>row.dependencyResolution??[]).filter(x=>x.scope==="unresolved").length,
  gasRows:gas.reduce((n,row)=>n+row.examined,0),maximum:Math.max(...gas.map(row=>row.maximum.gas))}));
