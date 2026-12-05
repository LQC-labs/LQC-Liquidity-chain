// SPDX-License-Identifier: MIT
import {DatabaseSync} from 'node:sqlite';
import {serialize,deserialize} from 'node:v8';
import {openSync,closeSync,existsSync,lstatSync} from 'node:fs';
import {emptyDailyLedger} from '../../lqc-creator-space-03/app/daily-accounting.mjs';
import {verifyWitnessBundle} from '../a06-6-1/witness-client.mjs';

import {createHash} from 'node:crypto';

function fileIdentity(path) {
  const stat=lstatSync(path,{bigint:true});
  if(!stat.isFile()||stat.nlink!==1n||stat.mode&0o077n)throw Error('Unsafe journal file');
  return `${stat.dev}:${stat.ino}`;
}

function schemaHash(db) {
  const schema=db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name').all();
  return createHash('sha256').update(JSON.stringify(schema)).digest('hex');
}

export function captureInitializedJournal(path) {
  const identity=fileIdentity(path);
  const db=new DatabaseSync(path,{readOnly:true});
  try {
    const triggers=db.prepare("SELECT sql FROM sqlite_schema WHERE type='trigger'").all();
    if(triggers.length!==9||triggers.some(({sql})=>!sql.includes('space_cutover_write_authorized()')))
      throw Error('Finance journal schema required');
    return Object.freeze({identity,schema:schemaHash(db)});
  }
  finally {db.close();}
}

const now=()=>Number(process.hrtime.bigint()/1000000n);
const checks=Object.freeze(['approval-request','reservation','handoff','scan','conflict','settlement','finance-sign','finance-reconcile','finance-cutover']);

function guarded(db) {
  let writing=false;
  db.function('space_cutover_write_authorized',()=>writing?1:0);
  return task=>{
    db.exec('BEGIN IMMEDIATE');
    try {
      writing=true;
      const result=task();
      if(result&&typeof result.then==='function')throw Error('Asynchronous SQLite write refused');
      db.exec('COMMIT');
      return result;
    } catch(error){
      db.exec('ROLLBACK');
      throw error;
    } finally {writing=false;}
  };
}

function protect(db,table) {
  for(const action of ['INSERT','UPDATE','DELETE']){
    db.exec(`CREATE TRIGGER ${table}_${action.toLowerCase()}_fence BEFORE ${action} ON ${table}
      WHEN COALESCE(space_cutover_write_authorized(),0)<>1 BEGIN SELECT RAISE(ABORT,'Space fence required'); END`);
  }
}

export function initializeFencedLedger(path,policy,firstBundle) {
  const checkpoint=verifyWitnessBundle(policy,firstBundle);
  closeSync(openSync(path,'wx',0o600));
  const db=new DatabaseSync(path);
  try{
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL');
    guarded(db)(()=>{
      db.exec(`CREATE TABLE ledger(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,state BLOB NOT NULL);
        CREATE TABLE fence(id INTEGER PRIMARY KEY CHECK(id=1),scope TEXT NOT NULL,policy TEXT NOT NULL,
          generation INTEGER NOT NULL,checkpoint TEXT NOT NULL,version INTEGER NOT NULL,
          owner TEXT,token INTEGER NOT NULL,until_ms INTEGER NOT NULL);
        CREATE TABLE fence_consumed(kind TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(kind,value));`);
      db.prepare('INSERT INTO ledger VALUES(1,0,?)').run(serialize({
        accounting:emptyDailyLedger(),cursor:new Map(),payments:new Map(),
      }));
      db.prepare('INSERT INTO fence VALUES(1,?,?,1,?,?,NULL,0,0)').run(
        policy.scope,JSON.stringify(policy.keys),checkpoint.sha256,checkpoint.version);
      db.prepare('INSERT INTO fence_consumed VALUES(?,?)').run('witness-challenge',firstBundle.nonce);
      for(const table of ['ledger','fence','fence_consumed'])protect(db,table);
    });
  } finally {db.close();}
}

