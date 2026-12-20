import assert from "node:assert/strict";
import {writeFileSync} from "node:fs";
import {archiveLedger} from "../lqc-flow-production-readiness-054-p/archive.mjs";
import {openArchive} from "../lqc-flow-production-readiness-054-m/archive.mjs";

const ledger=archiveLedger(1).filter(row=>row.retained),archive=openArchive();
const horizon=archive.point(97);
const byId=new Map(Array.from({length:24},(_,i)=>[archive.workload(i).intent,i]));
const records=ledger.map(row=>{
  const index=byId.get(row.id);
  assert.throws(()=>archive.terminal(index),/FINALITY_HOLD/);
  const terminal=row.references.find(ref=>ref.chain===97&&!ref.finalized);
  assert.ok(terminal?.height>horizon.height);
  return {intent:row.id,retained:row.retained,terminal,status:"FINALITY_HOLD",
    verified:row.references.filter(ref=>ref.finalized),
    additionalEvidence:["Finalized destination descendants of original chain 97 branch covering this exact terminal block",
      "Finalized terminal receipt and matching reservation/paid state proof accepted by the existing bilateral verifier",
      "Solver Registry Exposure and Bond proof on the applicable finalized source state for recovery-accounting approval"]};
});
const sum=key=>records.reduce((total,row)=>total+BigInt(row.retained[key]),0n).toString();
assert.equal(records.length,10);
assert.equal(sum("source"),"25000000000000000000");
assert.equal(sum("destination"),"130000000000000000000");
writeFileSync(new URL("./HELD-EVIDENCE.json",import.meta.url),JSON.stringify({scope:"ARCHIVED_PARLIA",anchor:horizon,
  source:sum("source"),destination:sum("destination"),released:0,records},null,2)+"\n");
console.log("PASS ten exact archived terminal hashes lack finality under their original horizon; reservations preserved");
