import { dataLength, isHexString } from '../dex/node_modules/ethers/lib.esm/index.js';
import { verifyHistoricalState } from '../lqc-flow-production-readiness-048-e/historical-state.mjs';
import { encodeHeader } from '../lqc-system-e2e-32-stage118-e-04/proof-nodes.mjs';

const hold = reason => ({ status: 'FINALITY_HOLD', reason });
const boundedNodes = nodes => Array.isArray(nodes) && nodes.length > 0 &&
  nodes.length <= 65 && nodes.every(node => isHexString(node) && dataLength(node) <= 1024);

// localFinality comes from the independent verifier side of the trust boundary.
// Observations and proofs are untrusted; this module has no transport or settlement authority.
export function reviewWitness({ localFinality, headerSources, observations, proof, now, maxAgeSeconds }) {
  try {
    const { chainId, genesisHash, height, hash, stateRoot, timestamp, scope } = localFinality;
    if (localFinality.status !== 'FINALIZED' || chainId !== 97 ||
        !isHexString(genesisHash, 32) || !isHexString(hash, 32) || !isHexString(stateRoot, 32) ||
        !Number.isSafeInteger(height) || height < 0 || !Number.isSafeInteger(timestamp) || timestamp < 0 ||
        !Number.isSafeInteger(now) || !Number.isSafeInteger(maxAgeSeconds) || maxAgeSeconds <= 0 ||
        (scope !== 'LOCAL_FIXTURE' && scope !== 'CHAPEL')) return hold('finality-record-invalid');
    if (now < timestamp || now - timestamp > maxAgeSeconds) return hold('finalized-observation-stale');
    if (headerSources.length !== 2 || new Set(headerSources).size !== 2 ||
        observations.length !== 2 || new Set(observations.map(item => item.sourceId)).size !== 2) {
      return hold('independent-header-coverage-missing');
    }
    const headers = new Map();
    for (const { sourceId, network, header } of observations) {
      if (!headerSources.includes(sourceId) || network.chainId !== chainId || network.genesisHash !== genesisHash ||
          header.hash !== hash || BigInt(header.number) !== BigInt(height) || header.stateRoot !== stateRoot ||
          BigInt(header.timestamp) !== BigInt(timestamp)) return hold('provider-header-disagreement');
      encodeHeader(header);
      headers.set(sourceId, header);
    }
    if (!headers.has(proof?.sourceId) || proof.blockHash !== hash ||
        !boundedNodes(proof.accountProof) || !boundedNodes(proof.storageProof)) {
      return hold('proof-missing-or-outside-anchor');
    }
    const checkpoint = { hash, height };
    const inclusion = verifyHistoricalState({ checkpoint, continuity: { status: 'unchanged', checkpoint },
      header: headers.get(proof.sourceId), address: proof.address, slot: proof.slot,
      accountProof: proof.accountProof, storageProof: proof.storageProof });
    if (inclusion.status !== 'VERIFIED_INCLUSION') return hold('state-proof-unverified');
    return { ...inclusion, scope, settlementAuthorized: false };
  } catch {
    return hold('witness-malformed');
  }
}
