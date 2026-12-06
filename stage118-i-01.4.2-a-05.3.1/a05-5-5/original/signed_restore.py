"""Offline restore gate. Trusted latest checkpoint and keys must come from independent protected storage, not the backup bundle."""
import re, json
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from backup_restore import restore

def message(checkpoint):
    if type(checkpoint) is not dict or set(checkpoint) != {'deployment','version','sha256'}: raise ValueError('checkpoint schema')
    d,v,h=(checkpoint[k] for k in ('deployment','version','sha256'))
    if not isinstance(d,str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}',d): raise ValueError('deployment')
    if type(v) is not int or not 1<=v<=2**63-1: raise ValueError('version')
    if not isinstance(h,str) or not re.fullmatch('[0-9a-f]{64}',h): raise ValueError('hash')
    return b'LQC_BACKUP_RESTORE_V1\0'+json.dumps(checkpoint,sort_keys=True,separators=(',',':')).encode('ascii')

def restore_signed(source,dest,*,checkpoint,signatures,trusted_keys,trusted_latest):
    payload=message(checkpoint)
    if payload!=message(trusted_latest): raise ValueError('not latest trusted checkpoint')
    keys=tuple(trusted_keys); sigs=tuple(signatures)
    if len(keys)!=2 or len(sigs)!=2 or any(type(k) is not bytes or len(k)!=32 for k in keys) or keys[0]==keys[1]: raise ValueError('independent keys required')
    for key,sig in zip(keys,sigs):
        if type(sig) is not bytes or len(sig)!=64: raise ValueError('signature format')
        Ed25519PublicKey.from_public_bytes(key).verify(sig,payload)
    return restore(source,dest,latest_checkpoint=checkpoint['sha256'])
