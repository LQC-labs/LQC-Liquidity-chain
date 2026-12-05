"""Offline SQLite snapshot and restore. Never enables transaction retry.
Trusted external checkpoint must be current; stop all writers before use.
"""
import hashlib, os, sqlite3, tempfile, re
from pathlib import Path

def digest(p):
    with open(p,'rb') as f: return hashlib.file_digest(f,'sha256').hexdigest()

def connect_ro(p):
    return sqlite3.connect(Path(p).resolve().as_uri()+'?mode=ro',uri=True)

def check(db):
    if db.execute('PRAGMA integrity_check').fetchall()!=[('ok',)]: raise ValueError('integrity')
    if db.execute('PRAGMA foreign_key_check').fetchone(): raise ValueError('foreign key')
    # Require all integrated recovery tables; no generic database restore.
    for t in ('reservations','handoffs','recovery_policy','recovery_consumed'):
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",(t,)).fetchone(): raise ValueError('schema')
    if db.execute("SELECT count(*) FROM recovery_consumed c LEFT JOIN reservations r ON c.token=r.token LEFT JOIN handoffs h ON c.token=h.token WHERE r.token IS NULL OR h.token IS NULL OR r.state IS NOT 'FINALIZED_REVERT_REVIEWED' OR c.txkey IS NOT (h.chain || ':' || h.txhash)").fetchone()[0]: raise ValueError('recovery mismatch')
    if db.execute("SELECT count(*) FROM reservations r LEFT JOIN recovery_consumed c ON c.token=r.token WHERE r.state='FINALIZED_REVERT_REVIEWED' AND c.token IS NULL").fetchone()[0]: raise ValueError('missing consumption')

def publish(temp,dest):
    # Hard link is atomic and refuses existing destination. Same filesystem.
    for suffix in ('-wal','-shm','-journal'):
        if Path(str(dest)+suffix).exists(): raise ValueError('destination sidecar')
    with open(temp,'rb') as f: os.fsync(f.fileno())
    os.link(temp,dest)
    fd=os.open(str(Path(dest).parent),os.O_RDONLY)
    try: os.fsync(fd)
    finally: os.close(fd)

def transfer(source,dest,expected=None):
    source=Path(source); dest=Path(dest)
    if dest.exists() or dest.is_symlink(): raise FileExistsError(dest)
    fd,tmp=tempfile.mkstemp(dir=dest.parent,prefix='.lqc-'); os.close(fd)
    try:
        if expected is not None:
            if not re.fullmatch('[0-9a-f]{64}',expected): raise ValueError('checkpoint')
            # Copy exact bytes, then validate the copy (avoid check/use gap).
            with open(source,'rb') as a, open(tmp,'wb') as b:
                while chunk:=a.read(1024*1024): b.write(chunk)
            if digest(tmp)!=expected: raise ValueError('checkpoint mismatch')
            with connect_ro(tmp) as db: check(db)
        else:
            a=connect_ro(source); b=sqlite3.connect(tmp)
            try: a.backup(b); b.execute('PRAGMA journal_mode=DELETE'); check(b)
            finally: b.close(); a.close()
        h=digest(tmp); publish(tmp,dest); return {'sha256':h,'retryAllowed':False}
    finally: os.unlink(tmp)

def backup(source,dest): return transfer(source,dest)
def restore(source,dest,*,latest_checkpoint):
    if not isinstance(latest_checkpoint,str): raise ValueError('checkpoint required')
    return transfer(source,dest,latest_checkpoint)
