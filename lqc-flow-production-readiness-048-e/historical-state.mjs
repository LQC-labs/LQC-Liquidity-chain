import { decodeRlp, encodeRlp, dataLength, keccak256, isHexString }
  from '../dex/node_modules/ethers/lib.esm/index.js';
import { encodeHeader } from '../lqc-system-e2e-32-stage118-e-04/proof-nodes.mjs';

const requireEvidence = (condition, message) => {
  if (!condition) throw Error(message);
};

function decode(encoded) {
  const value = decodeRlp(encoded);
  requireEvidence(encodeRlp(value) === encoded.toLowerCase(), 'Noncanonical RLP');
  return value;
}

function includedValue(root, hashedKey, proof) {
  requireEvidence(Array.isArray(proof) && proof.length > 0 && proof.length <= 65, 'Proof unavailable');
  let cursor = 0;
  let key = hashedKey.slice(2);
  let ref = root;
  while (true) {
    let node;
    if (Array.isArray(ref)) {
      const embedded = encodeRlp(ref);
      requireEvidence(dataLength(embedded) < 32, 'Oversize embedded node');
      if (proof[cursor]?.toLowerCase() === embedded) cursor++;
      node = ref;
    } else {
      const encoded = proof[cursor++];
      requireEvidence(isHexString(ref, 32) && isHexString(encoded) && dataLength(encoded) <= 1024 &&
        (cursor === 1 || dataLength(encoded) >= 32) &&
        keccak256(encoded) === ref, 'Missing or invalid proof node');
      node = decode(encoded);
    }
    requireEvidence(Array.isArray(node), 'Invalid trie node');
    if (node.length === 17 && key.length) {
      ref = node[Number.parseInt(key[0], 16)];
      key = key.slice(1);
      continue;
    }
    let value;
    if (node.length === 17) {
      value = node[16];
    } else {
      requireEvidence(node.length === 2 && isHexString(node[0]) && node[0].length >= 4, 'Invalid trie path');
      const flag = Number.parseInt(node[0][2], 16);
      const odd = flag & 1;
      const path = node[0].slice(odd ? 3 : 4);
      requireEvidence(flag <= 3 && (odd || node[0][3] === '0') && key.startsWith(path), 'Path mismatch');
      key = key.slice(path.length);
      if (flag < 2) {
        requireEvidence(path.length > 0, 'Empty extension');
        ref = node[1];
        continue;
      }
      requireEvidence(key.length === 0, 'Incomplete leaf path');
      value = node[1];
    }
    requireEvidence(isHexString(value) && value !== '0x' && cursor === proof.length, 'Inclusion unavailable');
    return value;
  }
}

function scalar(value) {
  requireEvidence(isHexString(value) && dataLength(value) <= 32 && !value.startsWith('0x00'), 'Invalid scalar');
  return value === '0x' ? 0n : BigInt(value);
}

// The committed block must come from independently reviewed checkpoint evidence.
export function verifyHistoricalState({ checkpoint, continuity, header, address, slot, accountProof, storageProof }) {
  try {
    requireEvidence(continuity?.status === 'unchanged' &&
      continuity.checkpoint?.hash === checkpoint.hash && BigInt(continuity.checkpoint.height) === BigInt(checkpoint.height),
    'Continuity unverified');
    requireEvidence(isHexString(address, 20) && isHexString(slot, 32) &&
      isHexString(checkpoint.hash, 32) && header.hash === checkpoint.hash &&
      BigInt(header.number) === BigInt(checkpoint.height) && isHexString(header.stateRoot, 32), 'Checkpoint mismatch');
    encodeHeader(header);
    const account = decode(includedValue(header.stateRoot, keccak256(address), accountProof));
    requireEvidence(Array.isArray(account) && account.length === 4 &&
      isHexString(account[2], 32) && isHexString(account[3], 32), 'Invalid account');
    const value = scalar(decode(includedValue(account[2], keccak256(slot), storageProof)));
    return { status: 'VERIFIED_INCLUSION', blockHash: checkpoint.hash, height: BigInt(checkpoint.height),
      stateRoot: header.stateRoot, address, slot, nonce: scalar(account[0]), balance: scalar(account[1]),
      storageRoot: account[2], codeHash: account[3], value };
  } catch (error) {
    return { status: 'HOLD', reason: error.message };
  }
}
