import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {ethers} from "../dex/node_modules/ethers/lib.esm/index.js";
import solc from "../dex/node_modules/solc/index.js";
import {seed} from "../lqc-flow-production-readiness-051-c/fixture.mjs";
import {seedFinancial} from "../lqc-flow-production-readiness-051-d/financial-fixture.mjs";
import {withPersistentChain} from "../lqc-flow-production-readiness-052-b/nodes.mjs";

const read=path=>readFile(new URL(path,import.meta.url),"utf8");
const load=async path=>JSON.parse(await read(path));
const build=await load("../lqc-flow-production-readiness-053-b/BUILD.json");
const sha256=bytes=>createHash("sha256").update(bytes).digest("hex");
const baseline=await read("../lqc-flow-production-readiness-045-d/OPENSSL-BASELINE.txt");
for (const name of ["/usr/bin/openssl","/usr/lib/x86_64-linux-gnu/libcrypto.so.3"]){
  const line=baseline.split("\n").find(row=>row.endsWith(name));
  assert.ok(line);
  assert.equal(sha256(await readFile(name)),line.split(/\s+/)[0]);
}
const sources={
  "KeyManagedAccount.sol":{content:await read("./KeyManagedAccount.sol")},
  "HybridSmartAccount.sol":{content:await read("./HybridSmartAccount.sol")},
  "QShieldAdapter.sol":{content:await read("../lqc-flow-production-readiness-053-b/QShieldAdapter.sol")}
};
const output=JSON.parse(solc.compile(JSON.stringify({language:"Solidity",sources,settings:build.settings})));
assert.deepEqual((output.errors??[]).filter(e=>e.severity==="error"),[]);
const artifacts={
  verifier:{abi:build.abi,bytecode:build.bytecode},
  adapter:output.contracts["QShieldAdapter.sol"].QShieldAdapter,
  account:output.contracts["KeyManagedAccount.sol"].KeyManagedAccount,
  asset:await load("../lqc-system-e2e-32-stage118-e-04/out/MockERC20.sol/MockERC20.json")
};
const half=(value,offset=0)=>{const b=ethers.getBytes(value);b[offset]^=1;return ethers.hexlify(b);};
const openssl=(...args)=>execFileSync("/usr/bin/openssl",args,{
  env:{LC_ALL:"C",OPENSSL_CONF:"/dev/null"},stdio:"pipe",timeout:10000
});
const folder=await mkdtemp(join(tmpdir(),"qshield-053e-"));
const evidence={steps:[],negative:[]};

