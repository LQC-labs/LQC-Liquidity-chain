import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";
import solc from "../dex/node_modules/solc/index.js";
import {ethers} from "../dex/node_modules/ethers/lib.esm/index.js";
import {evaluateMlDsa65} from "../lqc-flow-production-readiness-048-e/qshield-benchmark.mjs";
import {withChain} from "../lqc-flow-production-readiness-053-a/local-chain.mjs";

const load=async file=>JSON.parse(await readFile(new URL(file,import.meta.url),"utf8"));
const build=await load("./BUILD.json");
const accepted=await load("./RESULT.json");
assert.equal(build.runtimeHash,accepted.runtimeHash);
const prompt=await load("../lqc-flow-production-readiness-045-d1/evidence/prompt.json");
const row=prompt.testGroups.find(g=>g.tgId===accepted.group).tests.find(t=>t.tcId===42);
assert.equal(row.context,"");
const vector={id:"ACVP-42",publicKey:"0x"+row.pk,message:"0x"+row.message,signature:"0x"+row.signature,expected:true};
const malformed=ethers.getBytes(vector.signature);
malformed[3303]=255;

await withChain(97n,async({provider,rpc})=>{
  const verifier=await (await new ethers.ContractFactory(build.abi,build.bytecode,await provider.getSigner(0)).deploy()).waitForDeployment();
  const cases=[vector,{...vector,id:"ACVP-42-malformed-hint",signature:ethers.hexlify(malformed),expected:false}];
  const result=await evaluateMlDsa65(rpc,{address:verifier.target,runtimeHash:build.runtimeHash},cases);
  const sources={"QShieldAdapter.sol":{content:await readFile(new URL("./QShieldAdapter.sol",import.meta.url),"utf8")}};
  const output=JSON.parse(solc.compile(JSON.stringify({language:"Solidity",sources,settings:build.settings})));
  assert.deepEqual((output.errors??[]).filter(e=>e.severity==="error"),[]);
  const compiled=output.contracts["QShieldAdapter.sol"].QShieldAdapter;
  const adapter=await (await new ethers.ContractFactory(compiled.abi,"0x"+compiled.evm.bytecode.object,await provider.getSigner(0))
    .deploy(verifier.target,build.runtimeHash)).waitForDeployment();
  const runtimeHash=ethers.keccak256(await provider.getCode(adapter.target));
  const via=await evaluateMlDsa65(rpc,{address:adapter.target,runtimeHash},cases);
  const contextual=[];
  for(const input of prompt.testGroups.find(g=>g.tgId===accepted.group).tests.filter(t=>[33,37].includes(t.tcId))){
    const args=[input.pk,input.message,input.signature,input.context].map(value=>"0x"+value);
    assert.equal(await verifier.verifyWithContext(...args,{gasLimit:30000000}),true);
    assert.equal(await adapter.verifyWithContext(...args,{gasLimit:30000000}),true);
    contextual.push({id:"ACVP-"+input.tcId,
      directGas:await verifier.verifyWithContext.estimateGas(...args),
      adapterGas:await adapter.verifyWithContext.estimateGas(...args)});
  }
  assert.equal(await adapter.verify(vector.publicKey,vector.message,vector.signature,{gasLimit:30000000}),true);
  await writeFile(new URL("./ADAPTER-RESULT.json",import.meta.url),JSON.stringify(
    {direct:result,adapter:{runtimeHash,...via},contextual},(_,value)=>typeof value==="bigint"?String(value):value,2)+"\n");
  assert.equal(result.status,"VECTORS_MATCH");
  assert.equal(via.status,"VECTORS_MATCH");
  console.log("PASS direct and runtime-pinned QShield adapter verification");
});
