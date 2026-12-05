'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const VENDOR = path.resolve(__dirname, '../../lqc-system-e2e-32-stage107-candidate/app/vendor/ethers.umd.min.js');
const VENDOR_SHA = '532950515fd29ae9f7a21ceb2b68100815024d7944c3d5a92246d5b900bd703b';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const status = (state, details = {}) => ({status: state, ...details});
const demand = (condition, message) => { if (!condition) throw Error(message); };

function loadEthers() {
  demand(sha256(fs.readFileSync(VENDOR)) === VENDOR_SHA, 'Vendored ethers SHA-256 mismatch');
  return require(VENDOR);
}

function hex(value, bytes, name) {
  demand(typeof value === 'string' && /^0x(?:[a-f\d]{2})*$/i.test(value) && /^0x/.test(value),
    'Invalid hex: ' + name);
  demand(bytes === null || value.length === 2 + bytes * 2, 'Invalid length: ' + name);
  return value.toLowerCase();
}

function nonzero(value, bytes, name) {
  const result = hex(value, bytes, name);
  demand(BigInt(result) > 0n, 'Zero identifier: ' + name);
  return result;
}

function uint(value, name) {
  demand((typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
    || (typeof value === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(value)), 'Invalid uint: ' + name);
  const number = BigInt(value);
  demand(number < 2n ** 256n, 'uint256 overflow: ' + name);
  return number;
}

function rlpUint(value) {
  if (value === 0n) return '0x';
  const unpadded = value.toString(16);
  return '0x' + unpadded.padStart(unpadded.length + unpadded.length % 2, '0');
}

function readRlpUint(value, name) {
  const raw = hex(value, null, name);
  demand(raw.length <= 66 && !raw.startsWith('0x00'), 'Noncanonical RLP integer: ' + name);
  return raw === '0x' ? 0n : BigInt(raw);
}

function canonicalRlp(raw, ethers) {
  const result = ethers.decodeRlp(raw);
  demand(ethers.encodeRlp(result) === raw, 'Noncanonical RLP');
  return result;
}

function recompute(input, profile, ethers) {
  const chain = uint(input.chainId, 'chainId');
  const receiptContract = nonzero(input.receiptContract, 20, 'Receipt contract');
  const verifier = nonzero(input.verifier, 20, 'verifier');
  const hub = nonzero(input.hub, 20, 'Hub');
  const receiptSolver = nonzero(input.receiptSolver, 20, 'Internal Solver');
  const selectedSolver = nonzero(input.selectedSolver, 20, 'selected Solver');
  demand(chain === BigInt(profile.chainId)
    && [receiptContract, verifier, hub, receiptSolver].every(
      (value, i) => value === [profile.receiptContract, profile.verifier, profile.hub, profile.receiptSolver][i].toLowerCase()
    ), 'Pinned settlement domain mismatch');
  const intentDigest = nonzero(input.intentDigest, 32, 'Intent digest');
  const executionHash = nonzero(input.executionHash, 32, 'execution hash');
  const routeId = nonzero(input.routeId, 32, 'route ID');
  const amountOut = uint(input.amountOut, 'amountOut');
  const recordedAt = uint(input.recordedAt, 'recordedAt');
  demand(amountOut > 0n, 'Zero recorded output');
  const abi = ethers.AbiCoder.defaultAbiCoder();
  const receiptHash = ethers.keccak256(abi.encode(
    ['uint256', 'address', 'bytes32', 'bytes32', 'address', 'bytes32', 'uint256', 'uint256'],
    [chain, receiptContract, intentDigest, executionHash, receiptSolver, routeId, amountOut, recordedAt],
  ));
  const settlementId = ethers.keccak256(abi.encode(
    ['bytes32', 'uint256', 'address', 'address', 'bytes32', 'bytes32'],
    [ethers.id('LQC Atomic Settlement V1'), chain, verifier, hub, intentDigest, receiptHash],
  ));
  return {receiptHash, settlementId, intentDigest, executionHash, routeId, amountOut, recordedAt,
    receiptContract, verifier, receiptSolver, selectedSolver, chainId: Number(chain), hub};
}

function parseReceipt(input, ethers) {
  const raw = hex(input, null, 'raw receipt');
  demand(raw.length > 4 && raw.length <= 2_000_002, 'Invalid receipt size');
  const prefix = parseInt(raw.slice(2, 4), 16);
  const type = prefix < 128 ? prefix : null;
  demand(type === null || [1, 2, 3, 4].includes(type), 'Unsupported receipt envelope');
  const payload = type === null ? raw : '0x' + raw.slice(4);
  const fields = canonicalRlp(payload, ethers);
  demand(Array.isArray(fields) && fields.length === 4 && fields[0] === '0x01', 'Expected successful status receipt');
  readRlpUint(fields[1], 'cumulative gas used');
  hex(fields[2], 256, 'logs bloom');
  demand(Array.isArray(fields[3]), 'Invalid logs list');
  const logs = fields[3].map((log) => {
    demand(Array.isArray(log) && log.length === 3 && Array.isArray(log[1]) && log[1].length <= 4, 'Invalid log');
    return {address: hex(log[0], 20, 'log emitter'), topics: log[1].map(x => hex(x, 32, 'topic')),
      data: hex(log[2], null, 'log data')};
  });
  return {raw, type, logs};
}

function matchLogs(receipt, values, indices, ethers) {
  const eventInterfaces = [
    new ethers.Interface(['event ReceiptRecorded(bytes32 indexed intentHash,bytes32 indexed executionHash,address indexed solver,bytes32 routeId,uint256 amountOut,uint256 recordedAt)']),
    new ethers.Interface(['event SettlementVerified(bytes32 indexed settlementId,bytes32 indexed intentHash,bytes32 indexed receiptHash,address solver,uint256 amountOut)']),
  ];
  const expected = [
    ['ReceiptRecorded', values.receiptContract, [values.intentDigest, values.executionHash, values.receiptSolver,
      values.routeId, values.amountOut, values.recordedAt]],
    ['SettlementVerified', values.verifier, [values.settlementId, values.intentDigest, values.receiptHash,
      values.selectedSolver, values.amountOut]],
  ];
  const i = uint(indices.receiptLog, 'receipt log index'), j = uint(indices.settlementLog, 'settlement log index');
  demand(i < j && j < receipt.logs.length, 'Missing, repeated or out-of-order receipt-local logs');
  expected.forEach(([name, emitter, args], position) => {
    const event = eventInterfaces[position].encodeEventLog(name, args);
    const at = Number([i, j][position]);
    const matching = receipt.logs.filter(row => row.address === emitter && row.topics[0] === event.topics[0]);
    demand(matching.length === 1 && matching[0] === receipt.logs[at], 'Missing, duplicate or wrong emitter/index: ' + name);
    const log = matching[0];
    demand(log.data === event.data.toLowerCase() && JSON.stringify(log.topics) === JSON.stringify(event.topics),
      'Event encoding or fields mismatch: ' + name);
  });
}

function parseHeader(input, expectedHash, ethers) {
  const raw = hex(input, null, 'raw block header');
  demand(raw.length <= 8194, 'Header over size limit');
  const blockHash = ethers.keccak256(raw);
  demand(blockHash === nonzero(expectedHash, 32, 'pinned block hash'), 'Header hash mismatch');
  const fields = canonicalRlp(raw, ethers);
  demand(Array.isArray(fields) && fields.length >= 15 && fields.length <= 21, 'Unsupported header shape');
  for (const [index, length] of [[0,32],[1,32],[2,20],[3,32],[4,32],[5,32],[6,256],[13,32],[14,8]]) {
    hex(fields[index], length, 'header field ' + index);
  }
  return {blockHash, receiptsRoot: fields[5], blockNumber: readRlpUint(fields[8], 'block number'),
    timestamp: readRlpUint(fields[11], 'block timestamp')};
}

function verifyTrie(receipt, root, index, nodes, ethers) {
  demand(Array.isArray(nodes) && nodes.length > 0 && nodes.length <= 64, 'Invalid proof node count');
  const key = ethers.encodeRlp(rlpUint(index)).slice(2);
  let cursor = 0;
  let reference = root;
  for (const [step, value] of nodes.entries()) {
    const raw = hex(value, null, 'proof node');
    demand(raw.length <= 2_100_002, 'Proof node over size limit');
    if (Array.isArray(reference)) {
      demand(raw.length < 66 && ethers.encodeRlp(reference) === raw, 'Embedded child mismatch');
    } else {
      demand((step === 0 || raw.length >= 66) && ethers.keccak256(raw) === reference, 'Proof node hash mismatch');
    }
    const node = canonicalRlp(raw, ethers);
    demand(Array.isArray(node), 'Expected trie list');
    if (node.length === 17) {
      if (cursor === key.length) {
        demand(node[16] === receipt && step === nodes.length - 1, 'Wrong branch receipt or extra proof nodes');
        return;
      }
      reference = node[parseInt(key[cursor++], 16)];
    } else {
      demand(node.length === 2, 'Invalid trie node width');
      const compact = hex(node[0], null, 'compact trie path').slice(2);
      const flag = parseInt(compact[0], 16);
      demand(flag >= 0 && flag <= 3 && (flag % 2 || compact[1] === '0'), 'Invalid hex-prefix encoding');
      const part = compact.slice(flag % 2 ? 1 : 2);
      demand(key.startsWith(part, cursor), 'Trie path does not match RLP transaction index');
      cursor += part.length;
      if (flag >= 2) {
        demand(cursor === key.length && node[1] === receipt && step === nodes.length - 1,
          'Wrong leaf receipt, index or extra proof nodes');
        return;
      }
      demand(part.length > 0, 'Empty extension path');
      reference = node[1];
    }
    if (!Array.isArray(reference)) hex(reference, 32, 'child reference');
  }
  throw Error('Incomplete proof');
}

function verifyFixture(input, profile, ethers) {
  demand(input?.source === 'SYNTHETIC' && input?.kind === 'COMPETITIVE_INTENT', 'Expected explicitly synthetic competitive fixture');
  const checks = {};
  let values, receipt, header;
  function check(name, absent, action) {
    try {
      checks[name] = absent ? status('NOT_RUN', {reason: 'Required evidence absent'}) : status('PASS', action());
    } catch (error) {
      checks[name] = status('FAIL', {reason: error.message});
    }
  }
  check('executionReceiptHash', !input.protocol, () => {
    values = recompute(input.protocol, profile, ethers);
    if (input.protocol.expectedReceiptHash == null) return {computed: values.receiptHash, comparison: 'NOT_RUN'};
    demand(values.receiptHash === hex(input.protocol.expectedReceiptHash, 32, 'claimed receipt hash'), 'Receipt hash mismatch');
    return {computed: values.receiptHash, comparison: 'PASS'};
  });
  check('settlementId', !values, () => {
    if (input.protocol.expectedSettlementId == null) return {computed: values.settlementId, comparison: 'NOT_RUN'};
    demand(values.settlementId === hex(input.protocol.expectedSettlementId, 32, 'claimed settlement ID'), 'Settlement ID mismatch');
    return {computed: values.settlementId, comparison: 'PASS'};
  });
  check('transactionReceipt', input.rawReceipt == null, () => {
    receipt = parseReceipt(input.rawReceipt, ethers);
    return {encoding: receipt.type === null ? 'LEGACY' : 'TYPED', type: receipt.type,
      rawReceiptKeccak256: ethers.keccak256(receipt.raw)};
  });
  check('receiptLogs', !values || !receipt || !input.logIndices, () => {
    matchLogs(receipt, values, input.logIndices, ethers);
    return {scope: 'ReceiptRecorded and SettlementVerified event encodings and receipt-local indices'};
  });
  check('pinnedHeader', input.rawHeader == null || input.blockHash == null, () => {
    const candidate = parseHeader(input.rawHeader, input.blockHash, ethers);
    if (values) demand(candidate.timestamp === values.recordedAt, 'Receipt timestamp differs from header');
    header = candidate;
    return {blockHash: header.blockHash, blockNumber: header.blockNumber.toString(), receiptsRoot: header.receiptsRoot};
  });
  check('receiptInclusion', !receipt || !header || input.txIndex == null || input.proofNodes == null ||
    (Array.isArray(input.proofNodes) && input.proofNodes.length === 0), () => {
    const index = uint(input.txIndex, 'transaction index');
    verifyTrie(receipt.raw, header.receiptsRoot, index, input.proofNodes, ethers);
    return {scope: 'Raw Transaction Receipt included under supplied header', txIndex: index.toString()};
  });
  for (const checkValue of Object.values(checks)) {
    if (checkValue.comparison === 'NOT_RUN') checkValue.status = 'NOT_RUN';
  }
  const all = Object.values(checks).map(x => x.status);
  const overall = all.includes('FAIL') ? 'FAIL' : all.includes('NOT_RUN') ? 'NOT_RUN' : 'PASS';
  return {source: 'SYNTHETIC', checks, offlineEvidence: status(overall),
    linkage: values ? {chainId: values.chainId, intentDigest: values.intentDigest, receiptHash: values.receiptHash,
      settlementId: values.settlementId, solver: values.selectedSolver, verifier: values.verifier,
      amountOut: values.amountOut.toString(), blockHash: checks.pinnedHeader.blockHash,
      transactionIndex: checks.receiptInclusion.txIndex, receiptLocalIndices: input.logIndices} : null};
}

module.exports = {loadEthers, verifyFixture, verifyTrie};
