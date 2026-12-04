"""New coverage across real loopback witness restore and local write fencing."""
import hashlib
import json
import sqlite3
import unittest
from pathlib import Path
import test_fencing


class TestIntegratedBoundary(unittest.TestCase):
    def setUp(self):
        self.f = test_fencing.TestFencing()
        self.addCleanup(self.f.doCleanups)
        self.f.setUp()

    def test_restore_receipt_cannot_be_used_as_write_permission(self):
        f=self.f
        self.assertEqual(f.boundary.view()['phase'],'ACTIVE')  # Only the old synthetic writer.
        self.assertEqual(f.worker('acquire','restored','reviewer',3000).returncode,1)
        with sqlite3.connect(f.restored.as_uri()+'?mode=ro',uri=True) as db:
            self.assertEqual(db.execute('SELECT mode FROM space_restore_guard').fetchone(),('REVIEW_ONLY',))
        self.assertEqual(hashlib.sha256(f.restored.read_bytes()).hexdigest(),f.env.first['sha256'])

    def test_two_witness_activation_does_not_bypass_effect_fence(self):
        f=self.f
        authorization=f.request()
        f.activate(authorization)
        current=f.boundary.acquire('restored','writer',5000)
        f.grant('approval-case')
        self.assertEqual(f.worker('write','restored','writer',current-1,'approval-case').returncode,1)
        self.assertEqual(f.worker('write','restored','writer',current,'approval-case').returncode,0)
        self.assertEqual(f.worker('write','restored','writer',current,'approval-case').returncode,1)
        # A successful synthetic write occurs in the fenced central database only.
        self.assertEqual(hashlib.sha256(f.restored.read_bytes()).hexdigest(),f.env.first['sha256'])


if __name__=='__main__':
    unittest.main(verbosity=2)
