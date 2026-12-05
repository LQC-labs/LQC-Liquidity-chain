'use strict';
function requireCondition(value, reason) {
  if (!value) throw Error(reason);
}
const status = (value, details = {}) => ({status: value, ...details});
function hex(value, bytes, name) {
  requireCondition(typeof value === 'string' && /^0x(?:[a-f\d]{2})*$/.test(value.toLowerCase()),
    'Invalid hex: ' + name);
  requireCondition(bytes === null || value.length === 2 + bytes * 2, 'Invalid length: ' + name);
  return value.toLowerCase();
}

function integer(value, name) {
  requireCondition((typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
    || (typeof value === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(value)), 'Invalid integer: ' + name);
  const number = BigInt(value);
  requireCondition(number < 2n ** 256n, 'Integer overflow: ' + name);
  return number;
}

function rlpInteger(value, name) {
  const bytes = hex(value, null, name);
  requireCondition(bytes.length <= 66 && !bytes.startsWith('0x00'), 'Noncanonical integer: ' + name);
  return bytes === '0x' ? 0n : BigInt(bytes);
}

// This is envelope/field validation for fixture evidence. No signature is
// produced, recovered or asserted valid by this verifier.
function parseTransaction(input, ethers) {
  const raw = hex(input, null, 'raw transaction');
  requireCondition(raw.length > 4 && raw.length <= 2_000_002, 'Invalid transaction size');
  const prefix = parseInt(raw.slice(2, 4), 16);
  const type = prefix < 128 ? prefix : null;
  requireCondition(type === null || [1, 2].includes(type), 'Unsupported transaction envelope');
  const encoded = type === null ? raw : '0x' + raw.slice(4);
  const values = ethers.decodeRlp(encoded);
  requireCondition(Array.isArray(values) && ethers.encodeRlp(values) === encoded, 'Noncanonical transaction RLP');
  const legacy = type === null;
  const layout = legacy ? [9, 3, 4, 5, 6] : type === 1 ? [11, 4, 5, 6, 8] : [12, 5, 6, 7, 9];
  const [count, toAt, valueAt, dataAt, parityAt] = layout;
  requireCondition(values.length === count, 'Invalid transaction field count');
  for (let i = 0; i < toAt; i++) rlpInteger(values[i], 'fee, gas, chain or nonce');
  const to = hex(values[toAt], null, 'recipient');
  requireCondition(to === '0x' || to.length === 42, 'Invalid transaction recipient');
  rlpInteger(values[valueAt], 'value');
  hex(values[dataAt], null, 'calldata');
  const parity = rlpInteger(values[parityAt], 'v/yParity');
  const r = rlpInteger(values[parityAt + 1], 'r');
  const s = rlpInteger(values[parityAt + 2], 's');
  requireCondition(r > 0n && s > 0n, 'Missing signature fields');
  let chainId;
  if (legacy) {
    requireCondition(parity === 27n || parity === 28n || parity >= 37n, 'Invalid legacy v');
    chainId = parity >= 37n ? (parity - 35n) / 2n : null;
  } else {
    requireCondition(parity <= 1n, 'Invalid typed yParity');
    chainId = rlpInteger(values[0], 'chainId');
    requireCondition(chainId > 0n, 'Zero typed chainId');
    const access = values[dataAt + 1];
    requireCondition(Array.isArray(access), 'Malformed access list');
    for (const entry of access) {
      requireCondition(Array.isArray(entry) && entry.length === 2 && Array.isArray(entry[1]), 'Malformed access entry');
      hex(entry[0], 20, 'access-list account');
      for (const key of entry[1]) hex(key, 32, 'access-list storage key');
    }
  }
  return {raw, type, to, chainId, hash: ethers.keccak256(raw)};
}

function verifyFixture(bundle, context) {
  requireCondition(bundle?.source === 'SYNTHETIC' && bundle?.kind === 'COMPETITIVE_INTENT', 'Expected synthetic competitive Intent input');
  const {previous, ethers, profile} = context;
  const receipt = bundle.receipt;
  const claimed = bundle.transaction;
  requireCondition(receipt == null || (receipt.source === 'SYNTHETIC' && receipt.kind === 'COMPETITIVE_INTENT'),
    'Expected 13.7 synthetic competitive receipt input');
  const receiptResult = receipt ? previous.verifyFixture(receipt, profile, ethers) : null;
  const checks = {};
  let tx, header, txIndex;

  function check(name, missing, operation) {
    try {
      checks[name] = missing ? status('NOT_RUN', {reason: 'Required evidence absent'}) : operation();
    } catch (error) {
      checks[name] = status('FAIL', {reason: error.message});
    }
  }

  check('transactionEnvelope', claimed?.rawTransaction == null, () => {
    tx = parseTransaction(claimed.rawTransaction, ethers);
    return status('PASS', {type: tx.type, encoding: tx.type === null ? 'LEGACY' : 'TYPED', computedHash: tx.hash});
  });
  check('transactionHash', !tx || claimed.expectedHash == null, () => {
    requireCondition(tx.hash === hex(claimed.expectedHash, 32, 'claimed transaction hash'), 'Transaction hash mismatch');
    return status('PASS', {computedHash: tx.hash});
  });
  check('transactionHeader', !receiptResult || receipt?.rawHeader == null || claimed?.blockHash == null, () => {
    const pin = hex(claimed.blockHash, 32, 'transaction block hash');
    const raw = hex(receipt.rawHeader, null, 'shared raw header');
    requireCondition(ethers.keccak256(raw) === pin, 'Transaction header hash mismatch');
    const fields = ethers.decodeRlp(raw);
    requireCondition(Array.isArray(fields) && fields.length >= 15 && fields.length <= 21 &&
      ethers.encodeRlp(fields) === raw, 'Invalid shared header RLP');
    header = {blockHash: pin, transactionsRoot: hex(fields[4], 32, 'transactionsRoot')};
    return status('PASS', {...header, scope: 'Supplied header Keccak-256'});
  });
  check('transactionInclusion', !tx || !header || claimed?.txIndex == null || claimed.proofNodes == null ||
    (Array.isArray(claimed.proofNodes) && claimed.proofNodes.length === 0), () => {
    txIndex = integer(claimed.txIndex, 'transaction index');
    previous.verifyTrie(tx.raw, header.transactionsRoot, txIndex, claimed.proofNodes, ethers);
    return status('PASS', {blockHash: header.blockHash, txIndex: txIndex.toString()});
  });
  check('indexAndBlockBinding', !header || receipt?.blockHash == null || claimed?.txIndex == null || receipt.txIndex == null, () => {
    requireCondition(header.blockHash === hex(receipt.blockHash, 32, 'receipt block hash'), 'Transaction and receipt block hashes differ');
    requireCondition(integer(claimed.txIndex, 'transaction index') === integer(receipt.txIndex, 'receipt index'),
      'Transaction and receipt indices differ');
    return status('PASS');
  });
  check('envelopeAndSettlementDomain', !tx || receiptResult?.checks.transactionReceipt.status !== 'PASS' ||
    tx.chainId === null || !receiptResult.linkage, () => {
    requireCondition(tx.type === receiptResult.checks.transactionReceipt.type, 'Transaction and receipt types differ');
    requireCondition(tx.chainId === BigInt(receiptResult.linkage.chainId), 'Transaction chain ID differs from settlement domain');
    requireCondition(tx.to === profile.hub.toLowerCase(), 'Transaction target is not the pinned Intent Hub');
    return status('PASS', {chainId: tx.chainId.toString(), target: tx.to, signatureValidity: 'NOT_RUN'});
  });

  const statuses = Object.values(checks).map(check => check.status);
  const receiptState = receiptResult?.offlineEvidence.status ?? 'NOT_RUN';
  const combined = statuses.includes('FAIL') || receiptState === 'FAIL' ? 'FAIL'
    : statuses.includes('NOT_RUN') || receiptState !== 'PASS' ? 'NOT_RUN' : 'PASS';
  const binding = status(combined, combined === 'PASS' ? {
    scope: 'Same transaction and receipt index under matching supplied header roots',
    linkage: {...receiptResult.linkage, transactionHash: tx.hash, transactionIndex: txIndex.toString(),
      blockHash: header.blockHash},
  } : {});
  return {source: 'SYNTHETIC', checks, receiptVerification: receiptResult,
    cryptographicBinding: binding, headerAuthenticity: status('NOT_RUN'), chainFinality: status('NOT_RUN')};
}

module.exports = {verifyFixture};
