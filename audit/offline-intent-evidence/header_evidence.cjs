'use strict';

const JENNER = 1793241000n;
const state = (status, fields = {}) => ({status, ...fields});
function demand(condition, reason) { if (!condition) throw Error(reason); }

function hex(value, bytes, name) {
  demand(typeof value === 'string' && /^0x(?:[a-f0-9]{2})*$/i.test(value), 'Invalid bytes: ' + name);
  demand(bytes === null || value.length === 2 + bytes * 2, 'Wrong width: ' + name);
  return value.toLowerCase();
}
function number(value, name) {
  demand(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ||
    typeof value === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(value), 'Invalid integer: ' + name);
  return BigInt(value);
}
function rlpNumber(value, maxBytes, name) {
  const raw = hex(value, null, name);
  demand(!raw.startsWith('0x00') && raw.length <= 2 + maxBytes * 2, 'Invalid RLP integer: ' + name);
  return raw === '0x' ? 0n : BigInt(raw);
}

function decodeHeader(row, ethers) {
  const raw = hex(row.rawHeader, null, 'raw header');
  demand(raw.length <= 32770, 'Header over size limit');
  const fields = ethers.decodeRlp(raw);
  demand(Array.isArray(fields) && ethers.encodeRlp(fields) === raw, 'Noncanonical header RLP');
  const legacy = row.layout === 'LEGACY_RLP_15';
  demand(legacy || row.layout === 'CHAPEL_JENNER_RLP_21', 'Unsupported header layout');
  demand(fields.length === (legacy ? 15 : 21), 'Field count differs from declared layout');
  for (const [index, size] of [[0,32],[1,32],[2,20],[3,32],[4,32],[5,32],[6,256],[13,32],[14,8]]) {
    hex(fields[index], size, 'header field ' + index);
  }
  hex(fields[12], null, 'extraData');
  rlpNumber(fields[7], 32, 'difficulty');
  const blockNumber = rlpNumber(fields[8], 8, 'block number');
  const gasLimit = rlpNumber(fields[9], 8, 'gas limit');
  const gasUsed = rlpNumber(fields[10], 8, 'gas used');
  const timestamp = rlpNumber(fields[11], 8, 'timestamp');
  demand(gasUsed <= gasLimit, 'Gas usage exceeds header limit');
  if (!legacy) {
    rlpNumber(fields[15], 32, 'base fee');
    hex(fields[16], 32, 'withdrawals root');
    rlpNumber(fields[17], 8, 'blob gas used');
    rlpNumber(fields[18], 8, 'excess blob gas');
    demand(hex(fields[19], 32, 'parent beacon root') === '0x' + '00'.repeat(32),
      'Chapel parent beacon root must be zero in this layout');
    hex(fields[20], 32, 'requests hash');
    demand(timestamp >= JENNER, 'Timestamp predates declared Chapel Jenner layout');
  }
  return {raw, blockHash: ethers.keccak256(raw), parentHash: fields[0],
    transactionsRoot: fields[4], receiptsRoot: fields[5], blockNumber, timestamp, layout: row.layout};
}