export function openFencedLedger(path,policy,pin) {
  if(!existsSync(path))throw Error('Fenced journal not initialized');
  policy=structuredClone(policy);
  const {identity,schema}=pin??{};
  if(fileIdentity(path)!==identity)throw Error('Journal file replaced');
  const db=new DatabaseSync(path,{enableForeignKeyConstraints:true});
  db.exec('PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000');
  const atomic=guarded(db);
  const control=()=>{
    if(fileIdentity(path)!==identity||schemaHash(db)!==schema)throw Error('Journal identity or schema changed');
    const row=db.prepare('SELECT * FROM fence WHERE id=1').get();
    if(!row||row.scope!==policy.scope||row.policy!==JSON.stringify(policy.keys)||
       db.prepare("SELECT 1 FROM sqlite_master WHERE name='space_restore_guard'").get()){
      throw Error('Wrong fence scope or review-only journal');
    }
    return row;
  };
  const load=()=>{
    const row=db.prepare('SELECT revision,state FROM ledger WHERE id=1').get();
    return {revision:row.revision,state:deserialize(row.state)};
  };
  const consume=(kind,value)=>{
    if(typeof value!=='string'||!value)throw Error('Invalid consumption identifier');
    db.prepare('INSERT INTO fence_consumed VALUES(?,?)').run(kind,value);
  };
  function check(lease,row=control()){
    if(!lease||row.generation!==lease.generation||row.token!==lease.token||row.owner!==lease.owner||
        row.checkpoint!==lease.checkpoint||row.version!==lease.version||row.until_ms<=now()){
      throw Error('Stale funding fence or expired lease');
    }
    return row;
  }
  try{control();}catch(error){db.close();throw error;}
  return Object.freeze({
    load,
    assertLease(lease){check(lease);},
    acquire(owner,durationMs){
      if(typeof owner!=='string'||!owner||!Number.isSafeInteger(durationMs)||durationMs<1||durationMs>60000) {
        throw Error('Invalid local lease');
      }
      return atomic(()=>{
        const row=control();
        if(row.until_ms>now())throw Error('Funding lease already held');
        const token=row.token+1;
        db.prepare('UPDATE fence SET owner=?, token=?, until_ms=? WHERE id=1').run(owner,token,now()+durationMs);
        return Object.freeze({owner,token,generation:row.generation,checkpoint:row.checkpoint,version:row.version});
      });
    },
    advance(bundle){
      return atomic(()=>{
        const next=verifyWitnessBundle(policy,bundle);
        const row=control();
        const {state}=load();
        if([...state.financeTransactions?.values()??[]].some(entry=>
          ['SIGNED_PENDING','CONFLICT_PENDING'].includes(entry.status)))throw Error('Unresolved Finance approval blocks activation');
        if(state.financeCutover)throw Error('Finance cutover cannot activate without atomic witness coordination');
        if(next.version!==row.version+1)throw Error('Nonconsecutive checkpoint');
        consume('witness-challenge',bundle.nonce);
        db.prepare('UPDATE fence SET checkpoint=?,version=?,generation=generation+1,token=token+1,owner=NULL,until_ms=0 WHERE id=1')
          .run(next.sha256,next.version);
      });
    },
    mutate(lease,operation,task){
      if(!checks.includes(operation))throw Error('Unknown Space mutation');
      return atomic(()=>{
        const row=check(lease);
        const {state,revision}=load();
        if(operation==='finance-sign'&&state.financeCutover)throw Error('Finance issuance frozen');
        const value=task(state,{consume,generation:row.generation});
        if(value&&typeof value.then==='function')throw Error('Asynchronous Space mutation');
        db.prepare('UPDATE ledger SET revision=?, state=? WHERE id=1').run(revision+1,serialize(state));
        check(lease);
        return value;
      });
    },
    close:()=>db.close(),
  });
}
