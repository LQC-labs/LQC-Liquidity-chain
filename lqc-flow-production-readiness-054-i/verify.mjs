import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
import {createFixtureWorkspace,openEvidenceDirectory,writeFixtureEvidence} from "./fixture-paths.mjs";

process.umask(0o077);
const workspace=createFixtureWorkspace("i",process.argv[2]);
let evidence;
try{
evidence=openEvidenceDirectory(process.env.LQC054_EVIDENCE_DIR??fileURLToPath(new URL(".",import.meta.url)),
  ["RESULT.json","PARLIA-EVIDENCE.json","RELEASE.json"]);
const work=workspace.path;
const [{ethers},{artifacts,settings,relaySettings,limits},
  {Chain,load,oldArtifact,keyFiles,price,CAP,commitment,tuple,selection,bindPair,header,vote,next},{quoteTypes}]=await Promise.all([
  import("../dex/node_modules/ethers/lib.esm/index.js"),import("./build.mjs"),import("./harness.mjs"),
  import("../lqc-flow-production-readiness-050-e/competition.mjs"),
]);
const save=(name,item)=>writeFixtureEvidence(evidence.pathFor(name),
  JSON.stringify(item,(_,value)=>typeof value==="bigint"?value.toString():value,2)+"\n");
const units=ethers.parseEther;
const actor=label=>new ethers.Wallet(ethers.id("054-I isolated "+label));
const operator=actor("operator"),solver=actor("solver"),payer=actor("payer"),guardian=actor("guardian");
const owner=actor("protected user");
const result={scope:"Two isolated BSC v1.8.1 Parlia continuations after staged fixture state",transactions:[],setup:[],checks:[],
  negativeChecks:[],limits:{...limits,transaction:Number(CAP),gaslessInner:14_000_000},productionReadiness:"HOLD",productionFinality:"FINALITY_HOLD"};
const s=new Chain(work,31337,[operator,solver,payer,guardian],result);
const d=new Chain(work,97,[operator,solver,payer,guardian],result);
const {make,sign}=await keyFiles(work);
const old=make("active"),fresh=make("replacement");
const reference=await load("../lqc-flow-production-readiness-053-q/RESULT.json");
const auditS=await load("../lqc-flow-production-readiness-053-s/RELEASE.json");
const auditH=await load("../lqc-flow-production-readiness-054-h/RELEASE.json");
const finish=(name)=>{result.checks.push(name);console.log("PASS "+name);};
const deny=async(label,chain,name,method,args,from,error)=>{
  await chain.reject(name,method,args,from,error);
  result.negativeChecks.push(label);
};
const attach=(chain,name,artifact=name)=>chain.create(name,artifacts[artifact]);
const archive=async(chain,name,artifact,args=[])=>chain.create(name,await oldArtifact(artifact),args);
const compile=async(chain,name,artifact,args,depends)=>chain.create(name,artifacts[artifact],args,depends);
const witness=(chain,key,digest,proof,label)=>chain.command("policy","recordIndependent",[key.pk,digest,proof.pq],label,operator,16_000_000n);

async function setupCrypto(chain) {
  await attach(chain,"cache","MlDsa65Cached");
  await attach(chain,"independent","IndependentMlDsa65");
  assert.equal(chain.runtime("cache"),reference.contracts.MlDsa65Cached.runtimeKeccak256);
  assert.equal(chain.runtime("independent"),reference.contracts.IndependentMlDsa65.runtimeKeccak256);
  await compile(chain,"policy","DualMlDsaPolicy",[chain.address("cache"),chain.runtime("cache"),chain.address("independent"),chain.runtime("independent"),false],
    ["cache","independent"]);
  for(const key of [old,fresh]) for(let row=0;row<6;row++){
    await chain.send("cache","registerRow",[key.pk,row],operator,10_000_000n);
    const record=await chain.read("cache","rowInfo",ethers.keccak256(key.pk),row);
    assert.equal(ethers.keccak256(await chain.vm.code(record.data)),record.runtimeHash);
  }
}
const accountArgs=(chain)=>[owner.address,chain.address("token"),chain.address("policy"),chain.runtime("policy"),old.pk];
const sponsorship={
  price,maximum:CAP,inner:14_000_000n,amount:units("50"),
  get reserve(){return this.price*this.maximum;}
};
const tokenOf=chain=>chain.address("token");
const relayQuantity=sponsorship.reserve;

async function setupContracts() {
  for(const chain of [s,d]){
    await chain.open();
    await setupCrypto(chain);
    await archive(chain,"token","MockERC20",["054-I isolated token","QTEST"]);
    await archive(chain,"quote","LocalQuote");
  }
  await s.deployFinality(d,"destination");
  await d.deployFinality(s,"source");
  await d.deployFinality(d,"destination");
  const rf=d.address("destinationFinality");
  const factory=await archive(d,"factory","LQCAccountFactory");
  const gasPolicy=await archive(d,"gasPolicy","LQCGaslessPolicy",[operator.address,guardian.address,97,units("1"),relayQuantity,relayQuantity*2n,5]);
  const relay=await compile(d,"relay","LQCSponsoredRelay",[operator.address,guardian.address,factory,gasPolicy,d.address("quote"),rf,d.runtime("destinationFinality")],
    ["factory","gasPolicy","quote","destinationFinality"]);
  const gasProof=await d.read("relay","proofSettlement");
  await d.bind("gasProof",gasProof,artifacts.LQCGaslessProofSettlement,["relay","destinationFinality"]);
  await d.bind("gasBudget",await d.read("relay","budgetManager"),await oldArtifact("LQCGaslessBudgetManager"),["relay"]);
  const sponsor=await compile(d,"sponsored","SponsoredQShieldAccount",[...accountArgs(d),tokenOf(d),d.address("quote"),ethers.id("054-I sponsored asset"),
    [tokenOf(d),d.address("quote"),d.address("quote"),1n],relay],["policy","relay","token"]);
  await d.send("quote","setPrice",[units("120")]);
  await d.send("gasPolicy","beginOwnershipTransfer",[relay]);
  await d.send("relay","acceptPolicy",[]);
  await d.send("relay","setToken",[tokenOf(d),true]);
  await d.send("relay","setSponsor",[payer.address,relayQuantity*2n]);
  await d.send("relay","setSettlementAuthority",[gasProof]);
  await d.send("relay","setMonthlyPolicy",[d.address("quote"),units("1000"),units("100"),units("50")]);
  await d.send("relay","setHybridAccount",[sponsor,d.runtime("sponsored")]);
  await d.send("relay","resume",[]);
  await d.send("token","mint",[sponsor,units("110")]);
  assert.equal((await d.read("gasProof","consensusVerifier")).toLowerCase(),rf);

  const hubExpected=ethers.getCreateAddress({from:operator.address,nonce:1+await s.vm.nonce(operator.address)}).toLowerCase();
  const escrow=await archive(s,"escrow","LQCSourceEscrow",[hubExpected]);
  const hub=await archive(s,"hub","LQCIntentHub",[escrow,operator.address,operator.address]);
  assert.equal(hub,hubExpected);
  const registry=await archive(s,"registry","LQCSolverRegistry",[tokenOf(s),operator.address,operator.address,units("5"),units("20")]);
  const risk=await archive(s,"risk","LQCExecutionVerifier",[operator.address,1000,1000,1000]);
  const recorder=await archive(d,"recorder","LQCExecutionReceipt",[operator.address]);
  const cancel=await compile(d,"cancel","SourceCancellationProof",[escrow,d.address("sourceFinality"),d.runtime("sourceFinality")],
    ["31337:escrow","sourceFinality"]);
  const vault=await compile(d,"vault","CancellationCapitalVault",[recorder,operator.address,cancel],["recorder","cancel"]);
  const payment=await compile(s,"payment","DestinationProof",[recorder,s.address("destinationFinality"),s.runtime("destinationFinality")],
    ["97:recorder","destinationFinality"]);
  const gate=await compile(s,"gate","ProofReservedSettlement",[escrow,hub,registry,risk,operator.address,vault,payment,180],
    ["escrow","hub","registry","risk","97:vault","payment"]);
  const protectedIntent=await compile(s,"intent","HybridIntentAccount",[...accountArgs(s),escrow,hub,ethers.id("054-I multichain market"),
    [tokenOf(s),registry,risk,1n],gate],["policy","token","escrow","hub","gate"]);
  const approval=await compile(d,"approval","SourceApprovalProof",[protectedIntent,d.address("sourceFinality"),d.runtime("sourceFinality")],
    ["31337:intent","sourceFinality"]);
  const assignment=await compile(d,"assignment","HybridReceiptProof",[31337,gate,d.address("sourceFinality"),d.runtime("sourceFinality")],
    ["31337:gate","sourceFinality"]);
  const reservation=await compile(s,"reservation","HybridReceiptProof",[97,vault,s.address("destinationFinality"),s.runtime("destinationFinality")],
    ["97:vault","destinationFinality"]);
  await s.send("gate","configureProtection",[protectedIntent,reservation]);
  await d.send("vault","configureProtection",[approval,assignment]);
  await s.send("hub","setSolver",[gate]);
  await s.send("registry","setExposureManager",[gate]);
  await s.send("risk","setReporter",[gate]);
  await d.send("recorder","setRecorder",[vault]);
  await d.send("vault","setLimits",[tokenOf(d),units("130"),units("70")]);
  await s.send("token","mint",[solver.address,units("20")]);
  await s.send("token","approve",[registry,units("20")],solver);
  await s.send("registry","bond",[units("20")],solver);
  await s.send("token","mint",[protectedIntent,units("10")]);
  await d.send("token","mint",[solver.address,units("62")]);
  await d.send("token","approve",[vault,units("62")],solver);
  return {escrow,vault,gate,protectedIntent,recorder,relay,sponsor,gasProof};
}
async function authorization(chain,account,hash,executor=operator.address,epoch){
  return {callsHash:hash,executor,nonce:await chain.read(account,"nonce"),epoch:epoch??await chain.read(account,"epoch"),
    deadline:chain.time+118n,maxGasPrice:price};
}
async function gasPlan(key,epoch){
  const calls=[{to:tokenOf(d),value:0,data:d.contract("token").encode("transfer",[owner.address,sponsorship.amount])}];
  const auth=await authorization(d,"sponsored",await d.read("sponsored","callsHash",calls),d.address("relay"),epoch);
  const request={account:d.address("sponsored"),payer:payer.address,token:tokenOf(d),maxTokenAmount:sponsorship.amount,
    executionDigest:await d.read("sponsored","executionDigest",auth),executionSignatureHash:ethers.ZeroHash,
    maxExecutionGas:sponsorship.inner,maxGas:sponsorship.maximum,maxGasPrice:price,maxCost:relayQuantity,
    policyVersion:await d.read("relay","policyVersion")};
  const budget=await d.read("relay","sponsorshipDigest",request);
  const digest=await d.read("sponsored","sponsoredDigest",auth,budget);
  const proof=await sign(key,owner,digest);
  return {args:[calls,auth,ethers.concat(proof.parts),request,"0x"],budget,digest,proof};
}
async function intentPlan({escrow,vault,gate,protectedIntent}){
  const deadline=s.time+116n;
  const intent=[31337,97,escrow,vault,protectedIntent,tokenOf(s),tokenOf(d),units("5"),owner.address,units("50"),0,deadline+60n];
  const id=commitment(tuple,intent);
  const terms={intentId:id,solver:solver.address,route:ethers.id("054-I approved route"),grossOut:units("54"),
    quotedGas:600_000n,priceImpact:50n,expiresAt:deadline,costHash:ethers.id("054-I preserved cost commitment")};
  const domain={name:"LQC Local Solver Competition",version:"1",chainId:31337,verifyingContract:gate};
  const chosen=[solver.address,ethers.TypedDataEncoder.hash(domain,quoteTypes,terms),units("53"),deadline,600_000n,units("53")];
  const hash=commitment(selection,chosen);
  const auth=await authorization(s,"intent",bindPair(id,hash));
  const digest=await s.read("intent","intentDigest",intent,chosen,auth);
  const proof=await sign(old,owner,digest);
  return {id,intent,chosen,hash,digest,proof,args:[intent,chosen,auth,terms,await solver.signTypedData(domain,quoteTypes,terms),...proof.parts]};
}
async function rotate(chain,account){
  const fingerprint=ethers.keccak256(fresh.pk);
  const auth=await authorization(chain,account,fingerprint);
  const id=await chain.read(account,"rotationDigest",auth);
  const start=await sign(old,owner,id);
  const digest=await chain.read(account,"possessionDigest",id);
  const possession=await sign(fresh,owner,digest);
  await chain.stage([
    [witness(chain,old,id,start,account+" rotation independent verification"),chain.command(account,"startRotation",[fingerprint,auth,...start.parts])],
    [witness(chain,fresh,digest,possession,account+" possession independent verification"),chain.command(account,"provePossession",[id,...possession.parts])],
    [chain.command(account,"activate",[id])]
  ]);
  assert.equal(await chain.read(account,"epoch"),2n);
  assert.equal(await chain.read(account,"publicKeyHash"),fingerprint);
}
const consensusSignature="SponsoredResult(bytes32,bool,uint256,uint256)";
const paidEvent="ReceiptRecorded(bytes32,bytes32,address,bytes32,uint256,uint256)";
const day=1700002016n/86400n;

try{
  const bound=await setupContracts();
  const gp=await gasPlan(old);
  const ip=await intentPlan(bound);
  // Mismatch checks are simulated against the same isolated execution code.
  await deny("different payer cannot submit sponsorship",d,"relay","sponsor",gp.args,solver,"Unauthorized");
  await deny("account rejects direct dispatch outside bound relay",d,"sponsored","executeSponsored",
    [gp.args[0],gp.args[1],gp.budget,gp.args[2]],operator,"InvalidAuthorization");
  const changed=[...ip.args];
  changed[1]=[...ip.chosen];
  changed[1][0]=payer.address;
  await deny("changed selected Solver cannot authorize",s,"intent","approveIntent",changed,operator,"InvalidAuthorization");

  await s.initialize();
  await d.initialize();
  const ts=await s.prepareSync(d,501),td=await d.prepareSync(s,501),self=await d.prepareSync(d,501);
  const accepted=await s.stage([ts.actions,[witness(s,old,ip.digest,ip.proof,"Intent independent verification")],
    [s.command("intent","approveIntent",ip.args,"hybrid Intent approval")] ]).then(rows=>rows.find(row=>row.name==="hybrid Intent approval"));
  ts.commit();
  const startDestination=await d.stage([td.actions,self.actions,[witness(d,old,gp.digest,gp.proof,"Gasless independent verification"),
    d.command("relay","sponsor",gp.args,"hybrid relayed execution",payer,CAP)]]);
  td.commit();self.commit();
  const sponsored=startDestination.find(row=>row.name==="hybrid relayed execution");
  assert.ok(sponsored&&accepted);
  const gasLogs=d.inclusion(sponsored,bound.relay,consensusSignature);
  const reservedEvent=d.inclusion(sponsored,bound.relay,"SponsorshipReserved(bytes32,address,address,uint256)");
  const feeProof={...gasLogs,previousReceipt:gasLogs.previous,reserveLog:reservedEvent.logIndex,resultLog:gasLogs.logIndex};
  const initialApproval=s.inclusion(accepted,bound.protectedIntent,"IntentApproved(bytes32,bytes32,bytes32,uint256)");
  assert.equal(await d.read("sponsored","nonce"),1n);
  assert.equal(await d.read("token","balanceOf",bound.sponsor),units("60"));
  assert.equal((await d.read("relay","dailyLedger",payer.address,day))[0],relayQuantity);
  assert.equal(await s.read("token","balanceOf",bound.escrow),units("5"));
  assert.equal(await s.read("intent","nonce"),1n);
  await deny("unfinalized protected Gasless receipt cannot settle",d,"gasProof","settle",[feeProof],operator,"ConsensusFinalityUnavailable");
  await deny("protected destination reservation rejects unfinalized approval",d,"vault","authorize",[ip.intent,ip.chosen,initialApproval]);
  finish("optimized hybrid approvals and paid relay execution sealed with both financial reservations intact");

  await rotate(d,"sponsored");
  await rotate(s,"intent");
  const stale=await gasPlan(old,1n);
  await deny("retired generation cannot submit a fresh protected transfer",d,"relay","sponsor",stale.args,payer,"InvalidRequest");
  assert.equal(await d.read("relay","spent",stale.budget),false);
  assert.equal(await s.read("intent","approvedSelection",ip.id),ip.hash);
  const ac=await d.prepareSync(s,accepted.Height+2);
  const gc=await d.prepareSync(d,sponsored.Height+2);
  const reserve=await d.stage([ac.actions,gc.actions,
    [d.command("vault","authorize",[ip.intent,ip.chosen,initialApproval],"authorize by finalized old-generation Intent"),
     d.command("vault","reserve",[ip.intent,ip.chosen[1],ip.chosen[2],ip.chosen[3]],"reserve protected Solver capital",solver)],
    [],[]]).then(rows=>rows.find(row=>row.name==="reserve protected Solver capital"));
  ac.commit();gc.commit();
  assert.equal(await d.read("destinationFinality","isFinalized",97,sponsored.Height,ethers.keccak256(feeProof.header)),true);
  assert.equal(await d.read("sourceFinality","isFinalized",31337,accepted.Height,ethers.keccak256(initialApproval.header)),true);
  const altered=ethers.getBytes(feeProof.receipt);
  altered[altered.length-1]^=1;
  await deny("altered historical receipt",d,"gasProof","settle",[{...feeProof,receipt:ethers.hexlify(altered)}],operator,"InvalidEvidence");
  await deny("receipt proof with an unrelated transaction",d,"gasProof","settle",[{...feeProof,transaction:accepted.Raw}],operator,"InvalidEvidence");
  const fees=await d.stage([[d.command("gasProof","archiveHeader",[feeProof.height,feeProof.header],"archive certified gasless block"),
    d.command("gasProof","settle",[feeProof],"settle hybrid relay after key rotation")]]).then(rows=>rows.at(-1));
  const cost=BigInt(sponsored.GasUsed)*price;
  const gasLedger=await d.read("relay","dailyLedger",payer.address,day);
  assert.deepEqual([...gasLedger],[0n,cost,0n]);
  assert.equal(await d.read("gasBudget","pendingUsdE18"),0n);
  assert.equal(await d.read("gasPolicy","protocolGasSponsored"),cost);
  assert.equal(await d.read("relay","sponsorRemaining",payer.address),relayQuantity*2n-cost);
  assert.equal(await d.read("relay","settledReceipt",sponsored.Hash),true);
  await deny("same finalized fee receipt cannot be recorded twice",d,"gasProof","settle",[feeProof]);
  finish("historical protected Gasless proof settled after real key rotation with receipt, payer and reservation reconciliation");

  const reserveProof=d.inclusion(reserve,bound.vault,"CapitalReserved(bytes32,bytes32,address,uint256,address,uint256,uint256)");
  const rc=await s.prepareSync(d,reserve.Height+2);
  const assigned=await s.stage([rc.actions,[s.command("gate","reserve",[ip.intent,ip.chosen,reserveProof],"assign protected Solver using final capital proof")],[],[]])
    .then(rows=>rows.find(row=>row.name==="assign protected Solver using final capital proof"));
  rc.commit();
  const assignedProof=s.inclusion(assigned,bound.gate,"ProtectedAssigned(bytes32,bytes32,address,uint256)");
  const sc=await d.prepareSync(s,assigned.Height+2);
  const fillArgs=[ip.intent,solver.address,ip.chosen[1],ip.chosen[2],assignedProof];
  const filled=await d.stage([sc.actions,[d.command("vault","fill",fillArgs,"pay finalized protected assignment")],[],[]])
    .then(rows=>rows.find(row=>row.name==="pay finalized protected assignment"));
  sc.commit();
  await deny("destination payment cannot repeat",d,"vault","fill",fillArgs);
  const payout=d.inclusion(filled,bound.recorder,paidEvent);
  await deny("source escrow cannot settle before independent payout finality",s,"gate","settle",[ip.intent,payout],operator,ethers.id("FinalityBlocked()").slice(0,10));
  const pc=await s.prepareSync(d,filled.Height+2);
  const award=await s.stage([pc.actions,[s.command("gate","settle",[ip.intent,payout],"pay protected Escrow once")]]).then(rows=>rows.at(-1));
  pc.commit();
  const snapshot=async()=>({
    sourceEscrow:await s.read("token","balanceOf",bound.escrow),sourceSolver:await s.read("token","balanceOf",solver.address),
    solverBond:(await s.read("registry","solvers",solver.address)).bond,solverExposure:(await s.read("registry","solvers",solver.address)).exposure,
    destSolver:await d.read("token","balanceOf",solver.address),sourceNonce:await s.read("intent","nonce"),destNonce:await d.read("sponsored","nonce"),
    vault:await d.read("token","balanceOf",bound.vault),
    destinationPaidUnconfirmed:await d.read("vault","paidUnconfirmedBySolver",tokenOf(d),solver.address),received:await d.read("token","balanceOf",owner.address),
    sponsored:await d.read("token","balanceOf",bound.sponsor),reserve:[...await d.read("relay","dailyLedger",payer.address,day)],
    protocolCost:await d.read("gasPolicy","protocolGasSponsored"),sponsorRemaining:await d.read("relay","sponsorRemaining",payer.address)
  });
  const accounting=await snapshot();
  assert.deepEqual(accounting,{sourceEscrow:0n,sourceSolver:units("5"),solverBond:units("20"),solverExposure:0n,
    destSolver:units("9"),sourceNonce:2n,destNonce:2n,vault:0n,destinationPaidUnconfirmed:units("53"),received:units("103"),sponsored:units("60"),
    reserve:[0n,cost,0n],protocolCost:cost,sponsorRemaining:relayQuantity*2n-cost});
  await deny("source Solver payout cannot repeat",s,"gate","settle",[ip.intent,payout]);
  assert.deepEqual(await snapshot(),accounting);
  finish("protected two-chain Intent used independent finality for approval, capital, assignment and payout");

  // A separate fixture-signed competing branch deliberately conflicts with a certified height.
  // Verify both consumer instances against the same known canonical prefix before introducing it.
  const pushed=await d.prepareSync(d,filled.Height+2);
  await d.stage([pushed.actions]);
  pushed.commit();
  const parent=d.header(filled.Height-1);
  const root=ethers.decodeRlp(parent.raw)[3];
  const alt=header(root,next,{height:filled.Height,parent:parent.hash,tag:"054-I competing laboratory branch"});
  const alt1=header(root,next,{height:filled.Height+1,parent:alt.hash,tag:"054-I BLS justification",
    attestation:vote(d.header(filled.Height-2),alt,next)});
  const alt2=header(root,next,{height:filled.Height+2,parent:alt1.hash,tag:"054-I BLS conflict",
    attestation:vote(alt,alt1,next)});
  for(const chain of [s,d]){
    const oldFinal=await chain.read("destinationFinality","finalizedHash");
    await chain.stage([[alt,alt1].map(row=>chain.command("destinationFinality","submit",[row.raw,row.point],"verify competing branch"))]);
    assert.equal(await chain.read("destinationFinality","conflictingFinality"),ethers.ZeroHash);
    await chain.stage([[chain.command("destinationFinality","submit",[alt2.raw,alt2.point],"freeze on finality conflict")]]);
    assert.equal(await chain.read("destinationFinality","finalizedHash"),oldFinal);
    assert.equal(await chain.read("destinationFinality","conflictingFinality"),alt.hash);
  }
  await deny("conflict freezes protected payout verification",s,"payment","verify",[payout],operator,"FinalityBlocked");
  await deny("conflict freezes protected gas cost verification",d,"gasProof","settle",[feeProof],operator,"ConsensusFinalityUnavailable");
  assert.deepEqual(await snapshot(),accounting);
  finish("confirmed financial accounting survives replay rejection and a competing BLS finality freeze");

  result.accounting={...accounting,costWei:cost,returnedWei:relayQuantity-cost,reservedWei:relayQuantity,
    execution:sponsored.Hash,feeSettlement:fees.Hash,intentId:ip.id,fill:filled.Hash,sourceSettlement:award.Hash};
  result.conflict={competingHash:alt.hash,canonical:d.header(filled.Height).hash,height:filled.Height};
  const group=(names)=>result.transactions.filter(row=>names.includes(row.name)).reduce((sum,row)=>sum+row.gas,0);
  result.totals={signedFinancialLegs:group(["hybrid Intent approval","hybrid relayed execution","authorize by finalized old-generation Intent",
    "reserve protected Solver capital","archive certified gasless block","settle hybrid relay after key rotation","assign protected Solver using final capital proof",
    "pay finalized protected assignment","pay protected Escrow once"]),
    initialIndependentVerifications:group(["Gasless independent verification","Intent independent verification"]),
    trustedCheckpointProofsAndSetup:result.setup.reduce((sum,row)=>sum+row.gas,0),
    canonicalTransactions:result.transactions.reduce((sum,row)=>sum+row.gas,0)};
  save("RESULT.json",result);
  save("PARLIA-EVIDENCE.json",{31337:s.evidence(),97:d.evidence(),conflict:[alt,alt1,alt2]});
  save("RELEASE.json",{sourceRevision:"947ba1cb1ef05d4a5f71b738113a3d8b4c16f6b7",engine:result.scope,
    deployment:"isolated only",settings,relaySettings,bindings:{31337:s.manifest(),97:d.manifest()},
    preserved:{previousQShieldReleaseBindings:auditS.contracts?.length??46,previousFinalityBindings:Object.values(auditH.release).reduce((n,chain)=>n+Object.keys(chain).length,0),
      governance:"Governance 4/7, Treasury 3/5, Treasury recovery 3/5. Preserved from 053-S."},
    productionFinality:"FINALITY_HOLD",productionReadiness:"HOLD"});
  console.log(result.checks.length+" PASS / 0 FAIL / 0 SKIP");
}finally{await s.close();await d.close();}
}finally{
  try { evidence?.close(); } finally { workspace.close(); }
}
