"""Create a private CI workspace using the checked-out candidate and frozen dependencies."""
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import sys
import tarfile

source = Path(sys.argv[1]).resolve()
target = Path(sys.argv[2]).resolve()
target.mkdir(mode=0o700, parents=True, exist_ok=False)
ci = source/'stage118-h-02/ci'
lock = json.loads((ci/'offline-dependencies.json').read_text())
sha = lambda data: hashlib.sha256(data).hexdigest()
packed = (ci/'offline-dependencies.tar.gz').read_bytes()
if sha(packed) != lock['archiveSha256']:
    raise ValueError('Dependency archive SHA-256 mismatch')

for name in ('stage118-g-02', 'stage118-g-02-4', 'stage118-g-02-2', 'stage118-g-02-3'):
    shutil.copytree(source/name,target/name,ignore=shutil.ignore_patterns('out','cache','node_modules'))
for name in ('solc.version', 'smoke.mjs'):
    shutil.copyfile(ci/name,target/name)
(target/'dex').mkdir()
(target/'dex/node_modules').symlink_to(source/'dex/node_modules',target_is_directory=True)

recovery = lock['isolatedReplacement']
active_input = recovery.get('activePrInput')
active_sha = active_input.get('sha256') if isinstance(active_input, dict) else None
if not isinstance(active_sha, str) or not re.fullmatch(r'[0-9a-f]{64}', active_sha):
    raise ValueError('Missing or invalid approved PR transaction-recovery SHA-256')
with tarfile.open(fileobj=io.BytesIO(packed)) as archive:
    members = archive.getmembers()
    if len(members) != len(lock['files']) or set(archive.getnames()) != set(lock['files']):
        raise ValueError('Dependency archive inventory mismatch')
    for item in members:
        path = PurePosixPath(item.name)
        if not item.isfile() or path.is_absolute() or '..' in path.parts:
            raise ValueError('Invalid dependency path')
        payload = archive.extractfile(item).read()
        if sha(payload) != lock['files'][item.name]:
            raise ValueError(f'Dependency hash mismatch: {path}')
        original = source/path
        if item.name == recovery['path']:
            if sha(original.read_bytes()) != active_sha:
                raise ValueError('PR transaction-recovery differs from the approved active input')
        elif original.exists() and sha(original.read_bytes()) != sha(payload):
            raise ValueError(f'Existing dependency differs: {path}')
        dest = target/path
        dest.parent.mkdir(parents=True,exist_ok=True)
        dest.write_bytes(payload)
print('PASS offline dependency closure and isolated recovery version')

# The tracked 118-E-04 closure is separate from the original locked dependency archive.
relay_sources = ci/'creator-relay-sources.sha256'
for line in relay_sources.read_text().splitlines():
    digest, name = line.split('  ', 1)
    path = PurePosixPath(name)
    if path.is_absolute() or '..' in path.parts or not name.startswith('lqc-system-e2e-32-stage118-e-04/src/'):
        raise ValueError(f'Unexpected Relay source: {path}')
    payload = (source/path).read_bytes()
    if sha(payload) != digest or (target/path).exists():
        raise ValueError(f'Relay source mismatch or overlap: {path}')
    (target/path).parent.mkdir(parents=True, exist_ok=True)
    (target/path).write_bytes(payload)
print('PASS pinned 118-E-04 Relay source closure')
