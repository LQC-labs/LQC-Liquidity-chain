"""Reuses the HTTP witness proof for a simulation-only activation."""
import json
from integrated_restore import IntegratedRestore
from restore_http import endpoint,http_witness


def attest_current(checkpoint_store, urls, reconcile):
    if len(urls) != 2 or endpoint(urls[0]) == endpoint(urls[1]):
        raise ValueError('distinct witnesses required')
    providers = tuple(http_witness(url, timeout=.4) for url in urls)

    def attest(state, expected):
        keys = tuple(bytes.fromhex(k) for k in json.loads(state['witnesses']))
        checkpoint = json.loads(state['checkpoint'])
        observed = reconcile()
        gate = IntegratedRestore(checkpoint_store, keys)
        fresh = gate.attest(checkpoint, providers)
        return dict(checkpoint=checkpoint, key_epoch=state['key_epoch'], evidence=observed), fresh

    return attest