function verifyHeaders(input, context) {
  demand(input?.source === 'SYNTHETIC', 'Only explicitly synthetic header fixtures accepted');
  demand(Array.isArray(input.headers) && input.headers.length <= 128, 'Invalid header list');
  const checkRows = [];
  const parsed = [];
  const hashes = new Set();
  const expectedChain = BigInt(context.profile.chainId);
  for (const row of input.headers) {
    if (row?.rawHeader == null || row?.chainId == null) {
      checkRows.push(state('NOT_RUN', {reason: 'Header bytes or chain label absent'}));
      continue;
    }
    try {
      demand(number(row.chainId, 'chain label') === expectedChain, 'Mixed or unexpected chain label');
      const header = decodeHeader(row, context.ethers);
      if (row.blockNumber != null) demand(number(row.blockNumber, 'claimed block number') === header.blockNumber,
        'Header number differs from claimed number');
      if (row.expectedHash != null) demand(hex(row.expectedHash, 32, 'supplied hash') === header.blockHash,
        'Header hash differs from supplied hash');
      demand(!hashes.has(header.blockHash), 'Duplicate header');
      hashes.add(header.blockHash);
      parsed.push(header);
      checkRows.push(state(row.expectedHash == null ? 'NOT_RUN' : 'PASS',
        {blockHash: header.blockHash, blockNumber: header.blockNumber.toString(), layout: header.layout,
          scope: 'RLP structure and supplied fingerprint only'}));
    } catch (error) {
      checkRows.push(state('FAIL', {reason: error.message}));
    }
  }
  let continuity = state('NOT_RUN', {reason: 'Complete linked header sequence absent'});
  if (parsed.length === input.headers.length && parsed.length > 1) {
    let reason;
    for (let i = 1; i < parsed.length; i++) {
      const parent = parsed[i - 1], child = parsed[i];
      if (child.parentHash !== parent.blockHash) reason = 'ParentHash mismatch';
      else if (child.blockNumber !== parent.blockNumber + 1n) reason = 'Block number is not consecutive';
      else if (child.timestamp < parent.timestamp) reason = 'Header seconds timestamp regressed';
      if (reason) break;
    }
    const layouts = new Set(parsed.map(row => row.layout));
    continuity = reason ? state('FAIL', {reason})
      : layouts.size !== 1 ? state('NOT_RUN', {reason: 'Cross-layout transition is outside structural scope'})
      : state('PASS', {links: parsed.length - 1, scope: 'Parent-hash and block-number continuity'});
  }
  let linkage = state('NOT_RUN', {reason: 'Same-Intent and transaction/receipt evidence absent'});
  if (input.intentEvidence != null) {
    try {
      const verification = context.previous.review(input.intentEvidence, context.prior);
      const intent = verification.linkage;
      if (verification.normalizedDigestEvidence.status === 'FAIL') throw Error('13.9 Intent verification failed');
      if (verification.normalizedDigestEvidence.status === 'PASS' && intent?.transactionReceipt && input.subject != null) {
        const tx = intent.transactionReceipt;
        const subject = input.subject;
        const claimed = hex(subject.blockHash, 32, 'subject block hash');
        const selected = parsed.find(row => row.blockHash === claimed);
        demand(hex(subject.intentDigest, 32, 'subject Intent digest') === intent.intentDigest
          && number(subject.chainId, 'subject chain') === expectedChain
          && hex(subject.transactionHash, 32, 'subject transaction hash') === tx.transactionHash
          && number(subject.transactionIndex, 'subject transaction index') === number(tx.transactionIndex, 'verified index')
          && claimed === tx.blockHash, 'Subject differs from bound Intent, transaction or block');
        if (selected) {
          demand(selected.raw === hex(input.intentEvidence.transactionEvidence.receipt.rawHeader, null, '13.8 raw header')
            && selected.blockNumber === number(subject.blockNumber, 'subject block number'),
          'Bound transaction/receipt header differs in bytes or block number');
          linkage = state('PASS', {scope: 'same synthetic Intent, transaction and supplied header',
            intentDigest: intent.intentDigest, transactionHash: tx.transactionHash, blockHash: claimed,
            transactionIndex: tx.transactionIndex, transactionsRoot: selected.transactionsRoot, receiptsRoot: selected.receiptsRoot});
        } else linkage = state('NOT_RUN', {reason: 'Subject header absent from the supplied sequence'});
      }
    } catch (error) {
      linkage = state('FAIL', {reason: error.message});
    }
  }
  const all = [...checkRows, continuity, ...(input.intentEvidence == null ? [] : [linkage])];
  const outcome = all.some(row => row.status === 'FAIL') ? 'FAIL'
    : all.some(row => row.status === 'NOT_RUN') ? 'NOT_RUN' : 'PASS';
  return {source: 'SYNTHETIC', checks: checkRows, continuity, intentLinkage: linkage,
    structuralReview: state(outcome), approvedTrustAnchor: state('NOT_RUN'),
    canonicalChain: state('NOT_RUN'), cryptographicFinality: state('NOT_RUN')};
}

module.exports = {verifyHeaders};
