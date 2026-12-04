"""New integration tests. Witnesses are distinct operating-system processes."""
import hashlib
import os
from pathlib import Path
import secrets
import select
import signal
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from checkpoint_store import CheckpointStore
from external_witness import witness_message
from integrated_restore import IntegratedRestore
from restore_http import LocalHttpRestore, http_witness
from signed_restore import message
from space_restore import snapshot

HERE = Path(__file__).resolve().parent
SCOPE = '31337:0x' + '11'*20 + ':0x' + '22'*32


class TestHttpWitnesses(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.keys = [Ed25519PrivateKey.generate() for _ in range(4)]
        self.public = [k.public_key().public_bytes_raw() for k in self.keys]
        self.store = CheckpointStore(self.root/'coordinator.db', 'space-local', self.public[:2], initialize=True)
        self.stores = []
        self.workers = []
        self.keys_paths = []
        self.urls = []
        self.addCleanup(self.stop_workers)
        self.backup = self.root/'backup.db'
        source = self.root/'source.db'
        subprocess.run(['node','--input-type=module','-e',
                        "import {openLedger} from '../../lqc-creator-space-04/app/ledger.mjs'; openLedger(process.argv[1]).close();",
                        str(source)], cwd=HERE, check=True, capture_output=True)
        digest = snapshot(source, self.backup, SCOPE)
        self.first = dict(deployment='space-local', version=1, sha256=digest)
        self.store.advance(self.first, self.sign(self.first))
        for i in range(2):
            root = self.root/f'witness-{i}'
            root.mkdir(mode=0o700)
            keyfile = root/'witness.key'
            fd = os.open(keyfile, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            with os.fdopen(fd, 'wb') as key:
                key.write(self.keys[i+2].private_bytes_raw())
            self.keys_paths.append(keyfile)
            store = CheckpointStore(root/'checkpoint.db', 'space-local', self.public[:2], initialize=True)
            store.advance(self.first, self.sign(self.first))
            self.stores.append(store)
            self.workers.append(None)
            self.urls.append(None)
            self.start(i)
        self.local = LocalHttpRestore(self.store, self.public[2:], self.urls, timeout=.3)

    def start(self, i):
        args=[sys.executable, '-B', str(HERE/'witness_http.py'), str(self.stores[i].path), 'space-local',
              *(k.hex() for k in self.public[:2]), '--key', str(self.keys_paths[i])]
        worker=subprocess.Popen(args, cwd=HERE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.workers[i]=worker
        if not select.select([worker.stdout], [], [], 5)[0]:
            raise RuntimeError('witness startup timeout')
        port=worker.stdout.readline().strip()
        if not port.isdecimal():
            raise RuntimeError('witness startup failed')
        self.urls[i]=f'http://127.0.0.1:{port}'

    def stop(self,i):
        worker=self.workers[i]
        if worker is None:
            return
        if worker.poll() is None:
            worker.kill()
        worker.communicate(timeout=5)
        self.workers[i]=None

    def stop_workers(self):
        for i in range(len(self.workers)):
            self.stop(i)

    def sign(self, checkpoint):
        return [k.sign(message(checkpoint)) for k in self.keys[:2]]

    def run_restore(self, name='restored.db'):
        return self.local.restore(self.backup,self.root/name,SCOPE,self.first,self.sign(self.first))

    def test_signed_restore_and_read_only_marker(self):
        result=self.run_restore()
        self.assertEqual(result,dict(sha256=self.first['sha256'],retryAllowed=False,activationAllowed=False))
        out=self.root/'restored.db'
        self.assertEqual(hashlib.sha256(out.read_bytes()).hexdigest(),self.first['sha256'])
        with sqlite3.connect(out.as_uri()+'?mode=ro',uri=True) as db:
            self.assertEqual(db.execute('SELECT scope,mode FROM space_restore_guard').fetchone(),(SCOPE,'REVIEW_ONLY'))
            with self.assertRaises(sqlite3.OperationalError):
                db.execute('DELETE FROM ledger')

    def test_monotonic_checkpoint_and_restart_keep_nonce_consumed(self):
        second=dict(self.first,version=2)
        self.stores[0].advance(second,self.sign(second))
        conflicting=dict(second,sha256='ff'*32)
        for old in (self.first,conflicting):
            with self.assertRaises(ValueError):
                self.stores[0].advance(old,self.sign(old))
        old_url=self.urls[0]
        nonce=secrets.token_hex(32)
        self.assertEqual(http_witness(old_url)(nonce)['checkpoint'],second)
        self.stop(0)
        self.start(0)
        request=http_witness(self.urls[0])
        with self.assertRaisesRegex(ValueError,'refused'):
            request(nonce)
        self.assertEqual(request(secrets.token_hex(32))['checkpoint'],second)

    def test_dual_signed_checkpoint_rejects_duplicate_key_and_witness_mismatch(self):
        second=dict(self.first,version=2)
        with self.assertRaises(InvalidSignature):
            self.stores[1].advance(second,[self.sign(second)[0]]*2)
        self.stores[1].advance(second,self.sign(second))
        with self.assertRaisesRegex(ValueError,'witness mismatch'):
            self.run_restore()
        self.assertFalse((self.root/'restored.db').exists())

    def test_http_timeout_from_stopped_process(self):
        self.workers[1].send_signal(signal.SIGSTOP)
        try:
            with self.assertRaises(TimeoutError):
                self.run_restore()
        finally:
            self.workers[1].send_signal(signal.SIGCONT)
        self.assertFalse((self.root/'restored.db').exists())

    def test_actual_http_response_replay_expiry_and_signature_tamper(self):
        nonce=secrets.token_hex(32)
        first=http_witness(self.urls[0])(nonce)
        gate=IntegratedRestore(self.store,self.public[2:])
        with self.assertRaisesRegex(ValueError,'witness mismatch'):
            gate.attest(self.first,[lambda _:first,self.local.providers[1]])
        expired=IntegratedRestore(self.store,self.public[2:],clock=lambda:first['expires'])
        with patch('integrated_restore.secrets.token_hex',return_value=nonce):
            with self.assertRaisesRegex(ValueError,'witness mismatch'):
                expired.attest(self.first,[lambda _:first,self.local.providers[1]])
        def forged(challenge):
            result=self.local.providers[0](challenge)
            result['signature']=bytes([result['signature'][0]^1])+result['signature'][1:]
            return result
        with self.assertRaises(InvalidSignature):
            gate.attest(self.first,[forged,self.local.providers[1]])
        payload=witness_message(first['checkpoint'],nonce,first['issued'],first['expires'])
        self.keys[2].public_key().verify(first['signature'],payload)

    def test_checkpoint_advances_between_http_verification_rounds(self):
        original=self.local.providers
        attempts=0
        def changing(challenge):
            nonlocal attempts
            attempts+=1
            if attempts==2:
                new=dict(self.first,version=2)
                self.stores[0].advance(new,self.sign(new))
            return original[0](challenge)
        self.local.providers=(changing,original[1])
        with self.assertRaisesRegex(ValueError,'witness mismatch'):
            self.run_restore()
        self.assertFalse((self.root/'restored.db').exists())

    def test_concurrent_restore_refused_across_processes(self):
        lock=self.root/'coordinator.db.restore-lock'
        worker=subprocess.Popen([sys.executable,'-c',
            'import fcntl,os,sys,time; fd=os.open(sys.argv[1],os.O_CREAT|os.O_RDWR,0o600); '
            'fcntl.flock(fd,fcntl.LOCK_EX); print("ready",flush=True); time.sleep(30)',str(lock)],
            stdout=subprocess.PIPE,text=True)
        try:
            self.assertTrue(select.select([worker.stdout],[],[],5)[0])
            self.assertEqual(worker.stdout.readline().strip(),'ready')
            with self.assertRaisesRegex(ValueError,'restore already active'):
                self.run_restore('second.db')
            self.assertFalse((self.root/'second.db').exists())
        finally:
            worker.kill()
            worker.communicate(timeout=5)
        self.assertFalse(self.run_restore()['activationAllowed'])

    def test_wrong_or_duplicate_witness_keys_and_endpoints_refused(self):
        with self.assertRaises(ValueError):
            LocalHttpRestore(self.store,self.public[2:],[self.urls[0]]*2)
        with self.assertRaises(ValueError):
            LocalHttpRestore(self.store,[self.public[2]]*2,self.urls)
        gate=LocalHttpRestore(self.store,list(reversed(self.public[2:])),self.urls)
        with self.assertRaises(InvalidSignature):
            gate.restore(self.backup,self.root/'wrong.db',SCOPE,self.first,self.sign(self.first))
        self.assertFalse((self.root/'wrong.db').exists())


if __name__ == '__main__':
    unittest.main(verbosity=2)
