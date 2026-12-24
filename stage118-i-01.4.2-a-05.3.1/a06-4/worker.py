"""Test-only coordinator process with no payer or signer."""
import json
import sys
import time
from fencing import Boundary

command, path, key1, key2, *args = sys.argv[1:]
boundary = Boundary(path, [bytes.fromhex(key1), bytes.fromhex(key2)])
try:
    if command == 'acquire':
        print(json.dumps(boundary.acquire(args[0],args[1],int(args[2]))))
    elif command == 'write':
        generation, owner, token, ident = args
        boundary.write(generation, owner, int(token), effect=ident, approval=ident,
                       recovery=ident, reservation=ident)
        print('OK')
    elif command == 'hold':
        with boundary.atomic() as db:
            db.execute("INSERT INTO consumed VALUES ('fixture','uncommitted')")
            print('LOCKED',flush=True)
            time.sleep(30)
    else:
        raise ValueError('unsupported test command')
except (ValueError,RuntimeError) as exc:
    print(str(exc))
    sys.exit(1)
