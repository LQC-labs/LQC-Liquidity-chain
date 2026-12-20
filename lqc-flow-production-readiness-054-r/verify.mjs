import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {createFixtureWorkspace,openEvidenceDirectory} from "../lqc-flow-production-readiness-054-i/fixture-paths.mjs";

const prior=new URL("../lqc-flow-production-readiness-054-q/verify.mjs",import.meta.url);
const local=name=>new URL(name,import.meta.url).href;
const mode=process.argv[3];
assert.ok(["financial","continuation"].includes(mode));
process.umask(0o077);
const prepared=process.argv[2];
const nativeRoot=process.env.LQC054R_NATIVE_DIR;
const lines=readFileSync(new URL("../lqc-flow-production-readiness-054-k/NATIVE-SHA256SUMS",import.meta.url),"utf8").trim().split("\n");
const pins=Object.fromEntries(lines.map(line=>{
  const pin=/^([a-f0-9]{64})  (bsc-vm|parlia)$/.exec(line);
  assert.ok(pin,"Unexpected native tool pin");
  return [pin[2],pin[1]];
}));
assert.ok(lines.length===2&&pins["bsc-vm"]&&pins.parlia,"Incomplete native tool pins");
const workspace=createFixtureWorkspace("r",prepared,nativeRoot===undefined?prepared:resolve(nativeRoot),pins);
let evidence;
try{
const names=mode==="continuation"?["CONTINUATION.json","CONTINUATION-EVIDENCE.json"]:["RESULT.json","PARLIA-EVIDENCE.json"];
evidence=openEvidenceDirectory(process.env.LQC054_EVIDENCE_DIR??fileURLToPath(new URL(".",import.meta.url)),names);
let source=readFileSync(prior,"utf8").replace(/from "(\.[^"]+)"/g,(_,p)=>"from "+JSON.stringify(new URL(p,prior).href));
function replace(old,value){assert.equal(source.split(old).length,2,old); source=source.replace(old,()=>value);}
source='import {reconcileFinalized} from '+JSON.stringify(local("./finality.mjs"))+';\n'+source;
replace('const [work]=process.argv.slice(2);\nassert.ok(work?.startsWith("/tmp/lqc-054i.054q."));',
  'const work='+JSON.stringify(workspace.path)+';');
const close='  report.bindings={97:engine.manifest(),31337:verifier.manifest()};';
source=source.replaceAll('import.meta.url',JSON.stringify(import.meta.url));
if(mode==="continuation"){
  const start=source.indexOf('  stopGateway=await serveGateway(socket,makeGateway());');
  const end=source.indexOf(close,start);
  assert.ok(start>0&&end>start);
  source=source.slice(0,start)+`
  const baseline=JSON.parse(readFileSync(${JSON.stringify(new URL("../lqc-flow-production-readiness-054-q/RESULT.json",import.meta.url).pathname)}));
  const preserved=JSON.parse(readFileSync(${JSON.stringify(new URL("../lqc-flow-production-readiness-054-q/PARLIA-EVIDENCE.json",import.meta.url).pathname)}));
  await controller.resumeRecovery(lease,sha);
  await makeGateway()(owner,caseId);
  assert.equal(submitted.Hash,baseline.protectedTransaction.hash);
  assert.equal(ref(submitted).block,baseline.protectedTransaction.block);
  for(const chain of [engine,verifier])
    assert.deepEqual(chain.history.map(h=>h.Hash),preserved[chain.id].records.map(h=>h.Hash),"ARCHIVED_PREFIX_MISMATCH");
  const reconcile=()=>reconcileFinalized({controller,lease,engine,verifier,submitted,job:caseId,check:async()=>{
    assert.equal(await engine.read("reserve","posts"),1n);
  }});
  await assert.rejects(reconcile(),/FINALITY_HOLD/);
  await engine.stage([[],[]]);await sync();
  report.continuation=await reconcile();
  assert.equal(controller.snapshot().jobs.find(r=>r.id===caseId).phase,"CONFIRMED");
  note("exact 054-Q Parlia prefix and receipt reproduced; finality transitioned without a second submission");
`+source.slice(end);
  replace('"./RESULT.json"','"./CONTINUATION.json"');
  replace('"./PARLIA-EVIDENCE.json"','"./CONTINUATION-EVIDENCE.json"');
}else{
  const patch=readFileSync(new URL("./financial-patch.txt",import.meta.url),"utf8");
  const apply=new Function("replace","local","prior",patch);
  apply(replace,local,prior);
}
source='import {writeFixtureEvidence} from '+JSON.stringify(local("../lqc-flow-production-readiness-054-i/fixture-paths.mjs"))+';\n'+source;
for(const name of names){
  replace('writeFileSync(new URL("./'+name+'",'+JSON.stringify(import.meta.url)+')',
    'writeFixtureEvidence('+JSON.stringify(evidence.pathFor(name)));
}
await import("data:text/javascript;base64,"+Buffer.from(source).toString("base64"));
}finally{
  try { evidence?.close(); } finally { workspace.close(); }
}
