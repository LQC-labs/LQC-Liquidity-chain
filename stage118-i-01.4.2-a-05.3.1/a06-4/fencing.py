"""Single authoritative SQLite write boundary for a loopback simulation only."""
import hashlib
import json
import sqlite3
import time
from contextlib import contextmanager
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from signed_restore import message


def payload(kind, *values):
    return json.dumps(['LQC-SPACE-FENCE-LOCAL-v1', kind, *values],
                      separators=(',', ':'), sort_keys=True).encode()


def verify(pubkeys, data, signatures):
    if len(pubkeys) != 2 or len(signatures) != 2 or len(set(pubkeys)) != 2:
        raise ValueError('independent Ed25519 signatures required')
    for key, signature in zip(pubkeys, signatures, strict=True):
        Ed25519PublicKey.from_public_bytes(key).verify(signature, data)


class Boundary:
    def __init__(self, path, policy_keys):
        if len(policy_keys) != 2 or len(set(policy_keys)) != 2:
            raise ValueError('independent policy keys required')
        self.path = path
        self.keys = tuple(policy_keys)

    @contextmanager
    def atomic(self):
        db = sqlite3.connect(self.path, timeout=2, isolation_level=None)
        db.row_factory = sqlite3.Row
        try:
            db.execute('PRAGMA synchronous=FULL')
            db.execute('BEGIN IMMEDIATE')
            yield db
            db.commit()
        except BaseException:
            db.rollback()
            raise
        finally:
            db.close()

    def initialize(self, scope, checkpoint, witness_keys, active_generation):
        message(checkpoint)
        self._witness_keys(witness_keys)
        with self.atomic() as db:
            db.execute('CREATE TABLE control(id INTEGER PRIMARY KEY CHECK(id=1), scope TEXT, checkpoint TEXT, generation TEXT, phase TEXT, fence INTEGER, owner TEXT, until INTEGER, key_epoch INTEGER, witnesses TEXT, policy TEXT, request TEXT)')
            db.execute('CREATE TABLE generation(name TEXT PRIMARY KEY, checkpoint TEXT, phase TEXT)')
            db.execute('CREATE TABLE consumed(kind TEXT, identifier TEXT, PRIMARY KEY(kind,identifier))')
            db.execute('CREATE TABLE retired_witness(key TEXT PRIMARY KEY)')
            db.execute('CREATE TABLE effect_grants(effect TEXT PRIMARY KEY, generation TEXT, fence INTEGER, approval TEXT UNIQUE NOT NULL, recovery TEXT UNIQUE NOT NULL, reservation TEXT UNIQUE NOT NULL, expires INTEGER NOT NULL)')
            db.execute('CREATE TABLE effects(id TEXT PRIMARY KEY, generation TEXT, approval TEXT UNIQUE, recovery TEXT UNIQUE, reservation TEXT UNIQUE, fence INTEGER)')
            db.execute('INSERT INTO control VALUES (1,?,?,?,?,0,NULL,0,1,?,?,NULL)',
                       (scope, json.dumps(checkpoint), active_generation, 'ACTIVE',
                        self._encode_keys(witness_keys), self._encode_keys(self.keys)))
            db.execute('INSERT INTO generation VALUES (?,?,?)',
                       (active_generation, checkpoint['sha256'], 'ACTIVE'))

    @staticmethod
    def _encode_keys(keys):
        return json.dumps([k.hex() for k in keys])

    def _witness_keys(self, keys):
        if len(keys) != 2 or len(set(keys)) != 2 or set(keys) & set(self.keys) or any(len(k) != 32 for k in keys):
            raise ValueError('independent witness keys required')

    def state(self, db):
        r = db.execute('SELECT * FROM control WHERE id=1').fetchone()
        if r['policy'] != self._encode_keys(self.keys):
            raise ValueError('policy pin mismatch')
        return dict(r)

    def view(self):
        with self.atomic() as db:
            return self.state(db)

    @staticmethod
    def consume(db, kind, identifier):
        try:
            db.execute('INSERT INTO consumed VALUES (?,?)', (kind, identifier))
        except sqlite3.IntegrityError as exc:
            raise ValueError('approval or evidence already consumed') from exc

    @staticmethod
    def now():
        return time.monotonic_ns() // 1_000_000

    def add_review(self, generation, checkpoint):
        # This catalog entry never grants direct access to a restored file.
        with self.atomic() as db:
            db.execute('INSERT INTO generation VALUES (?,?,?)', (generation, checkpoint['sha256'], 'REVIEW_ONLY'))

    def disable(self):
        with self.atomic() as db:
            r = self.state(db)
            if r['phase'] != 'ACTIVE':
                raise ValueError('not active')
            db.execute("UPDATE generation SET phase='WRITE_DISABLED' WHERE name=?", (r['generation'],))
            db.execute("UPDATE control SET phase='WRITE_DISABLED',fence=fence+1,owner=NULL,until=0 WHERE id=1")

    def advance(self, checkpoint, signatures):
        verify(self.keys, message(checkpoint), signatures)
        with self.atomic() as db:
            r = self.state(db)
            old = json.loads(r['checkpoint'])
            if (checkpoint['deployment'] != old['deployment'] or checkpoint['version'] != old['version']+1):
                raise ValueError('checkpoint version or scope mismatch')
            if r['phase'] == 'ACTIVE':
                raise ValueError('disable writes before advancing checkpoint')
            db.execute("UPDATE generation SET phase='REVIEW_ONLY' WHERE phase='ACTIVATION_PENDING'")
            db.execute("UPDATE control SET checkpoint=?,phase='WRITE_DISABLED',request=NULL,fence=fence+1 WHERE id=1",
                       (json.dumps(checkpoint),))

    def stage(self, generation, evidence, request):
        with self.atomic() as db:
            r = self.state(db)
            checkpoint = json.loads(r['checkpoint'])
            target = db.execute('SELECT checkpoint,phase FROM generation WHERE name=?',(generation,)).fetchone()
            if (r['phase'] != 'WRITE_DISABLED' or not target or target['phase'] != 'REVIEW_ONLY'
                    or target['checkpoint'] != checkpoint['sha256'] or evidence['checkpoint'] != checkpoint
                    or evidence['scope'] != r['scope'] or evidence['key_epoch'] != r['key_epoch']
                    or evidence['authority'] != 'LOCAL_SYNTHETIC_MATCH' or evidence['vault'] != 'LOCAL_SYNTHETIC_MATCH'
                    or evidence['pending'] != 0 or evidence['receipts'] != 'LOCAL_SYNTHETIC_MATCH'
                    or evidence['block'] is None):
                raise ValueError('reconciliation or checkpoint mismatch')
            self.consume(db, 'activation-request', request)
            details = dict(generation=generation, request=request, evidence=evidence)
            db.execute("UPDATE generation SET phase='ACTIVATION_PENDING' WHERE name=?", (generation,))
            db.execute("UPDATE control SET phase='ACTIVATION_PENDING',request=? WHERE id=1", (json.dumps(details),))

    def activate(self, authorization, signatures, attest):
        """Authorize a simulated central writer, never a public payout signer."""
        verify(self.keys, payload('activate', authorization), signatures)
        with self.atomic() as db:
            r = self.state(db)
            if r['phase'] != 'ACTIVATION_PENDING':
                raise ValueError('activation not pending')
            pending = json.loads(r['request'])
            evidence = pending['evidence']
            if (authorization.get('pending') != pending or authorization.get('fence') != r['fence']
                    or authorization.get('expires',0) <= self.now()):
                raise ValueError('activation authorization changed or expired')
            # Final witness check runs while holding the authoritative write transaction.
            observed, fresh = attest(r, evidence)
            if (observed['checkpoint'] != json.loads(r['checkpoint'])
                    or observed['key_epoch'] != r['key_epoch'] or observed['evidence'] != evidence):
                raise ValueError('activation evidence changed or expired')
            self.consume(db, 'activation-signature', hashlib.sha256(payload('activate', authorization)).hexdigest())
            db.execute("UPDATE generation SET phase='ACTIVE' WHERE name=?", (pending['generation'],))
            db.execute("UPDATE control SET generation=?,phase='ACTIVE',fence=fence+1,owner=NULL,until=0,request=NULL WHERE id=1",
                       (pending['generation'],))
            fresh()
            if authorization['expires'] <= self.now():
                raise ValueError('activation authorization expired')

    def acquire(self, generation, coordinator, duration_ms):
        if not 0 < duration_ms <= 30000 or not coordinator:
            raise ValueError('invalid lease')
        with self.atomic() as db:
            r = self.state(db)
            if r['phase'] != 'ACTIVE' or r['generation'] != generation or r['until'] > self.now():
                raise ValueError('active lease unavailable')
            next_token = r['fence']+1
            db.execute('UPDATE control SET owner=?,until=?,fence=? WHERE id=1',
                       (coordinator, self.now()+duration_ms, next_token))
            return next_token

    def grant(self, record, signatures):
        """Bind even unused approval identifiers to one generation and fencing token."""
        verify(self.keys, payload('effect',record), signatures)
        with self.atomic() as db:
            r = self.state(db)
            if (r['phase'] != 'ACTIVE' or record['generation'] != r['generation']
                    or record['fence'] != r['fence'] or record['scope'] != r['scope']
                    or record['checkpoint'] != json.loads(r['checkpoint'])
                    or record['key_epoch'] != r['key_epoch']
                    or not self.now() < record['expires'] <= r['until']
                    or not all(isinstance(record[k],str) and record[k] for k in ('effect','approval','recovery','reservation'))):
                raise ValueError('effect authorization context changed')
            try:
                db.execute('INSERT INTO effect_grants VALUES (?,?,?,?,?,?,?)',
                           tuple(record[k] for k in ('effect','generation','fence','approval','recovery','reservation','expires')))
            except sqlite3.IntegrityError as exc:
                raise ValueError('duplicate approval, recovery proof or reservation') from exc

    def write(self, generation, coordinator, token, *, effect, approval, recovery, reservation):
        # The token, lease and write are checked and committed by the same authority.
        with self.atomic() as db:
            r = self.state(db)
            if (r['phase'] != 'ACTIVE' or r['generation'] != generation or r['owner'] != coordinator
                    or r['fence'] != token or r['until'] <= self.now()):
                raise ValueError('stale fencing token')
            grant = db.execute('SELECT * FROM effect_grants WHERE effect=?',(effect,)).fetchone()
            if (not grant or (grant['generation'],grant['fence'],grant['approval'],grant['recovery'],grant['reservation'])
                    != (generation,token,approval,recovery,reservation) or grant['expires'] <= self.now()):
                raise ValueError('missing, stale or mismatched effect grant')
            try:
                db.execute('INSERT INTO effects VALUES (?,?,?,?,?,?)', (effect, generation, approval, recovery, reservation, token))
            except sqlite3.IntegrityError as exc:
                raise ValueError('duplicate approval, recovery proof or reservation') from exc
            if min(r['until'],grant['expires']) <= self.now():
                raise ValueError('lease expired at write boundary')

    def rotate(self, keys, expected_epoch, signatures):
        self._witness_keys(keys)
        with self.atomic() as db:
            r = self.state(db)
            old_keys = set(json.loads(r['witnesses']))
            retired = {row[0] for row in db.execute('SELECT key FROM retired_witness')}
            new_keys = {k.hex() for k in keys}
            if r['key_epoch'] != expected_epoch or old_keys & new_keys or retired & new_keys:
                raise ValueError('old or retired key epoch')
            verify(self.keys, payload('rotate',r['scope'],json.loads(r['checkpoint']),
                                      expected_epoch,self._encode_keys(keys)),signatures)
            db.executemany('INSERT INTO retired_witness VALUES (?)', ((key,) for key in old_keys))
            db.execute("UPDATE generation SET phase='WRITE_DISABLED' WHERE phase='ACTIVE'")
            db.execute("UPDATE generation SET phase='REVIEW_ONLY' WHERE phase='ACTIVATION_PENDING'")
            db.execute("UPDATE control SET witnesses=?,key_epoch=key_epoch+1,fence=fence+1,owner=NULL,until=0,phase='WRITE_DISABLED',request=NULL WHERE id=1",
                       (self._encode_keys(keys),))