try{
  const keys=[];
  for(let i=0;i<7;i++){
    const privatePath=join(folder,"pq-"+i+".pem");
    const publicPath=join(folder,"pq-"+i+"-public.pem");
    openssl("genpkey","-provider","default","-algorithm","ML-DSA-65","-out",privatePath);
    openssl("pkey","-in",privatePath,"-pubout","-out",publicPath);
    const der=openssl("pkey","-in",privatePath,"-pubout","-outform","DER");
    assert.equal(der.length,1974);
    assert.equal(der.subarray(0,22).toString("hex"),"308207b2300b0609608648016503040312038207a100");
    const publicKey=ethers.hexlify(der.subarray(22));
    keys.push({privatePath,publicPath,publicKey});
  }
  async function sign(key,digest){
    const path=join(folder,"digest"), proof=join(folder,"signature");
    const message=ethers.getBytes(digest);
    assert.equal(message.length,32);
    await writeFile(path,message,{mode:0o600});
    const signature=openssl("pkeyutl","-sign","-rawin","-inkey",key.privatePath,"-in",path);
    assert.equal(signature.length,3309);
    await writeFile(proof,signature,{mode:0o600});
    openssl("pkeyutl","-verify","-rawin","-pubin","-inkey",key.publicPath,"-in",path,"-sigfile",proof);
    return ethers.hexlify(signature);
  }
  await withPersistentChain(97n,join(folder,"destination"),destination=>
    withPersistentChain(31337n,join(folder,"source"),async source=>{
    const {provider,rpc}=destination;
    const executor=await provider.getSigner(0), ordinary=await provider.getSigner(1), outsider=await provider.getSigner(2);
    const owner=ethers.Wallet.createRandom(), recoveryOwner=ethers.Wallet.createRandom();
    const executorAddress=await executor.getAddress();
    const ordinaryAddress=await ordinary.getAddress();
    const outsiderAddress=await outsider.getAddress();
    const fixture=await seed(destination,source,ordinaryAddress.toLowerCase());
    const {router,spot,route}=await seedFinancial(destination,fixture);
    const core=fixture.core;
    const token=new ethers.Contract(spot.tokenIn,artifacts.asset.abi,executor);
    const outputToken=new ethers.Contract(spot.tokenOut,artifacts.asset.abi,executor);
    const gas={gasLimit:30000000};
    const mint=ethers.parseEther;
    const keyHash=key=>ethers.keccak256(key.publicKey);
    const now=async()=>BigInt((await rpc("eth_getBlockByNumber",["latest",false])).timestamp);
    const mine=async tx=>(await tx).wait();
    async function deploy(a,args=[]){
      const bytecode=typeof a.bytecode==="string"?a.bytecode:(a.evm?.bytecode.object??a.bytecode.object);
      return (await new ethers.ContractFactory(a.abi,bytecode.startsWith("0x")?bytecode:"0x"+bytecode,executor).deploy(...args)).waitForDeployment();
    }
    const verifier=await deploy(artifacts.verifier);
    assert.equal(ethers.keccak256(await provider.getCode(verifier.target)),build.runtimeHash);
    const adapter=await deploy(artifacts.adapter,[verifier.target,build.runtimeHash]);
    const adapterHash=ethers.keccak256(await provider.getCode(adapter.target));
    const account=await deploy(artifacts.account,[owner.address,token.target,adapter.target,adapterHash,
      keys[0].publicKey,keys.slice(3,6).map(keyHash),60n,router.target,core.target,fixture.market]);
    await mine(token.mint(account.target,mint("10")));
    await mine(token.mint(ordinaryAddress,mint("2")));
    await mine(token.connect(ordinary).approve(router.target,mint("1")));
    const maxGasPrice=ethers.parseUnits("20","gwei");

    async function snapshot(){
      return {
        owner:await account.owner(),key:await account.publicKeyHash(),nonce:String(await account.nonce()),epoch:String(await account.epoch()),
        pending:Array.from(await account.pending(),String),
        token:String(await token.balanceOf(account.target)),out:String(await outputToken.balanceOf(account.target)),
        collateral:String(await core.collateralOf(fixture.market,account.target)),
        routerAllowance:String(await token.allowance(account.target,router.target)),
        lendingAllowance:String(await token.allowance(account.target,core.target))
      };
    }
    async function reject(name,fn){
      const before=await snapshot();
      await assert.rejects(fn);
      assert.deepEqual(await snapshot(),before);
      evidence.negative.push(name);
    }
    async function record(name,promise){
      const receipt=await mine(promise);
      assert.equal(receipt.status,1);
      assert.ok(receipt.gasUsed<30000000n);
      evidence.steps.push({name,gas:String(receipt.gasUsed),hash:receipt.hash});
      return receipt;
    }
    const authorization=async callsHash=>({callsHash,executor:executorAddress,nonce:await account.nonce(),
      epoch:await account.epoch(),deadline:await now()+100n,maxGasPrice});
    async function signed(calls,signer,key){
      const auth=await authorization(await account.callsHash(calls));
      const digest=await account.executionDigest(auth);
      return [calls,auth,signer.signingKey.sign(digest).serialized,key.publicKey,await sign(key,digest)];
    }
    async function vote(key,next,nextOwner,deadline,index){
      const id=await account.recoveryDigest(keyHash(next),nextOwner,deadline);
      const n=await account.guardianNonces(index);
      return [keyHash(next),nextOwner,deadline,index,n,key.publicKey,
        await sign(key,await account.recoveryVoteDigest(id,index,n))];
    }
    async function possession(id,nextOwner,key){
      const digest=await account.possessionDigest(id);
      return account.provePossession(id,nextOwner.signingKey.sign(digest).serialized,key.publicKey,await sign(key,digest),gas);
    }
    const deadline=await now()+300n;
    const first=await vote(keys[3],keys[6],recoveryOwner.address,deadline,0);
    await record("first competing guardian vote",account.voteRecovery(...first,gas));
    assert.equal((await account.pending()).id,ethers.ZeroHash);
    const replacement=await vote(keys[3],keys[2],recoveryOwner.address,deadline,0);
    await record("same guardian updates only its own vote",account.voteRecovery(...replacement,gas));
    await reject("replayed earlier guardian vote",()=>account.voteRecovery.staticCall(...first,gas));
    const duplicate=await vote(keys[3],keys[2],recoveryOwner.address,deadline,0);
    await reject("same guardian cannot count twice with fresh nonce",()=>account.voteRecovery.staticCall(...duplicate,gas));
    assert.equal((await account.pending()).id,ethers.ZeroHash);

    const window=await now()+75n;
    const swapArgs=[spot.dexId,spot.tokenIn,spot.tokenOut,mint("1"),mint("0.9"),account.target,window,route];
    const swap=[{to:router.target,value:0n,data:router.interface.encodeFunctionData("swapExactInput",swapArgs)}];
    const swapProof=await signed(swap,owner,keys[0]);
    const beforeSwap=await snapshot();
    await reject("direct token transferFrom",()=>token.connect(outsider).transferFrom.staticCall(account.target,outsiderAddress,mint("1")));
    await reject("direct router cannot spend protective balance",()=>router.connect(outsider).swapExactInput.staticCall(...swapArgs));
    await reject("delegated executor differs from signed executor",()=>account.connect(outsider).execute.staticCall(...swapProof,gas));
    await reject("protected Spot with ECDSA alone",()=>account.execute.staticCall(...swapProof.slice(0,4),"0x",gas));
    const legacy=new ethers.Interface(["function execute((address,uint256,bytes)[],(bytes32,address,uint256,uint256,uint256,uint256),bytes)"]);
    const auth=swapProof[1];
    await reject("legacy single-signature execute ABI",()=>provider.call({to:account.target,data:legacy.encodeFunctionData(
      "execute",[[[swap[0].to,0n,swap[0].data]],[auth.callsHash,auth.executor,auth.nonce,auth.epoch,auth.deadline,auth.maxGasPrice],swapProof[2]])}));
    assert.equal(await account.isValidSignature(await account.executionDigest(auth),swapProof[2]),"0xffffffff");
    const bad=await account.execute(...swapProof.slice(0,4),half(swapProof[4]),gas);
    await assert.rejects(()=>bad.wait());
    const badReceipt=await provider.getTransactionReceipt(bad.hash);
    assert.equal(badReceipt.status,0);
    assert.deepEqual(await snapshot(),beforeSwap);
    evidence.negative.push({name:"damaged ML-DSA swap",hash:bad.hash,gas:String(badReceipt.gasUsed)});
    await record("hybrid Spot while lone recovery vote exists",account.execute(...swapProof,gas));
    const afterSwap=await snapshot();
    assert.equal(BigInt(beforeSwap.token)-BigInt(afterSwap.token),mint("1"));
    assert.ok(BigInt(afterSwap.out)-BigInt(beforeSwap.out)>=mint("0.9"));
    assert.equal(afterSwap.routerAllowance,"0");

    const ordinaryArgs=[...swapArgs];
    ordinaryArgs[5]=ordinaryAddress;
    const ordinaryBefore=await snapshot();
    await record("ordinary EOA uses existing Router with its own funds",router.connect(ordinary).swapExactInput(...ordinaryArgs));
    assert.deepEqual(await snapshot(),ordinaryBefore);

    const deposit=[{to:core.target,value:0n,data:core.interface.encodeFunctionData("depositCollateral",[fixture.market,mint("2")])}];
    const depositProof=await signed(deposit,owner,keys[0]);
    await reject("direct lending withdrawal has no protected position",()=>core.connect(outsider)
      .withdrawCollateral.staticCall(fixture.market,mint("1"),outsiderAddress));
    await reject("protected lending with ECDSA alone",()=>account.execute.staticCall(...depositProof.slice(0,4),"0x",gas));
    await record("hybrid Lending collateral deposit",account.execute(...depositProof,gas));
    const afterDeposit=await snapshot();
    assert.equal(BigInt(afterSwap.token)-BigInt(afterDeposit.token),mint("2"));
    assert.equal(BigInt(afterDeposit.collateral),mint("2"));
    assert.equal(afterDeposit.lendingAllowance,"0");
    await reject("Router cannot pull an allowance after execution",()=>token.connect(outsider)
      .transferFrom.staticCall(account.target,outsiderAddress,1n));

    const rotate=await authorization(keyHash(keys[1]));
    const rotationId=await account.rotationDigest(rotate);
    await record("normal rotation starts despite lone guardian votes",account.startRotation(
      keyHash(keys[1]),rotate,owner.signingKey.sign(rotationId).serialized,keys[0].publicKey,await sign(keys[0],rotationId),gas));
    assert.equal((await account.pending()).id,rotationId);
    await record("ordinary rotation possession",possession(rotationId,owner,keys[1]));
    await record("ordinary rotation activates",account.activate(rotationId,gas));
    assert.equal(await account.epoch(),2n);

    const recoveryDeadline=await now()+300n;
    const next=keys[2];
    const conflict=await vote(keys[3],keys[6],recoveryOwner.address,recoveryDeadline,0);
    await record("outlying guardian votes for unrelated request",account.voteRecovery(...conflict,gas));
    const one=await vote(keys[4],next,recoveryOwner.address,recoveryDeadline,1);
    const two=await vote(keys[5],next,recoveryOwner.address,recoveryDeadline,2);
    const recoveryId=await account.recoveryDigest(keyHash(next),recoveryOwner.address,recoveryDeadline);
    await record("first honest vote bypasses outlying vote",account.voteRecovery(...one,gas));
    assert.equal((await account.pending()).id,ethers.ZeroHash);
    await record("independent quorum admits recovery",account.voteRecovery(...two,gas));
    const held=await account.pending();
    assert.equal(held.id,recoveryId);
    assert.equal(held.approvals,6n);
    assert.equal(await account.epoch(),2n);
    const later=await vote(keys[3],next,recoveryOwner.address,recoveryDeadline,0);
    await reject("new vote cannot reset quorum timelock",()=>account.voteRecovery.staticCall(...later,gas));
    assert.equal((await account.pending()).activateAfter,held.activateAfter);
    await reject("unauthorized early cancellation",()=>account.connect(outsider).clearExpired.staticCall(gas));
    await reject("quorum alone cannot activate",()=>account.activate.staticCall(recoveryId,gas));
    await record("recovery key possession",possession(recoveryId,recoveryOwner,next));
    await reject("delay cannot be skipped",()=>account.activate.staticCall(recoveryId,gas));
    await rpc("evm_setNextBlockTimestamp",[Number(held.activateAfter)]);
    await rpc("evm_mine");
    await record("activate recovered pair",account.activate(recoveryId,gas));
    await reject("old recovery request replay",()=>account.voteRecovery.staticCall(...two,gas));
    assert.equal(await account.owner(),recoveryOwner.address);
    const settled=await snapshot();
    assert.equal(settled.collateral,afterDeposit.collateral);
    assert.equal(settled.token,afterDeposit.token);
    evidence.finalState=settled;
    evidence.recovery={request:recoveryId,threshold:2,delaySeconds:60,quorumBitmap:String(held.approvals),
      activateAfter:String(held.activateAfter)};
    evidence.contracts={};
    for(const [name,contract] of Object.entries({account,verifier,adapter,router,core})){
      const code=await provider.getCode(contract.target);
      evidence.contracts[name]={address:contract.target,bytes:ethers.dataLength(code),runtimeHash:ethers.keccak256(code)};
    }
    await writeFile(new URL("./RESULT.json",import.meta.url),JSON.stringify(evidence,null,2)+"\n");
    console.log("PASS",evidence.steps.length,"transactions;",evidence.negative.length,"blocked paths");
  }));
}finally{await rm(folder,{recursive:true,force:true});}
