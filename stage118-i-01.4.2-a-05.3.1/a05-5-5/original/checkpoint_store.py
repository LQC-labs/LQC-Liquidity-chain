"""Local monotonic checkpoint witness. Requires independently protected storage.
No automatic initialization on open, no key rotation, no retry authorization.
"""
import sqlite3, json, os
from pathlib import Path
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from signed_restore import message, restore_signed

class CheckpointStore:
    def __init__(self,path,deployment,keys,*,initialize=False):
        self.path=Path(path); self.deployment=deployment; self.keys=tuple(keys)
        if len(self.keys)!=2 or self.keys[0]==self.keys[1] or any(type(k) is not bytes or len(k)!=32 for k in self.keys): raise ValueError('keys')
        message(dict(deployment=deployment,version=1,sha256='0'*64))
        if initialize:
            fd=os.open(self.path,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600); os.close(fd)
        with self.connect() as db:
            if initialize:
                db.execute('CREATE TABLE policy(deployment TEXT NOT NULL, k1 BLOB NOT NULL,k2 BLOB NOT NULL)')
                db.execute('INSERT INTO policy VALUES(?,?,?)',(deployment,*self.keys))
                db.execute('CREATE TABLE history(version INTEGER PRIMARY KEY, payload TEXT NOT NULL,s1 BLOB NOT NULL,s2 BLOB NOT NULL)')
            self.policy(db)
    def connect(self):
        db=sqlite3.connect(self.path.resolve().as_uri()+'?mode=rw',uri=True,isolation_level=None,timeout=5)
        db.execute('PRAGMA synchronous=FULL'); return db
    def policy(self,db):
        if db.execute('SELECT * FROM policy').fetchall()!=[(self.deployment,*self.keys)]: raise ValueError('policy mismatch')
    def verify(self,c,sigs):
        p=message(c); sigs=tuple(sigs)
        if c['deployment']!=self.deployment or len(sigs)!=2: raise ValueError('deployment/signatures')
        for k,s in zip(self.keys,sigs):
            if type(s) is not bytes or len(s)!=64: raise ValueError('signature format')
            Ed25519PublicKey.from_public_bytes(k).verify(s,p)
        return sigs
    def latest(self,db):
        self.policy(db)
        last=None
        for v,p,s1,s2 in db.execute('SELECT * FROM history ORDER BY version'):
            c=json.loads(p); self.verify(c,(s1,s2))
            if c['version']!=v or v!=(1 if last is None else last['version']+1): raise ValueError('history gap')
            last=c
        return last
    def advance(self,c,sigs):
        c=dict(c); sigs=self.verify(c,sigs)
        db=self.connect()
        try:
            db.execute('BEGIN IMMEDIATE'); last=self.latest(db)
            if last==c: db.commit(); return False
            if c['version']!=(1 if last is None else last['version']+1): raise ValueError('nonconsecutive version')
            db.execute('INSERT INTO history VALUES(?,?,?,?)',(c['version'],json.dumps(c,sort_keys=True),*sigs)); db.commit(); return True
        finally: db.close()
    def restore(self,source,dest,*,checkpoint,signatures,external_latest):
        # Independent current witness is mandatory; local DB alone cannot detect a restored older snapshot.
        db=self.connect()
        try:
            db.execute('BEGIN IMMEDIATE'); last=self.latest(db)
            if last is None or message(last)!=message(external_latest): raise ValueError('external witness mismatch')
            result=restore_signed(source,dest,checkpoint=checkpoint,signatures=signatures,trusted_keys=self.keys,trusted_latest=last)
            db.commit(); return result
        finally: db.close()
