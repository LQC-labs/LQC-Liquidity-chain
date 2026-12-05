"""New cross-process tests over the existing HTTP witness test environment."""
import hashlib
import json
import select
import signal
import sqlite3
import subprocess
import sys
import time
import unittest
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from coordinator import attest_current
from fencing import Boundary,payload
import test_http
from test_http import SCOPE
from pathlib import Path
HERE = Path(__file__).resolve().parent


class TestFencing(unittest.TestCase):
    def setUp(self):
        # Reuse provisioning and cleanup, run none of the previous assertions.
        self.env=test_http.TestHttpWitnesses()
        self.addCleanup(self.env.doCleanups)
        self.env.setUp()
        self.root=self.env.root
        path=self.root/'write-boundary.db'
        self.boundary=Boundary(path,self.env.public[:2])
        self.boundary.initialize(SCOPE,self.env.first,self.env.public[2:],'old')
        self.restored=self.root/'candidate.db'
        self.env.run_restore(self.restored.name)
        self.boundary.add_review('restored',self.env.first)
        self.observation=dict(checkpoint=self.env.first,scope=SCOPE,key_epoch=1,
            authority='LOCAL_SYNTHETIC_MATCH',vault='LOCAL_SYNTHETIC_MATCH',receipts='LOCAL_SYNTHETIC_MATCH',
            pending=0,block='0x'+'33'*32)
        self.arguments=[str(path),*(k.hex() for k in self.env.public[:2])]

    def sign(self, kind, *data):
        return [key.sign(payload(kind,*data)) for key in self.env.keys[:2]]

    def request(self, evidence=None):
        self.boundary.disable()
        self.boundary.stage('restored',evidence or self.observation,'first-request')
        state=self.boundary.view()
        return dict(pending=json.loads(state['request']),fence=state['fence'],expires=self.boundary.now()+5000)

    def attest(self, observation=None):
        return attest_current(self.env.store,self.env.urls,lambda:observation or self.observation)

    def worker(self, command, *args):
        return subprocess.run([sys.executable,'-B','worker.py',command,*self.arguments,*map(str,args)],
                              cwd=HERE,capture_output=True,text=True,timeout=4)

    def activate(self, authorization=None):
        auth=authorization or self.request()
        self.boundary.activate(auth,self.sign('activate',auth),self.attest())

    def grant(self, effect, approval=None, recovery=None, reservation=None):
        r=self.boundary.view()
        record=dict(effect=effect,generation=r['generation'],fence=r['fence'],approval=approval or effect,
                    recovery=recovery or effect,reservation=reservation or effect,expires=r['until'],
                    scope=r['scope'],checkpoint=json.loads(r['checkpoint']),key_epoch=r['key_epoch'])
        self.boundary.grant(record,self.sign('effect',record))
        return record

    def test_independent_approval_and_single_generation(self):
        old=int(self.worker('acquire','old','a',5000).stdout)
        auth=self.request()
        self.assertEqual(self.boundary.view()['phase'],'ACTIVATION_PENDING')
        self.assertEqual(self.worker('write','old','a',old,'late').returncode,1)
        sig=self.sign('activate',auth)
        with self.assertRaises(InvalidSignature):
            self.boundary.activate(auth,[sig[0]]*2,self.attest())
        self.activate(auth)
        token=int(self.worker('acquire','restored','b',5000).stdout)
        self.assertGreater(token,old)
        self.assertEqual(self.worker('acquire','old','a',5000).returncode,1)
        self.grant('first')
        self.assertEqual(self.worker('write','restored','b',token,'first').returncode,0)
        with self.assertRaises(ValueError):
            self.activate(auth)
        self.assertEqual(hashlib.sha256(self.restored.read_bytes()).hexdigest(),self.env.first['sha256'])
        with sqlite3.connect(self.restored.as_uri()+'?mode=ro',uri=True) as db:
            self.assertEqual(db.execute('SELECT mode FROM space_restore_guard').fetchone(),('REVIEW_ONLY',))

    def test_expired_lease_and_disconnected_delayed_coordinator(self):
        first=int(self.worker('acquire','old','a',300).stdout)
        self.grant('expired')
        time.sleep(.35)
        self.assertEqual(self.worker('write','old','a',first,'expired').returncode,1)
        second=int(self.worker('acquire','old','b',3000).stdout)
        self.assertGreater(second,first)
        self.assertEqual(self.worker('write','old','a',first,'delayed').returncode,1)
        self.grant('valid')
        self.assertEqual(self.worker('write','old','b',second,'valid').returncode,0)

    def test_simultaneous_coordinators_get_only_one_fence(self):
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=2) as executor:
            results=list(executor.map(lambda owner: self.worker('acquire','old',owner,3000), ('a','b')))
        self.assertEqual(sorted(result.returncode for result in results),[0,1])
        self.assertTrue(any('active lease unavailable' in result.stdout for result in results))

    def test_process_death_rolls_back_uncommitted_write_and_lock(self):
        child=subprocess.Popen([sys.executable,'-B','worker.py','hold',*self.arguments],
                               cwd=HERE,stdout=subprocess.PIPE,text=True)
        try:
            self.assertTrue(select.select([child.stdout],[],[],4)[0])
            self.assertEqual(child.stdout.readline().strip(),'LOCKED')
        finally:
            child.kill()
            child.communicate(timeout=4)
        with self.boundary.atomic() as db:
            self.assertIsNone(db.execute("SELECT 1 FROM consumed WHERE identifier='uncommitted'").fetchone())
        self.assertEqual(self.worker('acquire','old','after-crash',3000).returncode,0)

    def test_old_effect_authorization_cannot_replay_across_generation(self):
        token=self.boundary.acquire('old','a',5000)
        self.grant('old','a','b','c')
        unused=self.grant('old-unused')
        self.boundary.write('old','a',token,effect='old',approval='a',recovery='b',reservation='c')
        self.activate()
        token=self.boundary.acquire('restored','b',5000)
        for approval,recovery,reservation in [('a','b2','c2'),('a2','b','c2'),('a2','b2','c')]:
            with self.assertRaisesRegex(ValueError,'duplicate'):
                self.grant('new',approval,recovery,reservation)
        with self.assertRaisesRegex(ValueError,'context changed'):
            self.boundary.grant(unused,self.sign('effect',unused))
        self.assertEqual(self.worker('write','restored','b',token,'old-unused').returncode,1)
        self.grant('new','a2','b2','c2')
        self.boundary.write('restored','b',token,effect='new',approval='a2',recovery='b2',reservation='c2')
        with self.assertRaisesRegex(ValueError,'duplicate'):
            self.boundary.write('restored','b',token,effect='new',approval='a2',recovery='b2',reservation='c2')

    def test_checkpoint_change_and_pending_receipt_block_activation(self):
        newer=dict(self.env.first,version=2)
        pending=dict(self.observation,pending=1)
        self.boundary.disable()
        with self.assertRaisesRegex(ValueError,'reconciliation'):
            self.boundary.stage('restored',pending,'pending')
        self.boundary.stage('restored',self.observation,'stable')
        state=self.boundary.view()
        auth=dict(pending=json.loads(state['request']),fence=state['fence'],expires=self.boundary.now()+5000)
        with self.assertRaisesRegex(ValueError,'evidence changed'):
            self.boundary.activate(auth,self.sign('activate',auth),self.attest(dict(self.observation,receipts='MISMATCH')))
        self.env.stores[1].advance(newer,self.env.sign(newer))
        with self.assertRaisesRegex(ValueError,'witness mismatch'):
            self.activate(auth)
        self.boundary.advance(newer,self.env.sign(newer))
        with self.assertRaisesRegex(ValueError,'not pending'):
            self.activate(auth)

    def test_partition_during_activation_never_restores_write_lease(self):
        auth=self.request()
        witness=self.env.workers[1]
        witness.send_signal(signal.SIGSTOP)
        try:
            with self.assertRaises(TimeoutError):
                self.activate(auth)
        finally:
            witness.send_signal(signal.SIGCONT)
        self.assertEqual(self.boundary.view()['phase'],'ACTIVATION_PENDING')
        self.assertEqual(self.worker('acquire','restored','isolated',1000).returncode,1)
        expired=dict(auth,expires=self.boundary.now())
        with self.assertRaisesRegex(ValueError,'expired'):
            self.activate(expired)

    def test_key_rotation_revokes_old_witness_and_activation(self):
        auth=self.request()
        keys=[Ed25519PrivateKey.generate().public_key().public_bytes_raw() for _ in range(2)]
        args=(SCOPE,self.env.first,1,self.boundary._encode_keys(keys))
        self.boundary.rotate(keys,1,self.sign('rotate',*args))
        with self.assertRaisesRegex(ValueError,'not pending'):
            self.activate(auth)
        self.observation['key_epoch']=2
        self.boundary.stage('restored',self.observation,'rotated')
        state=self.boundary.view()
        new_auth=dict(pending=json.loads(state['request']),fence=state['fence'],expires=self.boundary.now()+5000)
        with self.assertRaises(InvalidSignature):
            self.activate(new_auth)
        old=self.env.public[2:]
        with self.assertRaisesRegex(ValueError,'retired'):
            self.boundary.rotate(old,2,self.sign('rotate',SCOPE,self.env.first,2,self.boundary._encode_keys(old)))


if __name__=='__main__':
    unittest.main(verbosity=2)
