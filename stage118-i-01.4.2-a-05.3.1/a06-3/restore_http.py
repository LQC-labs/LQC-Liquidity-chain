"""Bind A-04.21 to independent loopback HTTP witnesses and a local restore lock."""
import fcntl
import http.client
import json
import os
from pathlib import Path
from urllib.parse import urlsplit
from integrated_restore import IntegratedRestore
from space_restore import restore


def endpoint(url):
    value = urlsplit(url)
    if (value.scheme != 'http' or value.hostname != '127.0.0.1' or not value.port
            or value.username or value.password or value.path not in ('', '/')
            or value.query or value.fragment):
        raise ValueError('expected loopback witness URL')
    return ('127.0.0.1', value.port)


def http_witness(url, timeout=1):
    host, port = endpoint(url)
    if not 0 < timeout <= 5:
        raise ValueError('invalid witness timeout')

    def request(nonce):
        connection = http.client.HTTPConnection(host, port, timeout=timeout)
        try:
            connection.request('POST', '/v1/attest', json.dumps({'challenge': nonce}),
                               {'Content-Type': 'application/json'})
            response = connection.getresponse()
            if response.status != 200 or response.getheader('Content-Type') != 'application/json':
                raise ValueError('witness refused')
            body = response.read(4097)
            if len(body) > 4096:
                raise ValueError('oversized witness response')
            data = json.loads(body)
            signature = data.get('signature')
            if not isinstance(signature, str) or len(signature) != 128:
                raise ValueError('invalid witness signature format')
            data['signature'] = bytes.fromhex(signature)
            return data
        finally:
            connection.close()

    return request


class LocalHttpRestore:
    def __init__(self, store, witness_keys, urls, *, timeout=1):
        if len(urls) != 2 or endpoint(urls[0]) == endpoint(urls[1]):
            raise ValueError('distinct witness endpoints required')
        self.store = store
        self.gate = IntegratedRestore(store, witness_keys)
        self.providers = tuple(http_witness(url, timeout) for url in urls)

    def restore(self, source, destination, scope, checkpoint, signatures):
        lock = Path(self.store.path).with_name(self.store.path.name + '.restore-lock')
        fd = os.open(lock, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        try:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as exc:
                raise ValueError('restore already active') from exc
            return restore(source, destination, scope, self.gate, checkpoint=checkpoint,
                           signatures=signatures, providers=self.providers)
        finally:
            os.close(fd)
