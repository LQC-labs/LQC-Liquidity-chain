"""Loopback checkpoint witness. Provision checkpoint writers separately from the HTTP process."""
import argparse
import json
import os
import re
import stat
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from checkpoint_store import CheckpointStore
from external_witness import witness_message

NONCE = re.compile(r'[0-9a-f]{64}\Z')


def load_key(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, 'rb') as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077 or info.st_uid != os.getuid():
            raise ValueError('unsafe witness key permissions')
        value = file.read(33)
    return Ed25519PrivateKey.from_private_bytes(value)


def attestation(store, key, nonce):
    if not isinstance(nonce, str) or not NONCE.fullmatch(nonce):
        raise ValueError('invalid challenge')
    db = store.connect()
    try:
        db.execute('BEGIN IMMEDIATE')
        checkpoint = store.latest(db)
        if checkpoint is None:
            raise ValueError('checkpoint unavailable')
        issued = int(time.time())
        expires = issued + 15
        first = db.execute('INSERT OR IGNORE INTO issued_challenges VALUES (?, ?)', (nonce, issued))
        if first.rowcount != 1:
            raise ValueError('challenge already used')
        payload = witness_message(checkpoint, nonce, issued, expires)
        signature = key.sign(payload).hex()
        db.commit()
        return dict(checkpoint=checkpoint, challenge=nonce, issued=issued, expires=expires, signature=signature)
    finally:
        db.close()


def serve(store, key, port):
    if key.public_key().public_bytes_raw() in store.keys:
        raise ValueError('checkpoint signing key cannot witness')
    db = store.connect()
    try:
        db.execute('PRAGMA journal_mode=WAL')
        db.execute('CREATE TABLE IF NOT EXISTS issued_challenges(challenge TEXT PRIMARY KEY, issued INTEGER NOT NULL)')
    finally:
        db.close()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def setup(self):
            super().setup()
            self.connection.settimeout(2)

        def reply(self, status, body):
            data = json.dumps(body, separators=(',', ':')).encode()
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_POST(self):
            if self.path != '/v1/attest':
                self.reply(404, {'error': 'unknown endpoint'})
                return
            try:
                length = int(self.headers.get('Content-Length', '0'))
                if (not 0 < length <= 512 or self.headers.get('Content-Type') != 'application/json'
                        or self.headers.get('Transfer-Encoding') is not None):
                    raise ValueError('invalid framing')
                data = json.loads(self.rfile.read(length))
                if not isinstance(data, dict) or set(data) != {'challenge'}:
                    raise ValueError('invalid request')
                result = attestation(store, key, data['challenge'])
            except ValueError:
                self.reply(409, {'error': 'attestation refused'})
                return
            except (OSError, RuntimeError):
                self.reply(503, {'error': 'attestation unavailable'})
                return
            self.reply(200, result)

    with HTTPServer(('127.0.0.1', port), Handler) as server:
        print(server.server_port, flush=True)
        server.serve_forever()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('db', type=Path)
    parser.add_argument('deployment')
    parser.add_argument('checkpoint_public_keys', nargs=2, type=bytes.fromhex)
    parser.add_argument('--key', required=True, type=Path)
    parser.add_argument('--port', type=int, default=0)
    args = parser.parse_args()
    serve(CheckpointStore(args.db, args.deployment, args.checkpoint_public_keys), load_key(args.key), args.port)


if __name__ == '__main__':
    main()
