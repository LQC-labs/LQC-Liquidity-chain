// SPDX-License-Identifier: MIT
export async function checkRecovery({ witnesses, chainId, genesis, expected, read, simulate }) {
  if (witnesses.length !== 2 || !witnesses.every(w => w.operator) ||
      witnesses[0].operator === witnesses[1].operator ||
      new URL(witnesses[0].endpoint).origin === new URL(witnesses[1].endpoint).origin) {
    throw new Error('Two independent witnesses required');
  }
  const block = (w, height) => w.rpc('eth_getBlockByNumber', [height, false]);
  const hash = value => /^0x[0-9a-f]{64}$/i.test(value ?? '');
  const observations = await Promise.all(witnesses.map(async w => {
    const [id, zero, final] = await Promise.all([w.rpc('eth_chainId', []), block(w, '0x0'), block(w, 'finalized')]);
    if (BigInt(id) !== BigInt(chainId) || !hash(genesis) || zero?.hash !== genesis ||
        !hash(final?.hash) || final.number == null) throw new Error('Witness chain or finality mismatch');
    return final;
  }));
  const [a, b] = observations;
  const anchor = BigInt(a.number) <= BigInt(b.number) ? a : b;
  async function assertAnchor(w) {
    if ((await block(w, anchor.number))?.hash !== anchor.hash) throw new Error('Witness finalized block disagreement');
  }
  await Promise.all(witnesses.map(assertAnchor));
  const pin = { blockHash: anchor.hash, requireCanonical: true };
  // read must return the service's recovery commitment (including its current epoch).
  const commitments = await Promise.all(witnesses.map(w => read(w.rpc, pin)));
  if (!hash(expected) || commitments.some(commitment => commitment !== expected)) {
    throw new Error('Recovery commitment changed or witnesses disagree');
  }
  await Promise.all(witnesses.map(async w => {
    if (await simulate(w.rpc, pin) !== true) throw new Error('Recovery simulation failed');
  }));
  await Promise.all(witnesses.map(assertAnchor));
  return { number: anchor.number, hash: anchor.hash, commitment: expected };
}
