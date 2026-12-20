import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {ethers} from "../dex/node_modules/ethers/lib.esm/index.js";
import {compiled,compiler,verifierArtifact,safeL2,safeProxy,safeL2Hash,safeProxyHash,read,load} from "./build.mjs";
import {withChain} from "./local-chain.mjs";
import {inspectMigration} from "./preflight.mjs";

const treasuryBaseline=await load("../dex/deployments/treasury-safe-bsc-testnet-97.json");
assert.deepEqual([treasuryBaseline.threshold,treasuryBaseline.owners.length],[3,5]);
const openssl=(...args)=>execFileSync("/usr/bin/openssl",args,{
  env:{LC_ALL:"C",OPENSSL_CONF:"/dev/null"},stdio:"pipe",timeout:10000
});
const opensslBaseline=await read("../lqc-flow-production-readiness-045-d/OPENSSL-BASELINE.txt");
for(const name of ["/usr/bin/openssl","/usr/lib/x86_64-linux-gnu/libcrypto.so.3"]){
  assert.equal(createHash("sha256").update(await readFile(name)).digest("hex"),
    opensslBaseline.split("\n").find(line=>line.endsWith(name))?.split(/\s+/)[0]);
}
const dir=await mkdtemp(join(tmpdir(),"qshield-053p-"));
const result={receipts:[],rejected:[],passed:[],contracts:{},chains:[97],compiler,scope:"LOCAL_ANVIL_053_P_INDEPENDENT_VERIFIER",productionReadiness:"HOLD"};
const amount=ethers.parseEther;
const gas={gasLimit:30_000_000};
const mine=async tx=>(await tx).wait();
const issueProof=async (key,digest)=>{
  const path=join(dir,"digest");
  await writeFile(path,ethers.getBytes(digest),{mode:0o600});
  return ethers.hexlify(openssl("pkeyutl","-sign","-rawin","-inkey",key.path,"-in",path));
};
function createKey(i){
  const path=join(dir,"ml-dsa-"+i);
  openssl("genpkey","-provider","default","-algorithm","ML-DSA-65","-out",path);
  const der=openssl("pkey","-in",path,"-pubout","-outform","DER");
  assert.equal(der.length,1974);
  assert.equal(der.subarray(0,22).toString("hex"),"308207b2300b0609608648016503040312038207a100");
  return {path,publicKey:ethers.hexlify(der.subarray(22)),wallet:ethers.Wallet.createRandom()};
}
const reject=async(label,run,reason)=>{
  await assert.rejects(run,error=>{
    assert.equal(error.code,"CALL_EXCEPTION");
    if(reason) assert.ok(error.data?.startsWith(reason)||error.reason===reason, label);
    result.rejected.push({label,revertData:error.data??null,reason:error.reason??null});
    return true;
  });
};
const call=(target,method,args)=>({target:target.target,data:target.interface.encodeFunctionData(method,args)});
const permissions=(target,methods)=>methods.map(method=>({target:target.target,selector:target.interface.getFunction(method).selector}));

