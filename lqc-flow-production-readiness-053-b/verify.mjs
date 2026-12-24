import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";
import {createHash,createHash as sha} from "node:crypto";
import {ethers} from "../dex/node_modules/ethers/lib.esm/index.js";
import solc from "../dex/node_modules/solc/index.js";
import {withChain} from "../lqc-flow-production-readiness-053-a/local-chain.mjs";

const read=path=>readFile(new URL(path,import.meta.url),"utf8");
const parse=async path=>JSON.parse(await read(path));
const sha256=value=>sha("sha256").update(value).digest("hex");
const files={};
for(const name of ["Shake.sol","MlDsa65.sol"]) files[name]={content:await read("./"+name)};
files["Meter.sol"]={content:`pragma solidity ^0.8.24;
import {Shake} from "./Shake.sol";
interface IVerifier {function verifyWithContext(bytes calldata,bytes calldata,bytes calldata,bytes calldata) external view returns(bool);}
contract Meter {
  function shake(bytes calldata input,uint256 length,uint256 rate) external pure returns(bytes memory out){
    Shake.Sponge memory state=Shake.init(input,rate);
    out=new bytes(length);
    for(uint256 i;i<length;++i) out[i]=bytes1(Shake.next(state));
  }
  function measure(IVerifier verifier,bytes calldata pk,bytes calldata msg_,bytes calldata sig,bytes calldata ctx)
    external view returns(bool result,uint256 gasUsed){
    uint256 start=gasleft();
    result=verifier.verifyWithContext(pk,msg_,sig,ctx);
    gasUsed=start-gasleft();
  }
}`};
const settings={viaIR:true,optimizer:{enabled:true,runs:200},evmVersion:"shanghai",
  outputSelection:{"*":{"*":["abi","evm.bytecode.object","evm.deployedBytecode.object"]}}};
const output=JSON.parse(solc.compile(JSON.stringify({language:"Solidity",sources:files,settings})));
assert.deepEqual((output.errors??[]).filter(e=>e.severity==="error"),[]);
const compiled=output.contracts["MlDsa65.sol"].MlDsa65;
const runtime=compiled.evm.deployedBytecode.object;
const artifact={compiler:solc.version(),settings,abi:compiled.abi,bytecode:"0x"+compiled.evm.bytecode.object,
  runtimeHash:ethers.keccak256("0x"+runtime),runtimeBytes:runtime.length/2};
await writeFile(new URL("./BUILD.json",import.meta.url),JSON.stringify(artifact,null,2)+"\n");

const baseline="../lqc-flow-production-readiness-045-d1/";
const promptPath=baseline+"evidence/prompt.json", expectedPath=baseline+"evidence/expectedResults.json";
const checks=await read(baseline+"SHA256SUMS");
for (const path of [promptPath,expectedPath]){
  const label=path.split("/").at(-1);
  const line=checks.split("\n").find(row=>row.endsWith(label));
  assert.ok(line,"Preserved vector hash missing");
  assert.equal(sha256(await read(path)),line.split(/\s+/)[0]);
}
const prompt=await parse(promptPath), expected=await parse(expectedPath);
const group=prompt.testGroups.find(g=>g.parameterSet==="ML-DSA-65"&&g.signatureInterface==="external"&&g.preHash==="pure");
const resultById=new Map(expected.testGroups.find(g=>g.tgId===group.tgId).tests.map(v=>[v.tcId,v.testPassed]));
const opensslLog=await read(baseline+"VECTOR-RESULT.txt");
for(const vector of group.tests){
  const outcome=resultById.get(vector.tcId)?"True":"False";
  assert.ok(opensslLog.split("\n").includes(`ML-DSA-65 tg=${group.tgId} tc=${vector.tcId} expected=${outcome} PASS`));
}
const hex=value=>"0x"+value;
function mutate(value,offset=0) {
  const bytes=ethers.getBytes(value);
  bytes[offset]^=1;
  return ethers.hexlify(bytes);
}

await withChain(97n,async ({provider,rpc})=>{
  const signer=await provider.getSigner(0);
  async function deploy(a){
    return (await new ethers.ContractFactory(a.abi,"0x"+a.evm.bytecode.object,signer).deploy()).waitForDeployment();
  }
  const verifier=await deploy(compiled);
  const meter=await deploy(output.contracts["Meter.sol"].Meter);
  const measuredRuntime=await provider.getCode(verifier.target);
  assert.equal(ethers.keccak256(measuredRuntime),artifact.runtimeHash);
  const primitive=[];
  for(const [rate,algorithm] of [[136,"shake256"],[168,"shake128"]]){
    for(const length of [0,rate,rate+1]){
      const input=Buffer.from(Array.from({length},(_,i)=>i%251));
      const out=await meter.shake(input,rate+19,rate);
      assert.equal(out,hex(createHash(algorithm,{outputLength:rate+19}).update(input).digest("hex")));
      primitive.push({algorithm,length,result:"PASS"});
    }
  }
  console.log("PASS SHAKE128/256 absorb and squeeze across block boundaries");
  const rows=[];
  async function check(id,test,want){
    const [actual,gas]=await meter.measure(verifier.target,test.pk,test.msg,test.sig,test.ctx,{gasLimit:190000000});
    rows.push({id,expected:want,actual,gas:String(gas)});
    console.log(id,actual===want?"PASS":"FAIL",String(gas));
    assert.equal(actual,want,id);
  }
  for(const vector of group.tests){
    const test={pk:hex(vector.pk),msg:hex(vector.message),sig:hex(vector.signature),ctx:hex(vector.context)};
    await check("ACVP-"+vector.tcId,test,resultById.get(vector.tcId));
  }
  const good=group.tests.find(v=>resultById.get(v.tcId));
  const test={pk:hex(good.pk),msg:hex(good.message),sig:hex(good.signature),ctx:hex(good.context)};
  await check("tampered-signature",{...test,sig:mutate(test.sig)},false);
  await check("changed-message",{...test,msg:mutate(test.msg)},false);
  await check("different-public-key",{...test,pk:mutate(test.pk)},false);
  const malformed=ethers.getBytes(test.sig);
  malformed[3303]=255;
  await check("noncanonical-hint",{...test,sig:ethers.hexlify(malformed)},false);
  await check("truncated-key",{...test,pk:test.pk.slice(0,-2)},false);
  const header=await rpc("eth_getBlockByNumber",["latest",false]);
  await writeFile(new URL("./RESULT.json",import.meta.url),JSON.stringify({
    vectorSet:prompt.vsId,group:group.tgId,baseline:"045-D1 / 045-D2",
    runtimeBytes:artifact.runtimeBytes,runtimeHash:artifact.runtimeHash,blockGasLimit:String(BigInt(header.gasLimit)),primitive,rows
  },null,2)+"\n");
});
