"""Exercise the original Ed25519 and external witness modules against a real SDK journal."""
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
import backup_restore
from checkpoint_store import CheckpointStore
from integrated_restore import IntegratedRestore
from signed_restore import message
from space_restore import snapshot, restore, witness

directory, source, scope = sys.argv[1:]
root = Path(directory)
keys = [Ed25519PrivateKey.generate() for _ in range(4)]
public = [key.public_key().public_bytes_raw() for key in keys]
store = CheckpointStore(root/'checkpoint-store.sqlite', 'space-local', public[:2], initialize=True)
gate = IntegratedRestore(store, public[2:])
backup = root/'review-backup.sqlite'
digest = snapshot(source, backup, scope)
before = dict(deployment='space-local', version=1, sha256=digest)
current = dict(before, version=2)
old_signatures = [key.sign(message(before)) for key in keys[:2]]
current_signatures = [key.sign(message(current)) for key in keys[:2]]
store.advance(before, old_signatures)
store.advance(current, current_signatures)
paths = [root/'witness-a.json',root/'witness-b.json']

def configure(index, checkpoint=current, **behavior):
    path = paths[index]
    path.touch(mode=0o600, exist_ok=True)
    path.write_text(json.dumps(dict(checkpoint=checkpoint,key=keys[index+2].private_bytes_raw().hex(),**behavior)))

def rejects(label, fn, expected):
    try:
        fn()
    except expected:
        print('PASS '+label, flush=True)
    else:
        raise AssertionError('Unexpected restore: '+label)

configure(0)
configure(1)
providers = [witness(path) for path in paths]
def run(checkpoint=current, signatures=current_signatures, providers=providers, name='restored.sqlite'):
    return restore(backup, root/name, scope, gate, checkpoint=checkpoint, signatures=signatures, providers=providers)

rejects('older signed checkpoint rejected against current external version',
        lambda: run(before,old_signatures), ValueError)
configure(1,before)
rejects('independent witness checkpoint disagreement', run, ValueError)
configure(1,delay=2)
rejects('witness timeout', run, subprocess.TimeoutExpired)
configure(1,age=25)
rejects('expired witness authentication', run, ValueError)
configure(1)
attempts = 0
def changing(nonce):
    global attempts
    attempts += 1
    if attempts == 2:
        configure(1,dict(current,version=3))
    return providers[1](nonce)
rejects('checkpoint changed during restore; no published target',
        lambda: run(providers=[providers[0],changing]), ValueError)
assert not (root/'restored.sqlite').exists()

configure(1)
rejects('unsigned or duplicated checkpoint signatures',
        lambda: run(signatures=[current_signatures[0]]*2), InvalidSignature)
with backup_restore.connect_ro(backup) as db:
    rejects('old relational validator rejects Space schema', lambda: backup_restore.check(db), ValueError)
result = run()
assert result == dict(sha256=digest,retryAllowed=False,activationAllowed=False)
assert backup_restore.digest(root/'restored.sqlite') == digest
with sqlite3.connect(root/'restored.sqlite') as db:
    assert db.execute('SELECT scope,mode FROM space_restore_guard').fetchone() == (scope,'REVIEW_ONLY')
print('PASS A-04.21 signs and restores the exact Space journal through two isolated process witnesses',flush=True)

print('RESTORED_SHA256 '+digest,flush=True)
