"""Start two existing HTTP witness processes and advance them only on test input."""
import json
import os
from pathlib import Path
import select
import subprocess
import sys
import tempfile
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from checkpoint_store import CheckpointStore
from signed_restore import message
from restore_http import LocalHttpRestore
from space_restore import snapshot

worker_path=Path(os.environ['LQC_A06_SOURCE'])/'a06-3'/'witness_http.py'
with tempfile.TemporaryDirectory(prefix='space-fencing-witness-') as temp:
    keys=[Ed25519PrivateKey.generate() for _ in range(4)]
    public=[key.public_key().public_bytes_raw() for key in keys]
    stores=[]
    workers=[]
    endpoints=[]
    coordinator=CheckpointStore(Path(temp)/'coordinator.sqlite','space-local',public[:2],initialize=True)
    checkpoint={'deployment':'space-local','version':1,'sha256':'11'*32}
    def advance(target):
        signatures=[key.sign(message(target)) for key in keys[:2]]
        for store in [coordinator,*stores]:
            store.advance(target,signatures)
        return signatures
    try:
        for i in range(2):
            root=Path(temp)/str(i)
            root.mkdir(mode=0o700)
            keyfile=root/'key'
            with os.fdopen(os.open(keyfile,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600),'wb') as f:
                f.write(keys[i+2].private_bytes_raw())
            store=CheckpointStore(root/'checkpoint.sqlite','space-local',public[:2],initialize=True)
            stores.append(store)
        advance(checkpoint)
        for store in stores:
            p=subprocess.Popen([sys.executable,'-B',str(worker_path),str(store.path),'space-local',
                *(key.hex() for key in public[:2]),'--key',str(store.path.parent/'key')],
                stdout=subprocess.PIPE,text=True)
            workers.append(p)
            if not select.select([p.stdout],[],[],5)[0]:
                raise RuntimeError('witness did not start')
            port=p.stdout.readline().strip()
            if not port.isdecimal():
                raise RuntimeError('witness did not bind')
            endpoints.append('http://127.0.0.1:'+port)
        print(json.dumps(dict(endpoints=endpoints,keys=[key.hex() for key in public[2:]])),flush=True)
        for line in sys.stdin:
            command=json.loads(line)
            if command.get('action')=='advance':
                checkpoint=dict(checkpoint,version=checkpoint['version']+1)
                advance(checkpoint)
                print(json.dumps(checkpoint),flush=True)
            elif command.get('action')=='restore':
                backup=Path(temp)/'review-backup.sqlite'
                digest=snapshot(command['source'],backup,command['scope'])
                checkpoint=dict(checkpoint,version=checkpoint['version']+1,sha256=digest)
                signatures=advance(checkpoint)
                result=LocalHttpRestore(coordinator,public[2:],endpoints).restore(
                    backup,command['destination'],command['scope'],checkpoint,signatures)
                print(json.dumps(result),flush=True)
            else:
                raise ValueError('unsupported fixture command')
    finally:
        for p in workers:
            p.kill()
            p.communicate(timeout=5)
