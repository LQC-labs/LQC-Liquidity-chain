import {DatabaseSync} from "node:sqlite";
import {createHash} from "node:crypto";
import {existsSync} from "node:fs";

export const books=["escrow","exposure","bond","vault","gasless","unconfirmedPayout"];
const hash=value=>typeof value==="string"&&/^0x[0-9a-f]{64}$/i.test(value);
const amount=value=>typeof value==="string"&&/^(0|[1-9][0-9]{0,77})$/.test(value);
const account=value=>typeof value==="string"&&/^0x[0-9a-f]{40}$/i.test(value);
const sha=value=>createHash("sha256").update(value).digest("hex");
const now=()=>Date.now();

export function initialize(db){
  db.exec(`
    CREATE TABLE IF NOT EXISTS recovery_record (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, generation INTEGER NOT NULL, scope TEXT NOT NULL,
      phase TEXT NOT NULL, reason TEXT, record TEXT NOT NULL, digest TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS recovery_gate (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), generation INTEGER NOT NULL, anchor TEXT NOT NULL,
      digest TEXT NOT NULL, valid_until INTEGER NOT NULL
    );
  `);
}
export function formatRecord(record){
  if(!hash(record.id)||!account(record.owner)||!Number.isSafeInteger(record.generation)||record.generation<1||
    (record.executionGeneration!==null&&(!Number.isSafeInteger(record.executionGeneration)||record.executionGeneration<1||record.executionGeneration>record.generation))||
    !["ARCHIVED_PARLIA","LOCAL_TEST_ONLY"].includes(record.scope)||!Array.isArray(record.references)||
    record.references.length>8||!record.books||Object.keys(record.books).length!==books.length||
    !books.every(book=>Object.hasOwn(record.books,book))) throw Error("INVALID_RECOVERY_RECORD");
  for(const ref of record.references){
    if(![97,31337].includes(ref.chain)||!hash(ref.tx)||!hash(ref.block)||!hash(ref.stateRoot)||
      !Number.isSafeInteger(ref.height)||ref.height<0||typeof ref.finalized!=="boolean") throw Error("INVALID_RECOVERY_REFERENCE");
  }
  if(record.retained && (!amount(record.retained.source)||!amount(record.retained.destination))) throw Error("INVALID_RETAINED_AMOUNT");
  let mismatch=false,missing=false;
  for(const key of books){
    const line=record.books[key];
    if(line===null){missing=true;continue;}
    if(!line||![97,31337].includes(line.chain)||(!account(line.asset)&&line.asset!=="NATIVE")||
      !amount(line.expected)||!amount(line.observed)||!hash(line.tx)||!hash(line.proof)||
      !record.references.some(ref=>ref.chain===line.chain&&ref.tx===line.tx)) throw Error("INVALID_BOOK_ENTRY");
    if(BigInt(line.expected)!==BigInt(line.observed)) mismatch=true;
  }
  const reason=mismatch?"LEDGER_MISMATCH":record.references.some(ref=>!ref.finalized)?"FINALITY_HOLD":
    missing||!record.references.length?"EVIDENCE_MISSING":null;
  return {...record,owner:record.owner.toLowerCase(),phase:reason?"RECOVERY_HOLD":"RECONCILED",reason};
}
export function recordLedger(db,candidate){
  const row=formatRecord(candidate);
  const immutable=db.prepare("SELECT generation,record FROM recovery_record WHERE id=?").get(row.id);
  const json=JSON.stringify(row);
  const digest=sha(json);
  if(immutable){
    const before=JSON.parse(immutable.record);
    if(immutable.generation>row.generation||before.owner!==row.owner||before.scope!==row.scope||before.executionGeneration!==row.executionGeneration||
      before.references.some(ref=>!row.references.some(current=>current.chain===ref.chain&&current.tx===ref.tx&&
        (!ref.finalized||(current.finalized&&current.block===ref.block&&current.stateRoot===ref.stateRoot))))||
      JSON.stringify(before.retained)!==JSON.stringify(row.retained)||
      (before.phase==="RECONCILED"&&immutable.record!==json)) throw Error("RECOVERY_CONFLICT");
  }
  db.prepare(`INSERT INTO recovery_record VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET generation=excluded.generation,phase=excluded.phase,reason=excluded.reason,
    record=excluded.record,digest=excluded.digest`).run(row.id,row.owner,row.generation,row.scope,row.phase,row.reason,json,digest);
  db.exec("DELETE FROM recovery_gate");
  return row.phase;
}
function anchors(db){
  return db.prepare("SELECT chain,block FROM chain_state WHERE online=1 ORDER BY chain").all();
}
export function assessment(db,ownDispatch=""){
  const head=db.prepare("SELECT epoch,holder FROM coordinator WHERE singleton=1").get();
  const handoff=db.prepare("SELECT retirement,activation FROM cutover WHERE epoch=?").get(head.epoch-1);
  const evidence=db.prepare("SELECT id,digest,phase,scope,generation FROM recovery_record ORDER BY id").all();
  const pending=db.prepare("SELECT 1 FROM job WHERE phase IN ('SENT','HOLD','FAILED_HOLD') AND id<>?").get(ownDispatch);
  const current=anchors(db);
  const lease=db.prepare("SELECT deadline FROM signing_lease WHERE epoch=?").get(head.epoch);
  const certificate=db.prepare("SELECT * FROM recovery_gate WHERE singleton=1").get();
  const digest=sha(JSON.stringify(evidence));
  const anchor=JSON.stringify(current);
  const reason=!head.holder||!lease||lease.deadline<=now()?"EXECUTION_AUTHORITY_HOLD":
    !handoff?.retirement||!handoff.activation||current.length!==2?"FINALITY_HOLD":
    pending?"JOURNAL_RECOVERY_HOLD":
    !evidence.length||evidence.some(item=>item.phase!=="RECONCILED"||item.scope!=="LOCAL_TEST_ONLY"||item.generation!==head.epoch)?"FINANCIAL_RECOVERY_HOLD":
    !certificate||certificate.generation!==head.epoch||certificate.anchor!==anchor||certificate.digest!==digest||
      certificate.valid_until<=now()?"RECOVERY_CERTIFICATE_REQUIRED":null;
  return {generation:head.epoch,authorityActive:!!head.holder&&!!lease&&lease.deadline>now(),
    finality:handoff?.activation&&current.length===2?"VERIFIED_LOCAL_TRANSITION":"FINALITY_HOLD",reason,
    executionAllowed:!reason,anchors:current,digest,anchor};
}
export function certify(db,proof){
  const state=assessment(db);
  if(state.reason!=="RECOVERY_CERTIFICATE_REQUIRED"||state.generation!==proof.generation||
    state.digest!==proof.digest||state.anchor!==proof.anchor||!Number.isSafeInteger(proof.validUntil)||
    proof.validUntil<=now()||proof.validUntil>now()+30_000) throw Error("RECOVERY_CERTIFICATE_DENIED");
  db.prepare("INSERT OR REPLACE INTO recovery_gate VALUES(1,?,?,?,?)").run(state.generation,state.anchor,state.digest,proof.validUntil);
}
export function recoveryView(path,owner,governance=false){
  if(!path||!existsSync(path)) throw Error("RECOVERY_UNAVAILABLE");
  const db=new DatabaseSync(path,{readOnly:true});
  try{
    db.exec("PRAGMA busy_timeout=150; BEGIN");
    const snap=assessment(db);
    const rows=governance?db.prepare("SELECT record FROM recovery_record ORDER BY id").all():
      db.prepare("SELECT record FROM recovery_record WHERE owner=? ORDER BY id").all(owner);
    // Trust digest and verifier bookkeeping stay inside the authority boundary.
    return {scope:"LOCAL_RECOVERY_ONLY",generation:snap.generation,authorityActive:snap.authorityActive,
      finality:snap.finality,executionAllowed:snap.executionAllowed,reason:snap.reason,
      operations:rows.map(({record})=>{
        const item=JSON.parse(record);
        return {id:item.id,generation:item.generation,executionGeneration:item.executionGeneration,phase:item.phase,reason:item.reason,retained:item.retained,books:item.books,references:item.references};
      }),operationalFinality:"FINALITY_HOLD",productionReadiness:"HOLD"};
  }finally{db.close();}
}