try{
  await withChain(97n,async({rpc,provider})=>{
    const admin=await provider.getSigner(0), recipient=await provider.getSigner(4);
    const now=async()=>BigInt((await rpc("eth_getBlockByNumber",["latest",false])).timestamp);
    const tick=async time=>{if(time<=await now())return;await rpc("evm_setNextBlockTimestamp",[Number(time)]);await rpc("evm_mine");};
    const hash=async target=>ethers.keccak256(await provider.getCode(target.target));
    async function deploy(name,args=[],artifact){
      artifact??=compiled[name]??await load("../lqc-system-e2e-32-stage118-e-04/out/"+name+".sol/"+name+".json");
      const code=artifact.evm?.bytecode.object??artifact.bytecode.object??artifact.bytecode;
      return (await new ethers.ContractFactory(artifact.abi,code.startsWith("0x")?code:"0x"+code,admin).deploy(...args)).waitForDeployment();
    }
    async function record(label,tx){
      const receipt=await mine(tx);
      assert.equal(receipt.status,1);
      assert.ok(receipt.gasUsed<=BigInt(gas.gasLimit));
      result.receipts.push({label,hash:receipt.hash,blockHash:receipt.blockHash,status:receipt.status,gas:String(receipt.gasUsed)});
      return receipt;
    }
    result.policies={primaryThreshold:"3/5",backupThreshold:"3/5",primaryDelaySeconds:15,backupDelaySeconds:60};
    const singleton=await deploy("SafeL2",[],safeL2);
    const safeArtifacts=[...safeL2.abi,"function masterCopy() view returns(address)"];
    const zeros=[ethers.ZeroAddress,"0x",ethers.ZeroAddress,ethers.ZeroAddress,0,ethers.ZeroAddress];
    async function deploySafe(keys,threshold) {
      const proxy=await deploy("SafeProxy",[singleton.target],safeProxy);
      const safe=new ethers.Contract(proxy.target,safeArtifacts,admin);
      await mine(safe.setup(keys.map(key=>key.wallet.address),threshold,...zeros));
      assert.equal(await safe.VERSION(),"1.4.1");
      assert.equal(await safe.masterCopy(),singleton.target);
      assert.equal(await hash(safe),safeProxyHash);
      assert.equal(await safe.getThreshold(),BigInt(threshold));
      assert.deepEqual(Array.from(await safe.getOwners()),keys.map(key=>key.wallet.address));
      return safe;
    }
    assert.equal(await hash(singleton),safeL2Hash);
    const countFor=safe=>safe.getThreshold().then(Number);
    async function safeRequest(safe,keys,target,method,args,options={}){
      const {
        count=await countFor(safe), operation=0, nonce=await safe.nonce()
      }=options;
      const data=target.interface.encodeFunctionData(method,args);
      const fields=[target.target,0,data,operation,0,0,0,ethers.ZeroAddress,ethers.ZeroAddress];
      const digest=await safe.getTransactionHash(...fields,nonce);
      const signatures=keys.slice(0,count).sort((a,b)=>a.wallet.address.toLowerCase().localeCompare(b.wallet.address.toLowerCase()))
        .map(key=>key.wallet.signingKey.sign(digest).serialized);
      return [...fields,ethers.concat(signatures),gas];
    }
    const run=async(safe,keys,target,method,args,options)=>
      safe.execTransaction(...await safeRequest(safe,keys,target,method,args,options));
    const simulate=async(safe,keys,target,method,args,options)=>
      safe.execTransaction.staticCall(...await safeRequest(safe,keys,target,method,args,options));
    async function prepare(label,safe,keys,gate,actions) {
      const notBefore=await now()+await gate.minimumDelay()+15n,deadline=notBefore+240n,safeNonce=await safe.nonce()+1n;
      const params=[actions,notBefore,deadline,safeNonce];
      const operation=await gate.operation(...params);
      const nativeHash=await gate.safeExecutionHash(...params);
      const request=await safeRequest(safe,keys,gate,"execute",params,{nonce:safeNonce});
      assert.equal(nativeHash,await safe.getTransactionHash(...request.slice(0,9),safeNonce));
      assert.notEqual(nativeHash,await safe.getTransactionHash(...request.slice(0,9),safeNonce+1n));
      assert.notEqual(operation,await gate.operation(actions,notBefore,deadline,safeNonce+1n));
      await record(label+" queue",run(safe,keys,gate,"queue",params));
      assert.equal(await gate.pendingOperation(),operation);
      result.policies[label]={operation,nativeHash,safeNonce:String(safeNonce),notBefore:String(notBefore),deadline:String(deadline)};
      return {label,safe,keys,gate,params,operation,nativeHash,deadline,notBefore,safeNonce};
    }
    async function vote(bundle,key){
      const auth={callsHash:bundle.operation,executor:admin.address,nonce:await key.account.nonce(),epoch:await key.account.epoch(),
        deadline:bundle.deadline,maxGasPrice:ethers.parseUnits("20","gwei")};
      const digest=await key.account.voteDigest(bundle.gate.target,bundle.operation,auth);
      const signature=await issueProof(key,digest);
      const bound=await key.account.verifier();
      const policy=bound===primaryPolicy.target?primaryPolicy:backupPolicy;
      await record(bundle.label+" independent witness",policy.recordIndependent(key.publicKey,digest,signature,gas));
      const approval=await record(bundle.label+" hybrid vote",key.account.approveManagement(bundle.gate.target,bundle.operation,auth,
        key.wallet.signingKey.sign(digest).serialized,key.publicKey,signature,gas));
      result.approvals??=[];
      result.approvals.push({transaction:approval.hash,approvalDigest:digest,operation:bundle.operation,keyEpoch:String(auth.epoch)});
    }
    const checkExec=(bundle,options,params=bundle.params)=>simulate(bundle.safe,bundle.keys,bundle.gate,"execute",params,options);
    const execute=bundle=>run(bundle.safe,bundle.keys,bundle.gate,"execute",bundle.params);
    const token=await deploy("MockERC20",["Isolated custody asset","CUST"]);
    const auxiliary=await deploy("MockERC20",["Unused account dependency","AUX"]);
    const inert=[token.target,auxiliary.target,ethers.id("unused market"),[token.target,auxiliary.target,auxiliary.target,1n]];
    const mkCommittee=async(policy,index)=>{
      const policyHash=await hash(policy);
      const keys=Array.from({length:5},(_,i)=>createKey(index+i));
      for(const key of keys)
        key.account=await deploy("GovernanceAccount",[key.wallet.address,token.target,policy.target,policyHash,key.publicKey,...inert]);
      return keys;
    };
    const primaryVerifier=await deploy("MLDSA65",[],verifierArtifact);
    const backupVerifier=await deploy("IndependentMlDsa65");
    const independentTemplateHash=ethers.keccak256("0x"+compiled.IndependentMlDsa65.evm.deployedBytecode.object);
    const pair=[primaryVerifier.target,verifierArtifact.runtimeHash,backupVerifier.target,independentTemplateHash];
    const primaryPolicy=await deploy("DualMlDsaPolicy",[...pair,false]);
    const backupPolicy=await deploy("DualMlDsaPolicy",[...pair,true]);
    await reject("same verifier bytecode cannot be registered as the backup",()=>deploy("DualMlDsaPolicy",
      [primaryVerifier.target,verifierArtifact.runtimeHash,primaryVerifier.target,verifierArtifact.runtimeHash,true]));
    assert.equal(await hash(primaryVerifier),verifierArtifact.runtimeHash);
    assert.equal(await hash(backupVerifier),independentTemplateHash);
    assert.notEqual(independentTemplateHash,verifierArtifact.runtimeHash);
    const primaryKeys=await mkCommittee(primaryPolicy,"primary-");
    const backupKeys=await mkCommittee(backupPolicy,"backup-");
    async function vectors(){
      const base="../lqc-flow-production-readiness-045-d1/";
      const evidence=await read(base+"SHA256SUMS");
      for(const file of ["prompt.json","expectedResults.json"]){
        const bytes=await read(base+"evidence/"+file);
        assert.equal(createHash("sha256").update(bytes).digest("hex"),
          evidence.split("\n").find(row=>row.endsWith("/"+file)||row.endsWith(" "+file))?.split(/\s+/)[0]);
      }
      const prompt=await load(base+"evidence/prompt.json"),expected=await load(base+"evidence/expectedResults.json");
      const group=prompt.testGroups.find(group=>group.parameterSet==="ML-DSA-65"&&group.signatureInterface==="external"&&group.preHash==="pure");
      const opensslResults=new Set((await read(base+"VECTOR-RESULT.txt")).split("\n"));
      const answers=new Map(expected.testGroups.find(row=>row.tgId===group.tgId).tests.map(row=>[row.tcId,row.testPassed]));
      const meter=await deploy("VerifierMeter");
      const rows=[];
      for(const row of group.tests){
        const expect=answers.get(row.tcId);
        const args=[row.pk,row.message,row.signature,row.context].map(hex=>"0x"+hex);
        const [actual,used]=await meter.measure(backupVerifier.target,...args,gas);
        assert.equal(actual,expect);
        assert.ok(opensslResults.has(`ML-DSA-65 tg=${group.tgId} tc=${row.tcId} expected=${expect?"True":"False"} PASS`));
        rows.push({id:row.tcId,expected:expect,actual,verificationGas:String(used),priorOpenSSL:"PASS"});
      }
      result.vectorEvidence={group:group.tgId,format:"ACVP pure external ML-DSA-65",rows};
    }
    await vectors();

    const testKey=primaryKeys[0],message=ethers.id("053-P independent-verifier health proof");
    const signature=await issueProof(testKey,message);
    const proof=[testKey.publicKey,message,signature];
    await reject("dual verifier requires a bound independent verdict",()=>primaryPolicy.verify(...proof),
      primaryPolicy.interface.getError("WitnessRequired").selector);
    await record("independent test proof witness",primaryPolicy.recordIndependent(...proof,gas));
    assert.equal(await primaryPolicy.verify(...proof,gas),true);
    const fixture=await deploy("RejectingVerifierFixture");
    const disagreement=await deploy("DualMlDsaPolicy",[primaryVerifier.target,verifierArtifact.runtimeHash,fixture.target,await hash(fixture),false]);
    await record("negative disagreement fixture witness",disagreement.recordIndependent(...proof,gas));
    await reject("same approval rejected when verifiers disagree",()=>disagreement.verify(...proof,gas),
      disagreement.interface.getError("VerifierDisagreement").selector);
    result.passed.push("official vectors match archived OpenSSL and conflicting verdict cannot authorize an approval");
    const safe=await deploySafe(primaryKeys,treasuryBaseline.threshold);
    const backupSafe=await deploySafe(backupKeys,treasuryBaseline.threshold);
    const creditor=await provider.getSigner(1), spender=await provider.getSigner(2);
    await mine(token.mint(safe.target,amount("100")));
    await record("legacy allowance fixture",run(safe,primaryKeys,token,"approve",[spender.address,amount("7")]));

    const startNonce=await admin.getNonce("pending");
    const predicted=offset=>ethers.getCreateAddress({from:admin.address,nonce:startNonce+offset});
    const vault=await deploy("SafeMigrationVault",[token.target,safe.target,predicted(3),predicted(4),predicted(1),
      predicted(2),primaryPolicy.target,backupPolicy.target,creditor.address,amount("100"),amount("40"),
      [spender.address,admin.address]]);
    const primary=await deploy("VerifierBoundGate",[safe.target,3,15,primaryKeys.map(key=>key.account.target),
      permissions(vault,["authorizeMigration","spend","payClaim"]),predicted(3),primaryPolicy.target]);
    const backup=await deploy("VerifierBoundGate",[backupSafe.target,3,60,backupKeys.map(key=>key.account.target),
      permissions(vault,["activateBackup","spend","payClaim"]),predicted(4),backupPolicy.target]);
    await reject("a gate cannot register approval accounts bound to the other policy",()=>deploy("VerifierBoundGate",
      [backupSafe.target,3,60,backupKeys.map(key=>key.account.target),permissions(vault,["activateBackup"]),predicted(4),primaryPolicy.target]));
    const guardArgs=[singleton.target,safeProxyHash,safeL2Hash];
    const primaryGuard=await deploy("SafeCustodyGuard",[safe.target,primary.target,...guardArgs,vault.target]);
    const backupGuard=await deploy("SafeLockGuard",[backupSafe.target,backup.target,...guardArgs]);
    for(const [offset,contract] of [vault,primary,backup,primaryGuard,backupGuard].entries())
      assert.equal(contract.target,predicted(offset));
    for(const [name,contract] of Object.entries({singleton,safe,backupSafe,vault,primary,backup,primaryGuard,backupGuard,
      primaryPolicy,backupPolicy,primaryVerifier,backupVerifier,token})){
      const code=await provider.getCode(contract.target);
      result.contracts[name]={localAddress:contract.target,runtimeBytes:ethers.dataLength(code),runtimeKeccak256:ethers.keccak256(code)};
    }
    assert.equal(await safe.getThreshold(),3n);
    assert.equal(await backupSafe.getThreshold(),3n);
    assert.equal(await vault.primaryAvailable(),false);
    assert.equal(await vault.backupAvailable(),false);
    await record("register backup Safe guard",run(backupSafe,backupKeys,backupSafe,"setGuard",[backupGuard.target]));
    assert.equal(await vault.backupAvailable(),true);
    const snapshot=async()=>({
      source:String(await token.balanceOf(safe.target)),custody:String(await token.balanceOf(vault.target)),
      liability:String(await vault.liability()),creditor:String(await token.balanceOf(creditor.address)),
      recipient:String(await token.balanceOf(recipient.address)),supply:String(await token.totalSupply()),
      sourceAllowance:String(await token.allowance(safe.target,spender.address)),vaultAllowance:String(await token.allowance(vault.target,spender.address)),
      sourceAdminAllowance:String(await token.allowance(safe.target,admin.address)),vaultAdminAllowance:String(await token.allowance(vault.target,admin.address)),
      creditorAddress:await vault.creditor(),migrated:await vault.migrated(),recovered:await vault.recovered(),
      safeOwners:Array.from(await safe.getOwners()),safeThreshold:String(await safe.getThreshold())
    });
    result.reconciliation={beforeRevocation:await snapshot()};
    const dirty=vault.interface.getError("AllowanceOutstanding").selector;
    await reject("dirty inventory",()=>vault.checkInventory(),dirty);
    await reject("guard activation while legacy allowance is open",
      ()=>simulate(safe,primaryKeys,safe,"setGuard",[primaryGuard.target]),"GS013");
    assert.equal(await vault.primaryAvailable(),false);
    await record("revoke legacy allowance",run(safe,primaryKeys,token,"approve",[spender.address,0]));
    await vault.checkInventory();
    const header=await rpc("eth_getBlockByNumber",["latest",false]);
    const blockHash=header.hash;
    const owners=Array.from(await safe.getOwners());
    const plan={mode:"LEGACY_FUNDED",chainId:97,safe:safe.target,vault:vault.target,asset:token.target,creditor:creditor.address,
      claimId:"local-obligation-053p",amount:String(amount("100")),liability:String(amount("40")),
      proxyHash:safeProxyHash,singletonHash:safeL2Hash,ownerSetHash:ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["address[]"],[owners])),
      primaryVerifierHash:pair[1],independentVerifierHash:pair[3],spenders:[spender.address,admin.address]};
    const slot=async name=>ethers.AbiCoder.defaultAbiCoder().decode(["address"],await safe.getStorageAt(BigInt(ethers.id(name)),1))[0];
    const slots=await safe.getModulesPaginated("0x0000000000000000000000000000000000000001",1);
    const captured={environment:"LOCAL_ANVIL",chainId:97,blockHash,blockHeight:Number(BigInt(header.number)),
      safe:{blockHash,address:safe.target,proxyHash:await hash(safe),singletonHash:await hash(singleton),
        ownerSetHash:await primary.safeOwnersHash(),guard:await slot("guard_manager.guard.address"),
        fallbackHandler:await slot("fallback_manager.handler.address"),threshold:Number(await safe.getThreshold()),
        ownerCount:owners.length,modules:Array.from(slots[0])},
      backup:{blockHash,ready:await vault.backupAvailable(),primaryVerifierHash:await hash(primaryVerifier),
        independentVerifierHash:await hash(backupVerifier)},
      inventory:{blockHash,vault:vault.target,asset:token.target,sourceBalance:String(await token.balanceOf(safe.target)),
        vaultBalance:String(await token.balanceOf(vault.target))},
      allowances:{blockHash,complete:true,rows:await Promise.all(plan.spenders.map(async spender=>({spender,blockHash,
        source:String(await token.allowance(safe.target,spender)),vault:String(await token.allowance(vault.target,spender))})))},
      obligations:{blockHash,complete:true,items:[{blockHash,id:plan.claimId,asset:token.target,creditor:await vault.creditor(),
        amount:String(await vault.liability())}]}};
    const preflight=inspectMigration(plan,captured);
    assert.equal(preflight.status,"READY_FOR_LOCAL_GUARD_INSTALL_REHEARSAL");
    const cases=[];
    for(const [label,mutate,reason] of [
      ["already guarded",x=>{x.safe.guard=backupGuard.target;},"EXISTING_GUARD_OR_EXTENSION_HOLD"],
      ["allowance inventory gap",x=>{x.allowances.rows.pop();},"ALLOWANCE_SCOPE_INCOMPLETE"],
      ["nonzero allowance",x=>{x.allowances.rows[0].source="1";},"ALLOWANCE_OUTSTANDING_OR_UNKNOWN"],
      ["insufficient liability record",x=>{x.obligations.items[0].amount="1";},"OBLIGATION_SCOPE_OR_BALANCE_MISMATCH"],
      ["different block",x=>{x.inventory.blockHash=ethers.ZeroHash;},"MIXED_OR_MISSING_BLOCK_EVIDENCE"],
      ["same verifier runtime",x=>{x.backup.independentVerifierHash=pair[1];},"BACKUP_IDENTITY_OR_READINESS_MISMATCH"]
    ]){
      const modified=structuredClone(captured);
      mutate(modified);
      const result=inspectMigration(plan,modified);
      assert.equal(result.status,"HOLD");
      assert.ok(result.issues.includes(reason));
      cases.push({label,...result});
    }
    assert.equal((await rpc("eth_getBlockByNumber",["latest",false])).hash,blockHash);
    result.preflight={plan,captured,result:preflight,cases};
    const emptyBranch=await rpc("evm_snapshot");
    await mine(token.burnFixture(safe.target,amount("100")));
    assert.equal(await token.balanceOf(safe.target),0n);
    const emptyHeader=await rpc("eth_getBlockByNumber",["latest",false]);
    const emptyEvidence=structuredClone(captured);
    emptyEvidence.blockHeight=Number(BigInt(emptyHeader.number));
    for(const entry of [emptyEvidence,emptyEvidence.inventory,emptyEvidence.backup,emptyEvidence.safe,
      emptyEvidence.allowances,emptyEvidence.obligations,...emptyEvidence.allowances.rows,...emptyEvidence.obligations.items])
      entry.blockHash=emptyHeader.hash;
    emptyEvidence.inventory.sourceBalance="0";
    const emptyPreflight=inspectMigration({...plan,mode:"NEW_EMPTY"},emptyEvidence);
    assert.equal(emptyPreflight.status,"READY_FOR_LOCAL_GUARD_INSTALL_REHEARSAL");
    const install=await mine(run(safe,primaryKeys,safe,"setGuard",[primaryGuard.target]));
    assert.equal(install.status,1);
    assert.equal(await vault.primaryAvailable(),true);
    await reject("empty new Safe cannot authorize the planned full-balance transfer",()=>vault.checkInventory(),
      vault.interface.getError("InvalidMigration").selector);
    const funded=await mine(token.mint(safe.target,amount("100")));
    await vault.checkInventory();
    result.preflight.newSafeRehearsal={status:"PASS",emptyPreflight,guardInstall:install.hash,firstFunding:funded.hash,
      note:"Separate local snapshot branch; rolled back before legacy-funded execution."};
    assert.equal(await rpc("evm_revert",[emptyBranch]),true);
    await record("install one-transfer custody guard",run(safe,primaryKeys,safe,"setGuard",[primaryGuard.target]));
    const before=await snapshot();
    assert.equal(before.source,amount("100").toString());
    assert.equal(before.sourceAllowance,"0");
    assert.equal(before.liability,amount("40").toString());
    assert.deepEqual(before.safeOwners,result.reconciliation.beforeRevocation.safeOwners);
    assert.equal(await vault.primaryAvailable(),true);
    result.reconciliation.lockedBeforeMigration=before;
    const invalid=vault.interface.getError("InvalidMigration").selector;
    const guardDenied=primaryGuard.interface.getError("DisallowedTransaction").selector;
    const unauthorized=vault.interface.getError("Unauthorized").selector;
    await reject("no direct migration without hybrid permit",
      ()=>simulate(safe,primaryKeys,token,"transfer",[vault.target,amount("100")]),invalid);
    await reject("no direct token approval after activation",
      ()=>simulate(safe,primaryKeys,token,"approve",[spender.address,1]),invalid);
    await reject("direct spender remains unauthorized",()=>token.connect(spender).transferFrom.staticCall(safe.target,spender.address,1));
    await reject("no unilateral asset release",()=>vault.spend.staticCall(recipient.address,1),unauthorized);
    await reject("no single-signature protection removal",()=>simulate(safe,primaryKeys,safe,"setGuard",
      [ethers.ZeroAddress],{count:1}),"GS020");
    await reject("no protection removal even with native quorum",()=>simulate(safe,primaryKeys,safe,"setGuard",
      [ethers.ZeroAddress]),guardDenied);
    result.passed.push("pre-existing Safe holdings, known allowance revocation and install-time inventory gate");

    const authorizeBy=await now()+280n;
    const migration=await prepare("migration",safe,primaryKeys,primary,
      [call(vault,"authorizeMigration",[authorizeBy])]);
    await vote(migration,primaryKeys[0]);
    await vote(migration,primaryKeys[1]);
    await tick(migration.notBefore);
    await reject("native Safe quorum with only two hybrid approvals",()=>checkExec(migration),"GS013");
    await vote(migration,primaryKeys[2]);
    await record("authorize exact custody migration",execute(migration));
    const permit=await safeRequest(safe,primaryKeys,token,"transfer",[vault.target,amount("100")]);
    assert.equal(await vault.migrationHash(),await safe.getTransactionHash(...permit.slice(0,9),await safe.nonce()));
    await reject("no substituted destination",()=>simulate(safe,primaryKeys,token,"transfer",
      [recipient.address,amount("100")]),invalid);
    await reject("no substituted amount",()=>simulate(safe,primaryKeys,token,"transfer",[vault.target,amount("99")]),invalid);
    await reject("no migration with insufficient Safe signatures",()=>simulate(safe,primaryKeys,token,"transfer",
      [vault.target,amount("100")],{count:2}),"GS020");
    assert.deepEqual(await snapshot(),before);

    const primaryRuntime=await provider.getCode(primaryVerifier.target);
    const independentRuntime=await provider.getCode(backupVerifier.target);
    for(const [label,contract,code] of [
      ["primary absent",primaryVerifier,"0x"],["independent absent",backupVerifier,"0x"],
      ["primary replaced",primaryVerifier,independentRuntime],["independent replaced",backupVerifier,primaryRuntime]
    ]){
      const id=await rpc("evm_snapshot");
      await rpc("anvil_setCode",[contract.target,code]);
      assert.equal(await vault.primaryAvailable(),false);
      await reject("transfer remains protected with "+label,()=>safe.execTransaction.staticCall(...permit));
      assert.deepEqual(await snapshot(),before);
      assert.equal(await rpc("evm_revert",[id]),true);
    }
    assert.equal(await vault.primaryAvailable(),true);
    const receipt=await record("Safe-to-protected-custody transfer",safe.execTransaction(...permit));
    const transfers=receipt.logs.flatMap(log=>log.address===token.target?[token.interface.parseLog(log)]:[]);
    assert.equal(transfers.length,1);
    assert.deepEqual(Array.from(transfers[0].args),[safe.target,vault.target,amount("100")]);
    assert.equal(await vault.completedHash(),await safe.getTransactionHash(...permit.slice(0,9),await safe.nonce()-1n));
    assert.equal(await vault.migrationHash(),ethers.ZeroHash);
    const migrated={...before,source:"0",custody:amount("100").toString(),migrated:true};
    assert.deepEqual(await snapshot(),migrated);
    result.reconciliation.afterMigration=migrated;
    await reject("same migration transfer cannot be executed again",()=>simulate(safe,primaryKeys,token,"transfer",
      [vault.target,amount("100")]),invalid);
    result.passed.push("single-use Safe transaction puts existing assets under protected vault custody");
    result.passed.push("pre-migration verifier absence and replacement preserve original funds and obligations");

    // Run the independent recovery Safe while the primary custody lane remains locked.
    const primaryAddress=primaryVerifier.target;
    const wrongCode=await rpc("evm_snapshot");
    await rpc("anvil_setCode",[primaryAddress,independentRuntime]);
    assert.equal(await vault.backupAvailable(),false);
    await reject("replacement does not qualify as an outage",()=>backupPolicy.verify(...proof,gas),
      backupPolicy.interface.getError("InvalidIdentity").selector);
    assert.equal(await rpc("evm_revert",[wrongCode]),true);
    await rpc("anvil_setCode",[primaryAddress,"0x"]);
    const recover=await prepare("backup activation",backupSafe,backupKeys,backup,[call(vault,"activateBackup",[])]);
    for(const key of backupKeys.slice(0,2)) await vote(recover,key);
    await reject("backup before its timelock",()=>checkExec(recover),"GS013");
    await tick(recover.notBefore);
    await reject("two votes cannot release recovery",()=>checkExec(recover),"GS013");
    assert.deepEqual(await snapshot(),migrated);
    await vote(recover,backupKeys[2]);

    const restored=await rpc("evm_snapshot");
    await rpc("anvil_setCode",[primaryAddress,primaryRuntime]);
    assert.notEqual(await backup.operation(...recover.params),recover.operation);
    await reject("outage approvals cannot transfer into a changed verifier mode",()=>checkExec(recover),"GS013");
    assert.deepEqual(await snapshot(),migrated);
    assert.equal(await rpc("evm_revert",[restored]),true);
    for(const [label,code] of [["both verifiers absent","0x"],["backup replaced",primaryRuntime]]){
      const id=await rpc("evm_snapshot");
      await rpc("anvil_setCode",[backupVerifier.target,code]);
      await reject(label+" with previously recorded votes",()=>checkExec(recover),"GS013");
      assert.deepEqual(await snapshot(),migrated);
      assert.equal(await rpc("evm_revert",[id]),true);
    }
    const changed=await rpc("evm_snapshot");
    await rpc("anvil_setCode",[primaryAddress,independentRuntime]);
    await reject("unapproved primary replacement despite valid stored votes",()=>checkExec(recover),"GS013");
    assert.deepEqual(await snapshot(),migrated);
    assert.equal(await rpc("evm_revert",[changed]),true);
    await reject("operator cannot activate backup",()=>vault.activateBackup.staticCall(),unauthorized);
    await reject("backup native Safe threshold still enforced",()=>checkExec(recover,{count:2}),"GS020");
    await record("activate preregistered backup authority",execute(recover));
    assert.deepEqual(await snapshot(),{...migrated,recovered:true});
    result.reconciliation.afterRecovery=await snapshot();
    await reject("recovery cannot replay",()=>checkExec(recover),"GS013");
    result.passed.push("independent Safe and hybrid quorum recover custody authority without moving assets");

    const settle=await prepare("backup payout",backupSafe,backupKeys,backup,[
      call(vault,"spend",[recipient.address,amount("10")]),call(vault,"payClaim",[])
    ]);
    await reject("creditor has no unilateral withdrawal",()=>vault.connect(creditor).payClaim.staticCall(),unauthorized);
    for(const key of backupKeys.slice(0,3)) await vote(settle,key);
    await tick(settle.notBefore);
    const failedIndependent=await rpc("evm_snapshot");
    await rpc("anvil_setCode",[backupVerifier.target,"0x"]);
    await reject("active backup spending holds when both verifiers are out",()=>checkExec(settle),"GS013");
    assert.deepEqual(await snapshot(),result.reconciliation.afterRecovery);
    assert.equal(await rpc("evm_revert",[failedIndependent]),true);
    await record("backup protected spend and creditor payment",execute(settle));
    const final={...migrated,recovered:true,custody:amount("50").toString(),liability:"0",
      recipient:amount("10").toString(),creditor:amount("40").toString()};
    assert.deepEqual(await snapshot(),final);
    result.reconciliation.afterProtectedPayout=final;
    result.passed.push("backup spending and existing claim paid through the protected path");
    result.summary={groupsPassed:result.passed.length,rejectedPaths:result.rejected.length,
      successfulReceipts:result.receipts.filter(entry=>entry.status===1).length,
      revertedReceipts:result.receipts.filter(entry=>entry.status===0).length,maxGas:String(result.receipts.reduce(
        (max,entry)=>BigInt(entry.gas)>max?BigInt(entry.gas):max,0n))};
    await writeFile(new URL("./RESULT.json",import.meta.url),JSON.stringify(result,null,2)+"\n");
    console.log(JSON.stringify(result.summary));
  });
} finally {
  await rm(dir,{recursive:true,force:true});
}
