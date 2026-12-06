// SPDX-License-Identifier: MIT
import {DatabaseSync} from 'node:sqlite';

// Deterministic API fixture. SQLite persistence models the CAS state, not Raft or TTL delivery.
export function mockEtcd(path) {
  const db=new DatabaseSync(path);
  db.exec('CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY,value TEXT,mod_revision INTEGER,lease TEXT);'+
    'CREATE TABLE IF NOT EXISTS clock(id INTEGER PRIMARY KEY,rev INTEGER,next INTEGER);'+
    'INSERT OR IGNORE INTO clock VALUES(1,1,1)');
  const read=key=>db.prepare('SELECT * FROM kv WHERE key=?').get(key);
  const clock=()=>db.prepare('SELECT * FROM clock').get();
  return {
    async call(path,body){
      if(path==='/v3/kv/range'){
        const row=read(body.key);
        return {header:{revision:String(clock().rev)},kvs:row?[{...row,mod_revision:String(row.mod_revision)}]:[]};
      }
      if(path==='/v3/lease/grant')return {ID:String(db.prepare('UPDATE clock SET next=next+1 RETURNING next').get().next)};
      if(path!=='/v3/kv/txn')throw Error('Unexpected fixture endpoint');
      db.exec('BEGIN IMMEDIATE');
      try {
        const succeeded=body.compare.every(c=>{
          const item=read(c.key);
          return String(c.target==='MOD'?item?.mod_revision??0:item?1:0)===(c.mod_revision??c.version);
        });
        if(succeeded){
          db.exec('UPDATE clock SET rev=rev+1');
          for(const {request_put:p} of body.success)
            db.prepare('INSERT OR REPLACE INTO kv VALUES(?,?,?,?)').run(p.key,p.value,clock().rev,p.lease??null);
        }
        db.exec('COMMIT');
        return {succeeded,header:{revision:String(clock().rev)}};
      } catch(error){db.exec('ROLLBACK');throw error;}
    },
    expire(){db.exec('DELETE FROM kv WHERE lease IS NOT NULL');},
    close(){db.close();},
  };
}
