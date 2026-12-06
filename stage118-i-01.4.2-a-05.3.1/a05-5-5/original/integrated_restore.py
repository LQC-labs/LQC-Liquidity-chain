"""Offline restore candidate. External witnesses must be authoritative and writers stopped.
No activation or retry authority. A remote lease is not implemented.
"""
import os, secrets, tempfile, time
from pathlib import Path
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from signed_restore import message, restore_signed
from external_witness import witness_message
from backup_restore import digest

class IntegratedRestore:
    def __init__(self, store, keys, clock=time.time, monotonic=time.monotonic):
        self.store=store; self.keys=tuple(keys); self.clock=clock; self.monotonic=monotonic
        if len(self.keys)!=2 or len(set(self.keys))!=2 or any(type(k) is not bytes or len(k)!=32 for k in self.keys) or set(self.keys)&set(store.keys): raise ValueError('independent keys')
    def attest(self, checkpoint, providers):
        nonce=secrets.token_hex(32); start=int(self.clock()); tick=self.monotonic()
        expiry=start+30
        for k,p in zip(self.keys,providers):
            r=p(nonce); now=int(self.clock())
            if set(r)!={'checkpoint','challenge','issued','expires','signature'}: raise ValueError('schema')
            c,n,i,e,s=(r[x] for x in ('checkpoint','challenge','issued','expires','signature'))
            payload=witness_message(c,n,i,e)
            if n!=nonce or message(c)!=message(checkpoint) or not start<=i<=now<e or e-i>30: raise ValueError('witness mismatch')
            Ed25519PublicKey.from_public_bytes(k).verify(s,payload); expiry=min(expiry,e)
        def fresh():
            now=int(self.clock()); elapsed=self.monotonic()-tick
            if not start<=now<expiry or not 0<=elapsed<expiry-start: raise ValueError('expired witness')
        fresh(); return fresh
    def restore(self,source,dest,*,checkpoint,signatures,providers):
        checkpoint=dict(checkpoint); signatures=tuple(signatures); providers=tuple(providers)
        if len(providers)!=2 or providers[0] is providers[1]: raise ValueError('independent providers')
        dest=Path(dest)
        if dest.exists() or dest.is_symlink(): raise FileExistsError(dest)
        db=self.store.connect()
        try:
            db.execute('BEGIN IMMEDIATE'); last=self.store.latest(db)
            if last is None or message(last)!=message(checkpoint): raise ValueError('local checkpoint mismatch')
            self.attest(checkpoint,providers)
            with tempfile.TemporaryDirectory(prefix='.lqc-quarantine-',dir=dest.parent) as d:
                staged=Path(d)/'snapshot.db'
                restore_signed(source,staged,checkpoint=checkpoint,signatures=signatures,trusted_keys=self.store.keys,trusted_latest=last)
                if digest(staged)!=checkpoint['sha256']: raise ValueError('staged hash mismatch')
                fresh=self.attest(checkpoint,providers)
                for suffix in ('-wal','-shm','-journal'):
                    if Path(str(dest)+suffix).exists(): raise ValueError('destination sidecar')
                with staged.open('rb') as f: os.fsync(f.fileno())
                fresh()
                os.link(staged,dest)
                fd=os.open(dest.parent,os.O_RDONLY)
                try: os.fsync(fd)
                finally: os.close(fd)
            db.commit()
            return {'sha256':checkpoint['sha256'],'retryAllowed':False,'activationAllowed':False}
        finally: db.close()
