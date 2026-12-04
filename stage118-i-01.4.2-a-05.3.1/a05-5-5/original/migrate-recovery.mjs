import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {realpathSync} from 'node:fs';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const cols='token,txkey,evidence_hash,consumed_at,expiry';
// Source must be offline, checkpointed and independently attested before migration.
export function snapshot(path){const db=new DatabaseSync(path,{readOnly:true});try{db.exec('BEGIN');const policy=db.prepare('SELECT hash FROM recovery_policy WHERE id=1').get()?.hash;const rows=db.prepare(`SELECT ${cols} FROM recovery_consumed ORDER BY token`).all();db.exec('COMMIT');return {policy,rows,hash:hash([policy,rows])}}finally{db.close()}}
export function migrate(source,target,{expectedHash,expectedPolicy}){
 if(realpathSync(source)===realpathSync(target))throw Error('same database');
 const s=snapshot(source);if(!/^[a-f0-9]{64}$/.test(expectedHash)||s.hash!==expectedHash||s.policy!==expectedPolicy||!/^[a-f0-9]{64}$/.test(expectedPolicy))throw Error('source attestation mismatch');
 const db=new DatabaseSync(target);try{db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
 try{if(db.prepare('SELECT hash FROM recovery_policy WHERE id=1').get()?.hash!==expectedPolicy)throw Error('target policy mismatch');let inserted=0;
 for(const r of s.rows){if(typeof r.token!=='string'||!r.token||!/^([1-9][0-9]*):0x[a-f0-9]{64}$/.test(r.txkey)||!/^[a-f0-9]{64}$/.test(r.evidence_hash)||!Number.isSafeInteger(r.consumed_at)||!Number.isSafeInteger(r.expiry)||r.consumed_at<0||r.expiry<=r.consumed_at)throw Error('invalid row');
 const h=db.prepare('SELECT chain,txhash FROM handoffs WHERE token=?').get(r.token);const state=db.prepare('SELECT state FROM reservations WHERE token=?').get(r.token)?.state;if(!h||`${h.chain}:${h.txhash}`!==r.txkey)throw Error('handoff mismatch');
 const old=db.prepare(`SELECT ${cols} FROM recovery_consumed WHERE token=?`).get(r.token);
 if(old){if(hash(old)!==hash(r)||state!=='FINALIZED_REVERT_REVIEWED')throw Error('conflicting record');continue}
 if(state!=='FINALIZED_REVERT')throw Error('invalid state');
 db.prepare('INSERT INTO recovery_consumed VALUES(?,?,?,?,?)').run(r.token,r.txkey,r.evidence_hash,r.consumed_at,r.expiry);
 if(db.prepare("UPDATE reservations SET state='FINALIZED_REVERT_REVIEWED' WHERE token=? AND state='FINALIZED_REVERT'").run(r.token).changes!==1)throw Error('transition failed');inserted++;
 }
 db.exec('COMMIT');return {inserted,total:s.rows.length,retryAllowed:false};
 }catch(e){db.exec('ROLLBACK');throw e}}finally{db.close()}
}
