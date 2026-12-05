"""Local subprocess witness, with its own checkpoint state and Ed25519 key."""
import json
from pathlib import Path
import sys
import time
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from external_witness import witness_message

path, challenge = sys.argv[1:]
state = json.loads(Path(path).read_text())
if state.get('delay'):
    time.sleep(state['delay'])
issued = int(time.time()) - state.get('age', 0)
body = dict(checkpoint=state['checkpoint'], challenge=challenge, issued=issued, expires=issued+20)
key = Ed25519PrivateKey.from_private_bytes(bytes.fromhex(state['key']))
body['signature'] = key.sign(witness_message(**body)).hex()
print(json.dumps(body))
