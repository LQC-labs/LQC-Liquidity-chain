"""Space schema adapter for the unmodified A-04 backup and integrated restore modules."""
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import backup_restore
from integrated_restore import IntegratedRestore


def validator(scope):
    def check(db):
        if db.execute("PRAGMA integrity_check").fetchall() != [('ok',)]:
            raise ValueError('invalid Space SQLite integrity')
        if db.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError('invalid foreign key')
        path = db.execute('PRAGMA database_list').fetchone()[2]
        checked = subprocess.run(
            ['node', str(Path(__file__).with_name('validate-journal.mjs')), path, scope],
            capture_output=True, text=True, check=False, timeout=5,
        )
        if checked.returncode:
            raise ValueError('Space journal schema or consumption mismatch')
    return check


def snapshot(source, destination, scope):
    """Preserve the original and sign a quarantined, byte-exact Space snapshot."""
    target = Path(destination)
    with tempfile.TemporaryDirectory(prefix='.space-stage-', dir=target.parent) as temp:
        staged = Path(temp) / 'review.sqlite'
        with backup_restore.connect_ro(source) as src, sqlite3.connect(staged) as out:
            src.backup(out)
            out.execute('PRAGMA journal_mode=DELETE')
            out.execute('CREATE TABLE space_restore_guard(scope TEXT PRIMARY KEY, mode TEXT NOT NULL)')
            out.execute('INSERT INTO space_restore_guard VALUES (?,?)', (scope, 'REVIEW_ONLY'))
        with backup_restore.connect_ro(staged) as db:
            validator(scope)(db)
        os.chmod(staged, 0o600)
        backup_restore.publish(staged, target)
    return backup_restore.digest(destination)


def restore(source, destination, scope, gate, **evidence):
    # Run in an isolated CLI process. A-04 otherwise validates its own incompatible schema.
    previous = backup_restore.check
    backup_restore.check = validator(scope)
    try:
        return gate.restore(source, destination, **evidence)
    finally:
        backup_restore.check = previous


def witness(path):
    def attest(nonce):
        import json
        response = subprocess.run(
            [sys.executable, '-B', str(Path(__file__).with_name('witness-worker.py')), str(path), nonce],
            capture_output=True, text=True, timeout=1, check=True,
        )
        result = json.loads(response.stdout)
        result['signature'] = bytes.fromhex(result['signature'])
        return result
    return attest
