import { decodeRlp, dataLength, isHexString, keccak256 } from '../dex/node_modules/ethers/lib.esm/index.js';
import { proofAt } from '../lqc-system-e2e-32-stage118-e-04/proof-nodes.mjs';
import { reviewWitness } from '../lqc-flow-production-readiness-056-b/evidence-gate.mjs';
import { sha256 } from './read-budget.mjs';

export const chapelGenesis = '0x6d3c66c5357ec91d5c43af47e234a939b22557cbb552dc45bebbceeed90fbe34';
const check = (condition, reason) => { if (!condition) throw Error(reason); };
const uint = n => Number.isSafeInteger(n) && n >= 0;

// The pin and extraction/finality adapter are trusted local configuration.
// No remote response can select the pin or provide its own verification adapter.
export async function reviewBundle({ manifestBytes, trustedManifestSha256, adapter, bundle }) {
  try {
    check(sha256(manifestBytes) === trustedManifestSha256, 'INDEPENDENT_CHECKPOINT_PIN_MISSING_OR_MISMATCH');
    const pinned = JSON.parse(manifestBytes);
    const { anchor, authorities, profile, scope } = pinned;
    check(pinned.schema === 1 && ['CHAPEL', 'LOCAL_FIXTURE'].includes(scope) &&
      anchor.chainId === 97 && uint(anchor.height) && uint(anchor.timestamp) &&
      [anchor.genesisHash, anchor.hash, anchor.stateRoot, anchor.committeeHash].every(x => isHexString(x, 32)) &&
      /^[a-f0-9]{64}$/.test(profile.configSha256) &&
      /^[a-f0-9]{40}$/.test(profile.sourceCommit) && typeof profile.fork === 'string' && profile.fork.length > 0 &&
      [profile.activeFromHeight, profile.activeFromTimestamp].some(uint) &&
      (profile.activeFromHeight === null || (uint(profile.activeFromHeight) && profile.activeFromHeight <= anchor.height)) &&
      (profile.activeFromTimestamp === null || (uint(profile.activeFromTimestamp) && profile.activeFromTimestamp <= anchor.timestamp)),
    'CHECKPOINT_FIELDS_INVALID');
    if (scope === 'CHAPEL') {
      check(anchor.genesisHash === chapelGenesis && authorities.length >= 2 &&
        new Set(authorities.map(row => row.controlDomain)).size === authorities.length &&
        authorities.every(row => row.controlDomain && /^[a-f0-9]{64}$/.test(row.artifactSha256)),
      'INDEPENDENT_CHAPEL_PROVENANCE_REQUIRED');
    }
    check(adapter?.scope === scope && typeof adapter.verify === 'function', 'FINALITY_ADAPTER_UNAVAILABLE');
    const accepted = await adapter.verify({ pinned, bundle });
    check(accepted?.scope === scope && accepted.anchorHash === anchor.hash &&
      accepted.profileSha256 === profile.configSha256 && accepted.committeeHash === anchor.committeeHash &&
      accepted.finalized?.height >= anchor.height && accepted.headers instanceof Map, 'CONSENSUS_BINDING_MISMATCH');
    check(accepted.headers.get(anchor.height)?.[3] === anchor.stateRoot, 'ANCHOR_STATE_ROOT_MISMATCH');
    check(Array.isArray(bundle.receipts) && bundle.receipts.length > 0 && bundle.receipts.length <= 1024 &&
      bundle.receipts.every(row => [row.Raw, row.Encoded].every(value =>
        isHexString(value, true) && dataLength(value) > 0 && dataLength(value) <= 131072)) &&
      bundle.receipts.reduce((size, row) => size + dataLength(row.Raw) + dataLength(row.Encoded), 0) <= 4 * 1024 * 1024,
    'RECEIPT_INPUT_LIMIT');
    const header = accepted.headers.get(bundle.receiptHeight);
    check(header && bundle.receiptHeight <= accepted.finalized.height, 'RECEIPT_BLOCK_NOT_FINALIZED');
    check(pinned.receiptTarget?.height === bundle.receiptHeight &&
      JSON.stringify(bundle.receipts.map(row => row.Hash)) === JSON.stringify(pinned.receiptTarget.hashes),
    'RECEIPT_SCOPE_MISMATCH');
    const txRoot = keccak256(proofAt(bundle.receipts.map(row => row.Raw), 0)[0]);
    const receiptRoot = keccak256(proofAt(bundle.receipts.map(row => row.Encoded), 0)[0]);
    check(header[4] === txRoot && header[5] === receiptRoot &&
      bundle.receipts.every(row => keccak256(row.Raw) === row.Hash), 'TRANSACTION_OR_RECEIPT_ROOT_MISMATCH');
    const expectedState = pinned.stateTarget;
    check(isHexString(expectedState?.address, 20) && isHexString(expectedState?.slot, 32) &&
      isHexString(expectedState?.codeHash, 32) && bundle.stateWitness.proof?.address === expectedState.address &&
      bundle.stateWitness.proof?.slot === expectedState.slot, 'STATE_SCOPE_MISMATCH');
    const witness = reviewWitness({ ...bundle.stateWitness, localFinality: {
      ...anchor, scope, status: 'FINALIZED'
    } });
    check(witness.status === 'VERIFIED_INCLUSION', witness.reason ?? 'STATE_WITNESS_REJECTED');
    check(witness.codeHash === expectedState.codeHash, 'STATE_CODE_HASH_MISMATCH');
    return { status: scope === 'LOCAL_FIXTURE' ? 'LOCAL_EVIDENCE_VERIFIED' : 'CHAPEL_EVIDENCE_VERIFIED',
      operationalStatus: 'FINALITY_HOLD', reservationReleaseAllowed: false, receiptCount: bundle.receipts.length,
      finalizedHeight: accepted.finalized.height, provenValue: witness.value.toString() };
  } catch (error) {
    return { status: 'FINALITY_HOLD', reason: error.message, reservationReleaseAllowed: false };
  }
}

export function decodeBranch(records) {
  const headers = new Map();
  let previous;
  for (const { Height, Header, Hash } of records) {
    check(isHexString(Header, true) && dataLength(Header) <= 16384 && keccak256(Header) === Hash,
      'HEADER_HASH_MISMATCH');
    const fields = decodeRlp(Header);
    check(Number(BigInt(fields[8] || '0x00')) === Height && !headers.has(Height) &&
      (!previous || (Height === previous.Height + 1 && fields[0] === previous.Hash)), 'HEADER_LINEAGE_MISMATCH');
    headers.set(Height, fields);
    previous = { Height, Hash };
  }
  return headers;
}
