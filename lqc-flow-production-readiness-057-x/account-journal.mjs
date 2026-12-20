import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {existsSync,openSync,closeSync} from 'node:fs';

const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const need=(ok,code)=>{if(!ok)throw Error(code);};

// Reuse the monotonic, BEGIN IMMEDIATE fencing and conservative recovery
// pattern from 054-M / 057-B; no signed payload or private key is persisted.
export function accountJournal(path,{initialize=false,authority}){
    need(typeof authority==='string'&&authority.length>=32,'AUTHORITY_REQUIRED');
    need(initialize?!existsSync(path):existsSync(path),'JOURNAL_MISSING_OR_EXISTS');
    if(initialize)closeSync(openSync(path,'wx',0o600));
    const db=new DatabaseSync(path);
    const run=(sql,...a)=>db.prepare(sql).run(...a),get=(sql,...a)=>db.prepare(sql).get(...a),all=(sql,...a)=>db.prepare(sql).all(...a);
    const atomic=fn=>{db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}};
    try{
        db.exec('PRAGMA busy_timeout=1000; PRAGMA synchronous=FULL; PRAGMA journal_mode=WAL');
        if(initialize)atomic(()=>{
            db.exec(`CREATE TABLE head(id INTEGER PRIMARY KEY CHECK(id=1),authority TEXT NOT NULL,generation INTEGER NOT NULL,active INTEGER NOT NULL);
            CREATE TABLE requests(id TEXT PRIMARY KEY,owner TEXT NOT NULL,binding TEXT NOT NULL,domain TEXT NOT NULL,nonce TEXT NOT NULL,generation INTEGER NOT NULL,state TEXT NOT NULL,tx TEXT,
            UNIQUE(domain,nonce));`);
            run('INSERT INTO head VALUES(1,?,0,0)',digest(authority));
        });
        need(get('PRAGMA quick_check(1)').quick_check==='ok'&&get('SELECT authority FROM head').authority===digest(authority),'JOURNAL_CORRUPT');
    }catch(e){db.close();throw e;}
    const generation=atomic(()=>{
        const previous=get('SELECT generation FROM head').generation;
        need(Number.isSafeInteger(previous)&&previous<Number.MAX_SAFE_INTEGER,'GENERATION_EXHAUSTED');
        run('UPDATE head SET generation=?,active=0 WHERE id=1',previous+1);
        run("UPDATE requests SET state='RECOVERY_HOLD' WHERE state IN ('PREPARED','SENDING','SEALED','SENT','CONFIRMATION_PENDING')");
        return previous+1;
    });
    const fence=()=>{const h=get('SELECT generation,active FROM head');need(h.generation===generation&&h.active===1,'EXECUTION_FENCE_HOLD');};
    return {
        generation,
        // Called only at the explicit recovery-control boundary with fresh evidence.
        activate(verified){
            atomic(()=>{need(verified===true&&get('SELECT generation FROM head').generation===generation&&!get("SELECT 1 FROM requests WHERE state IN ('PREPARED','SENDING','SEALED','SENT','CONFIRMATION_PENDING','RECOVERY_HOLD') LIMIT 1"),'RECOVERY_APPROVAL_REQUIRED');
                run('UPDATE head SET active=1 WHERE id=1');});
        },
        prepare(binding){
            atomic(()=>{fence();need(binding.chain===97&&binding.quotaVerified===true,'CROSS_CHAIN_QUOTA_HOLD');
                run("INSERT INTO requests VALUES(?,?,?,?,?,?,'PREPARED',NULL)",binding.id,binding.owner,digest(binding),
                    [binding.chain,binding.genesis,binding.account].join(':'),binding.nonce,generation);});
        },
        claim(binding){
            atomic(()=>{fence();
                need(run("UPDATE requests SET state='SENDING' WHERE id=? AND owner=? AND binding=? AND generation=? AND state='PREPARED'",
                    binding.id,binding.owner,digest(binding),generation).changes===1,'REQUEST_REPLAY_OR_CHANGED');});
        },
        seal(binding,tx){
            atomic(()=>{fence();
                need(typeof tx==='string'&&/^0x[0-9a-f]{64}$/.test(tx),'TRANSACTION_HASH_INVALID');
                need(run("UPDATE requests SET state='SEALED',tx=? WHERE id=? AND binding=? AND generation=? AND state='SENDING' AND tx IS NULL",
                    tx,binding.id,digest(binding),generation).changes===1,'SIGNING_FENCE_HOLD');
            });
        },
        writeOnce(binding,tx,write){
            atomic(()=>{fence();
                need(run("UPDATE requests SET state='SENT' WHERE id=? AND binding=? AND generation=? AND state='SEALED' AND tx=?",
                    binding.id,digest(binding),generation,tx).changes===1,'SEND_FENCE_HOLD');
                write();
            });
        },
        result(binding,tx){
            return atomic(()=>{
                const h=get('SELECT generation,active FROM head');
                const state=h.generation===generation&&h.active===1?'CONFIRMATION_PENDING':'RECOVERY_HOLD';
                need(run("UPDATE requests SET state=? WHERE id=? AND binding=? AND generation=? AND state IN ('SENT','RECOVERY_HOLD') AND tx=?",
                    state,binding.id,digest(binding),generation,tx).changes===1,'REQUEST_RECOVERY_CONFLICT');
                return state;
            });
        },
        hold(binding){
            atomic(()=>run("UPDATE requests SET state='RECOVERY_HOLD' WHERE id=? AND binding=? AND generation=? AND state IN ('PREPARED','SENDING','SEALED','SENT')",
                binding.id,digest(binding),generation));
        },
        rows(owner){return all('SELECT id,state,tx,generation FROM requests WHERE owner=? ORDER BY id',owner);},
        close(){db.close();}
    };
}
