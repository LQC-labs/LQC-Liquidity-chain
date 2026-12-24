import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {ethers} from "../dex/node_modules/ethers/lib.esm/index.js";
import {baseline,compiled,compiler,settings,load,read} from "./build.mjs";
import {withChain} from "../lqc-flow-production-readiness-053-p/local-chain.mjs";

const sha256=bytes=>createHash("sha256").update(bytes).digest("hex");
const shake=(kind,bytes,length)=>createHash(kind,{outputLength:length}).update(bytes).digest();
const hex=value=>"0x"+value;
const gas={gasLimit:30_000_000};
const q=8380417;
const powers=[1];
for(let i=1;i<512;i++) powers[i]=(powers[i-1]*1753)%q;

function reverseByte(value){
  let result=0;
  for(let bit=0;bit<8;bit++) result=(result<<1)|((value>>bit)&1);
  return result;
}

// Use direct modular evaluations of the public polynomial as a separate oracle
// for the verifier's butterfly transform.
function referenceRow(pk,row){
  const payload=Buffer.alloc(4608+(row===0?64:0));
  let offset=0;
  for(let col=0;col<5;col++){
    const stream=shake("shake128",Buffer.concat([pk.subarray(0,32),Buffer.from([col,row])]),4096);
    let accepted=0;
    for(let i=0;i+3<=stream.length&&accepted<256;i+=3){
      const value=stream.readUIntLE(i,3)&0x7fffff;
      if(value>=q) continue;
      payload.writeUIntBE(value,offset,3);
      offset+=3;
      accepted++;
    }
    assert.equal(accepted,256);
  }
  const polynomial=Array.from({length:256},(_,i)=>{
    const bit=i*10;
    return ((pk.readUInt16LE(32+320*row+(bit>>3))>>(bit&7))&1023)<<13;
  });
  for(let i=0;i<256;i++){
    const root=2*reverseByte(i)+1;
    const value=polynomial.reduce((sum,coefficient,j)=>(sum+coefficient*powers[(root*j)&511])%q,0);
    payload.writeUIntBE(value,offset,3);
    offset+=3;
  }
  if(row===0) shake("shake256",pk,64).copy(payload,offset);
  return ethers.hexlify(Buffer.concat([Buffer.from([0]),payload]));
}

const evidenceRoot="../lqc-flow-production-readiness-045-d1/";
const vectorHashes=await read(evidenceRoot+"SHA256SUMS");
for(const file of ["prompt.json","expectedResults.json"]){
  assert.equal(sha256(await read(evidenceRoot+"evidence/"+file)),
    vectorHashes.split("\n").find(line=>line.endsWith(" "+file)).split(/\s+/)[0]);
}
const prompt=await load(evidenceRoot+"evidence/prompt.json");
const expected=await load(evidenceRoot+"evidence/expectedResults.json");
const group=prompt.testGroups.find(group=>group.parameterSet==="ML-DSA-65"&&group.signatureInterface==="external"&&group.preHash==="pure");
const answers=new Map(expected.testGroups.find(row=>row.tgId===group.tgId).tests.map(row=>[row.tcId,row.testPassed]));
const opensslLog=new Set((await read(evidenceRoot+"VECTOR-RESULT.txt")).split("\n"));
const archived=await load("../lqc-flow-production-readiness-053-b/RESULT.json");
const independentBaseline=await load("../lqc-flow-production-readiness-053-p/RESULT.json");
const tokenArtifact=await load("../lqc-system-e2e-32-stage118-e-04/out/MockERC20.sol/MockERC20.json");
const opensslBaseline=await read("../lqc-flow-production-readiness-045-d/OPENSSL-BASELINE.txt");
const runDir=await mkdtemp(join(tmpdir(),"lqc-053q-"));
const openssl=(...args)=>execFileSync("/usr/bin/openssl",args,{
  env:{LC_ALL:"C",OPENSSL_CONF:"/dev/null"},stdio:"pipe",timeout:10000
});
function makeKey(label){
  const path=join(runDir,label);
  openssl("genpkey","-provider","default","-algorithm","ML-DSA-65","-out",path);
  const der=openssl("pkey","-in",path,"-pubout","-outform","DER");
  assert.equal(der.length,1974);
  assert.equal(der.subarray(0,22).toString("hex"),"308207b2300b0609608648016503040312038207a100");
  return {path,pk:ethers.hexlify(der.subarray(22))};
}
async function sign(key,message){
  const path=join(runDir,"message");
  await writeFile(path,ethers.getBytes(message),{mode:0o600});
  return ethers.hexlify(openssl("pkeyutl","-sign","-rawin","-inkey",key.path,"-in",path));
}
const result={environment:"LOCAL_CANCUN_ANVIL",productionReadiness:"HOLD",compiler,settings,vectorSet:prompt.vsId,
  vectorGroup:group.tgId,validation:[],receipts:[],registrations:[],vectors:[],rejections:[],contracts:{}};

