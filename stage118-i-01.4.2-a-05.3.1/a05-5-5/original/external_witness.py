"""Challenge-bound dual witness verification; offline transport adapter only."""
import json, secrets, time
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from signed_restore import message


def witness_message(checkpoint, challenge, issued, expires):
    message(checkpoint)
    if type(challenge) is not str or len(challenge)!=64 or any(c not in '0123456789abcdef' for c in challenge): raise ValueError('challenge')
    if type(issued) is not int or type(expires) is not int or not 0 <= issued < expires <= 2**63-1: raise ValueError('time')
    return b'LQC_EXTERNAL_WITNESS_V1\0'+json.dumps([checkpoint,challenge,issued,expires],sort_keys=True,separators=(',',':')).encode('ascii')

class WitnessGate:
    def __init__(self,store,keys,clock=time.time):
        self.store=store; self.keys=tuple(keys); self.clock=clock
        if len(self.keys)!=2 or len(set(self.keys))!=2 or any(type(k) is not bytes or len(k)!=32 for k in self.keys) or set(self.keys)&set(store.keys): raise ValueError('independent witness keys')
    def restore(self,source,dest,*,checkpoint,signatures,providers):
        providers=tuple(providers)
        if len(providers)!=2 or providers[0] is providers[1]: raise ValueError('independent providers')
        challenge=secrets.token_hex(32); started=int(self.clock())
        responses=[p(challenge) for p in providers]
        now=int(self.clock())
        if not started<=now<=started+30: raise ValueError('response timeout')
        for key,r in zip(self.keys,responses):
            if set(r)!={'checkpoint','challenge','issued','expires','signature'}: raise ValueError('response schema')
            c,n,i,e,s=(r[k] for k in ('checkpoint','challenge','issued','expires','signature'))
            payload=witness_message(c,n,i,e)
            if n!=challenge or not started<=i<=now<e or e-i>30: raise ValueError('stale witness')
            if message(c)!=message(checkpoint): raise ValueError('witness disagreement')
            Ed25519PublicKey.from_public_bytes(key).verify(s,payload)
        return self.store.restore(source,dest,checkpoint=checkpoint,signatures=signatures,external_latest=checkpoint)