try{
  for(const path of ["/usr/bin/openssl","/usr/lib/x86_64-linux-gnu/libcrypto.so.3"]){
    assert.equal(sha256(await readFile(path)),opensslBaseline.split("\n").find(line=>line.endsWith(path)).split(/\s+/)[0]);
  }
  await withChain(97n,async({provider,rpc})=>{
    const signer=await provider.getSigner(0), alternate=await provider.getSigner(1);
    const recipient=(await provider.getSigner(2)).address;
    const runtime=target=>provider.getCode(target.target);
    const runtimeHash=async target=>ethers.keccak256(await runtime(target));
    const blockTime=async()=>BigInt((await rpc("eth_getBlockByNumber",["latest",false])).timestamp);
    async function deploy(name,params=[],artifact=compiled[name]){
      const bytecode=artifact.evm?.bytecode.object??artifact.bytecode.object??artifact.bytecode;
      const instance=await (await new ethers.ContractFactory(artifact.abi,bytecode.startsWith("0x")?bytecode:hex(bytecode),signer)
        .deploy(...params)).waitForDeployment();
      const code=await runtime(instance);
      result.contracts[name]={address:instance.target,runtimeBytes:ethers.dataLength(code),runtimeKeccak256:ethers.keccak256(code)};
      if(artifact.evm) assert.equal(result.contracts[name].runtimeBytes,artifact.evm.deployedBytecode.object.length/2);
      return instance;
    }
    async function receipt(label,sent){
      const mined=await (await sent).wait();
      assert.equal(mined.status,1);
      assert.ok(mined.gasUsed<=BigInt(gas.gasLimit));
      const entry={label,gas:String(mined.gasUsed),transactionHash:mined.hash,blockHash:mined.blockHash};
      result.receipts.push(entry);
      return entry;
    }
    async function reject(label,call,selector){
      await assert.rejects(call,error=>{
        assert.equal(error.code,"CALL_EXCEPTION",label);
        if(selector) assert.ok(error.data?.startsWith(selector),label);
        result.rejections.push({label,data:error.data??null,reason:error.reason??null});
        return true;
      });
    }

    const verifier=await deploy("MlDsa65Cached");
    const previous=await deploy("Lqc053B",[],baseline);
    const independent=await deploy("IndependentMlDsa65");
    const meter=await deploy("VerifierMeter");
    assert.equal(await runtimeHash(previous),baseline.runtimeHash);
    assert.equal(await runtimeHash(independent),independentBaseline.contracts.backupVerifier.runtimeKeccak256);
    assert.notEqual(await runtimeHash(verifier),await runtimeHash(independent));
    const entries=new Map();
    const qualified=[];
    async function register(pk,label,checkBytes=false){
      const pkHash=ethers.keccak256(pk);
      if(entries.has(pkHash)) return entries.get(pkHash);
      const keyId=await verifier.keyId(pkHash);
      assert.equal(keyId,ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
        ["uint256","address","bytes32","bytes32","bytes32","bytes32"],
        [97,verifier.target,await runtimeHash(verifier),await verifier.ALGORITHM(),await verifier.CACHE_FORMAT(),pkHash])));
      const rows=[];
      for(let row=0;row<6;row++){
        const mined=await receipt(label+" register row "+row,verifier.connect(row===5?alternate:signer).registerRow(pk,row,gas));
        const entry=await verifier.rowInfo(pkHash,row);
        const code=await provider.getCode(entry.data);
        assert.equal(entry.runtimeHash,ethers.keccak256(code));
        assert.equal(ethers.dataLength(code),1+4608+(row===0?64:0));
        if(checkBytes) assert.equal(code,referenceRow(Buffer.from(ethers.getBytes(pk)),row));
        rows.push({row,transactionHash:mined.transactionHash,gas:mined.gas,pointer:entry.data,codeHash:entry.runtimeHash});
      }
      const item={label,pkHash,keyId,rows,referenceBytesCompared:checkBytes,
        totalGas:String(rows.reduce((sum,row)=>sum+BigInt(row.gas),0n))};
      entries.set(pkHash,item);
      result.registrations.push(item);
      return item;
    }

    const first=group.tests.find(vector=>answers.get(vector.tcId));
    const goodArgs=[first.pk,first.message,first.signature,first.context].map(hex);
    assert.equal(await verifier.verifyWithContext(...goodArgs,gas),false);
    await reject("registration rejects a truncated key",()=>verifier.registerRow.staticCall(goodArgs[0].slice(0,-2),0,gas),
      verifier.interface.getError("InvalidKeyRow").selector);
    await reject("registration rejects a seventh row",()=>verifier.registerRow.staticCall(goodArgs[0],6,gas),
      verifier.interface.getError("InvalidKeyRow").selector);
    for(const vector of group.tests){
      const id="ACVP-"+vector.tcId;
      const wanted=answers.get(vector.tcId);
      assert.equal(typeof wanted,"boolean");
      assert.ok(opensslLog.has("ML-DSA-65 tg="+group.tgId+" tc="+vector.tcId+" expected="+(wanted?"True":"False")+" PASS"));
      const args=[vector.pk,vector.message,vector.signature,vector.context].map(hex);
      const registration=await register(args[0],id,wanted);
      const [accepted,cachedGas]=await meter.measure(verifier.target,...args,gas);
      assert.equal(accepted,wanted,id);
      const saved=archived.rows.find(row=>row.id===id);
      assert.equal(saved.actual,wanted);
      const prior=BigInt(saved.gas), reduction=100*(Number(prior)-Number(cachedGas))/Number(prior);
      const row={id,expected:wanted,actual:accepted,messageBytes:vector.message.length/2,contextBytes:vector.context.length/2,
        baselineVerificationGas:String(prior),cachedVerificationGas:String(cachedGas),reductionPercent:Number(reduction.toFixed(2)),
        cachedKeyId:registration.keyId,archivedOpenSSL:"PASS"};
      result.vectors.push(row);
      if(wanted) qualified.push(row);
    }
    assert.equal(qualified.length,3);
    result.validation.push("all official external pure vectors agree with archived OpenSSL including three valid keys");
    result.validation.push("packed matrix, public-key NTT and transcript bytes match direct offline derivation");
    console.log("ACVP",result.vectors.length,qualified.map(row=>[row.id,row.cachedVerificationGas]));

    const firstEntry=entries.get(ethers.keccak256(goodArgs[0]));
    const other=group.tests.find(vector=>vector.pk!==first.pk&&answers.get(vector.tcId));
    const otherEntry=entries.get(ethers.keccak256(hex(other.pk)));
    assert.notEqual(firstEntry.keyId,otherEntry.keyId);
    await reject("another caller cannot overwrite a registered row",
      ()=>verifier.connect(alternate).registerRow.staticCall(goodArgs[0],0,gas),verifier.interface.getError("RowAlreadyRegistered").selector);
    assert.equal(await verifier.verifyWithContext(hex(other.pk),...goodArgs.slice(1),gas),false);
    const sampleBlock=await rpc("evm_snapshot");
    const foreign=await provider.getCode(otherEntry.rows[0].pointer);
    await rpc("anvil_setCode",[firstEntry.rows[0].pointer,foreign]);
    assert.equal(await verifier.verifyWithContext(...goodArgs,gas),false);
    assert.equal(await rpc("evm_revert",[sampleBlock]),true);
    const missingBlock=await rpc("evm_snapshot");
    await rpc("anvil_setCode",[firstEntry.rows[5].pointer,"0x"]);
    assert.equal(await verifier.verifyWithContext(...goodArgs,gas),false);
    assert.equal(await rpc("evm_revert",[missingBlock]),true);
    assert.equal(await verifier.verifyWithContext(...goodArgs,gas),true);
    result.validation.push("registration is append-only and foreign bytes, wrong keys, or missing row code fail closed");

    const current=makeKey("old-local"), next=makeKey("new-local"), owner=ethers.Wallet.createRandom();
    await register(current.pk,"account initial ML-DSA key",true);
    const short=ethers.id("053-Q fixed-size approval gas comparison");
    const shortSignature=await sign(current,short);
    const oldBench=await meter.measure(previous.target,current.pk,short,shortSignature,"0x",gas);
    const newBench=await meter.measure(verifier.target,current.pk,short,shortSignature,"0x",gas);
    assert.equal(oldBench[0],true);
    assert.equal(newBench[0],true);
    const oldReceipt=await receipt("053-B direct 32-byte verification",previous.verify.send(current.pk,short,shortSignature,gas));
    const newReceipt=await receipt("053-Q direct 32-byte verification",verifier.verify.send(current.pk,short,shortSignature,gas));
    result.fixedDigestGas={baselineGas:oldReceipt.gas,cachedGas:newReceipt.gas,
      reductionPercent:Number((100*(1-Number(newReceipt.gas)/Number(oldReceipt.gas))).toFixed(2)),
      baselineMeter:String(oldBench[1]),cachedMeter:String(newBench[1]),targetGas:10000000};

    const pair=[verifier.target,await runtimeHash(verifier),independent.target,await runtimeHash(independent)];
    const policy=await deploy("DualMlDsaPolicy",[...pair,false]);
    const recovery=await deploy("RecoveryMlDsaPolicy",[...pair,true],compiled.DualMlDsaPolicy);
    const token=await deploy("TestAsset",["Isolated test asset","LOCAL"],tokenArtifact);
    const account=await deploy("KeyManagedAccount",[owner.address,token.target,policy.target,await runtimeHash(policy),current.pk,
      [ethers.ZeroHash,ethers.ZeroHash,ethers.ZeroHash],60,token.target,meter.target,ethers.id("local market"),
      [token.target,meter.target,meter.target,1]]);
    await (await token.mint(account.target,100)).wait();

    const proof=async(key,digest,label,target=policy)=>{
      const pq=await sign(key,digest);
      await receipt(label+" independent witness",target.recordIndependent(key.pk,digest,pq,gas));
      return [owner.signingKey.sign(digest).serialized,key.pk,pq];
    };
    const auth=async callsHash=>({callsHash,executor:signer.address,nonce:await account.nonce(),epoch:await account.epoch(),
      deadline:await blockTime()+900n,maxGasPrice:ethers.parseUnits("20","gwei")});
    const execute=async(key,value,label)=>{
      const calls=[{to:token.target,value:0,data:token.interface.encodeFunctionData("transfer",[recipient,value])}];
      const authorization=await auth(await account.callsHash(calls));
      const digest=await account.executionDigest(authorization);
      const signed=await proof(key,digest,label);
      const mined=await receipt(label+" protected execution",account.execute(calls,authorization,...signed,gas));
      return {calls,gas:mined.gas,transactionHash:mined.transactionHash};
    };
    const firstExecution=await execute(current,3,"initial key");
    assert.equal(await token.balanceOf(recipient),3n);

    const nextKeyHash=ethers.keccak256(next.pk);
    const change=await auth(nextKeyHash);
    const request=await account.rotationDigest(change);
    const changeProof=await proof(current,request,"rotation request");
    await receipt("key rotation request",account.startRotation(nextKeyHash,change,...changeProof,gas));
    const possession=await account.possessionDigest(request);
    const nextProof=await proof(next,possession,"rotation possession");
    await reject("new key possession cannot use missing or old key cache",
      ()=>account.provePossession.staticCall(request,...nextProof,gas),account.interface.getError("InvalidProof").selector);
    assert.equal(await account.epoch(),1n);
    assert.equal((await account.pending()).proven,false);
    const nextRegistration=await register(next.pk,"replacement ML-DSA key",true);
    await receipt("key rotation possession",account.provePossession(request,...nextProof,gas));
    await receipt("key activation",account.activate(request));
    assert.equal(await account.epoch(),2n);
    assert.equal(await account.publicKeyHash(),nextKeyHash);
    const oldCalls=firstExecution.calls;
    const forgedAuth=await auth(await account.callsHash(oldCalls));
    const oldDigest=await account.executionDigest(forgedAuth);
    const oldKeyProof=await proof(current,oldDigest,"retired key");
    await reject("old registered cache does not restore transaction authority",
      ()=>account.execute.staticCall(oldCalls,forgedAuth,...oldKeyProof,gas),account.interface.getError("InvalidProof").selector);
    assert.equal(await token.balanceOf(recipient),3n);
    const newExecution=await execute(next,4,"replacement key");
    assert.equal(await token.balanceOf(recipient),7n);
    assert.equal(await token.balanceOf(account.target),93n);
    result.rotation={beforeEpoch:1,afterEpoch:2,nextKeyHash,registrationGas:nextRegistration.totalGas,
      steps:result.receipts.filter(row=>["key rotation request","key rotation possession","key activation"].includes(row.label)),
      executionBefore:{gas:firstExecution.gas,transactionHash:firstExecution.transactionHash},
      executionAfter:{gas:newExecution.gas,transactionHash:newExecution.transactionHash}};
    result.validation.push("actual protected execution and key rotation reuse both independently computed verdicts");

    const faultProof=await proof(next,short,"backup isolation",recovery);
    assert.equal(await recovery.verify(next.pk,short,faultProof[2],gas),true);
    const faultBlock=await rpc("evm_snapshot");
    await rpc("anvil_setCode",[verifier.target,"0x"]);
    await reject("normal policy holds when primary code is absent",()=>policy.verify(next.pk,short,faultProof[2],gas),
      policy.interface.getError("InvalidIdentity").selector);
    assert.equal(await recovery.verify(next.pk,short,faultProof[2],gas),true);
    await rpc("anvil_setCode",[independent.target,"0x"]);
    await reject("recovery policy holds when both verifiers are absent",()=>recovery.verify(next.pk,short,faultProof[2],gas),
      recovery.interface.getError("InvalidIdentity").selector);
    assert.equal(await rpc("evm_revert",[faultBlock]),true);
    result.validation.push("the archived independent verifier retains its separate recovery behavior");
    result.summary={officialPass:result.vectors.length,officialValid:qualified.length,rejectedCalls:result.rejections.length,
      registeredKeys:result.registrations.length,maxOfficialValidVerificationGas:String(
        qualified.reduce((max,row)=>BigInt(row.cachedVerificationGas)>max?BigInt(row.cachedVerificationGas):max,0n)),
      maxOfficialVerificationGas:String(result.vectors.reduce((max,row)=>BigInt(row.cachedVerificationGas)>max?
        BigInt(row.cachedVerificationGas):max,0n)),blockGasLimit:String(BigInt((await rpc("eth_getBlockByNumber",["latest",false])).gasLimit))};
    await writeFile(new URL("./RESULT.json",import.meta.url),JSON.stringify(result,null,2)+"\n");
    console.log(JSON.stringify(result.summary));
  });
} finally {
  await rm(runDir,{recursive:true,force:true});
}
