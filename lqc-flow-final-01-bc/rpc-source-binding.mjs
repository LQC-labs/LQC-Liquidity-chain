import { createHash } from 'node:crypto';
import { dataLength, getAddress, isHexString, keccak256, toBeHex } from '../dex/node_modules/ethers/lib.esm/index.js';
import { encodeHeader } from '../lqc-system-e2e-32-stage118-e-04/proof-nodes.mjs';
import { verifyHistoricalState } from '../lqc-flow-production-readiness-048-e/historical-state.mjs';
import { openRpcJournal } from '../lqc-flow-production-readiness-056-d/rpc-journal.mjs';
import { openProofReview } from '../lqc-flow-production-readiness-056-e/proofs.mjs';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const check = (value, reason) => { if (!value) throw Error(reason); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const quantity = value => typeof value === 'string' && /^0x(?:0|[1-9a-f][0-9a-f]*)$/.test(value) && value.length <= 66;
const bytesOf = (value, length) => typeof value === 'string' && isHexString(value, length ?? true);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const uint = n => Number.isSafeInteger(n) && n >= 0;
const own = (object, key) => Object.hasOwn(object, key);
const jsonBytes = value => Buffer.from(JSON.stringify(value), 'utf8');
const MAX_RESPONSE = 2 * 1024 * 1024;
const MAX_HEADER_BYTES = 16384;
const extensions = ['baseFeePerGas', 'withdrawalsRoot', 'blobGasUsed', 'excessBlobGas', 'parentBeaconBlockRoot', 'requestsHash'];
const fixedHeaderFields = { parentHash: 32, sha3Uncles: 32, miner: 20, stateRoot: 32,
  transactionsRoot: 32, receiptsRoot: 32, logsBloom: 256, mixHash: 32, nonce: 8 };
const integerFields = ['difficulty', 'number', 'gasLimit', 'gasUsed', 'timestamp'];
const fixedExtensions = { withdrawalsRoot: 32, parentBeaconBlockRoot: 32, requestsHash: 32 };
const proofNodes = nodes => Array.isArray(nodes) && nodes.length > 0 && nodes.length <= 65 &&
  nodes.every(node => bytesOf(node) && dataLength(node) > 0 && dataLength(node) <= 1024);

// A captured response is never a finality decision. These bytes originate from
// the read transport and are preserved separately from the parsed witness.
export function parseResponse(request, responseBytes) {
  check(Buffer.isBuffer(responseBytes) || responseBytes instanceof Uint8Array, 'RAW_RESPONSE_REQUIRED');
  check(responseBytes.byteLength > 0 && responseBytes.byteLength <= MAX_RESPONSE, 'RESPONSE_SIZE_LIMIT');
  const raw = Buffer.from(responseBytes);
  const response = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  check(record(response) && response.jsonrpc === '2.0' && response.id === request.id &&
    own(response, 'result') && !own(response, 'error') && response.result !== null &&
    Object.keys(response).every(key => ['jsonrpc', 'id', 'result'].includes(key)), 'RPC_ENVELOPE_MISMATCH');
  return { result: response.result, evidence: { id: request.id, method: request.method,
    params: structuredClone(request.params), requestSha256: digest(jsonBytes(request)),
    responseSha256: digest(raw), responseBytes: raw.length }, raw };
}

export function checkedHeader(header, expected, optionalFields, pinnedEmptyExtensions = []) {
  check(record(header) && Array.isArray(optionalFields) &&
    same(extensions.filter(name => optionalFields.includes(name)), optionalFields) &&
    new Set(optionalFields).size === optionalFields.length &&
    pinnedEmptyExtensions.every(name => optionalFields.includes(name) && own(fixedExtensions,name)), 'APPROVED_HEADER_PROFILE_REQUIRED');
  for (const [name, width] of Object.entries(fixedHeaderFields)) {
    check(bytesOf(header[name], width), 'HEADER_FIELD_WIDTH');
  }
  for (const name of integerFields) check(quantity(header[name]), 'NONCANONICAL_HEADER_QUANTITY');
  check(bytesOf(header.extraData) && dataLength(header.extraData) <= MAX_HEADER_BYTES &&
    bytesOf(header.hash, 32), 'HEADER_SIZE_OR_HASH');
  for (const name of extensions) {
    const present = header[name] != null;
    check(present === optionalFields.includes(name), 'HEADER_PROFILE_MISMATCH');
    if (present) check(pinnedEmptyExtensions.includes(name) ? header[name] === '0x' :
      (fixedExtensions[name] ? bytesOf(header[name], fixedExtensions[name]) : quantity(header[name])),
      'HEADER_EXTENSION_FORMAT');
  }
  check(header.hash === expected.hash && BigInt(header.number) === BigInt(expected.height), 'HEADER_IDENTITY_MISMATCH');
  if (expected.stateRoot !== undefined) check(header.stateRoot === expected.stateRoot, 'HEADER_STATE_ROOT_MISMATCH');
  if (expected.timestamp !== undefined) check(BigInt(header.timestamp) === BigInt(expected.timestamp), 'HEADER_TIMESTAMP_MISMATCH');
  // The original fork-aware encoder checks the actual RLP hash. Unknown or
  // incompatible header formats fail closed without a fallback encoder.
  const encoded = encodeHeader(header);
  check(dataLength(encoded) <= MAX_HEADER_BYTES, 'HEADER_ENCODED_SIZE_LIMIT');
  return encoded;
}

function keyOf(key) {
  check(quantity(key) || bytesOf(key, 32), 'RPC_STORAGE_KEY_FORMAT');
  return toBeHex(BigInt(key), 32);
}

export function bindAccountResponse({ anchor, target, header, rpcProof, runtime }) {
  check(record(rpcProof) && getAddress(rpcProof.address) === getAddress(target.address) &&
    bytesOf(runtime) && dataLength(runtime) <= 65536 && keccak256(runtime) === target.codeHash &&
    bytesOf(rpcProof.codeHash, 32) && rpcProof.codeHash === target.codeHash &&
    bytesOf(rpcProof.storageHash, 32) && quantity(rpcProof.balance) && quantity(rpcProof.nonce) &&
    proofNodes(rpcProof.accountProof) && Array.isArray(rpcProof.storageProof) &&
    rpcProof.storageProof.length === target.slots.length, 'ACCOUNT_RESPONSE_SCOPE_MISMATCH');
  const seen = new Set();
  const slots = [];
  for (const entry of rpcProof.storageProof) {
    check(record(entry) && proofNodes(entry.proof) && quantity(entry.value), 'STORAGE_RESPONSE_FORMAT');
    const slot = keyOf(entry.key);
    check(target.slots.includes(slot) && !seen.has(slot), 'UNAPPROVED_OR_DUPLICATE_SLOT');
    seen.add(slot);
    const point = { hash: anchor.hash, height: anchor.height };
    const proven = verifyHistoricalState({ checkpoint: point, continuity: { status: 'unchanged', checkpoint: point },
      header, address: target.address, slot, accountProof: rpcProof.accountProof, storageProof: entry.proof });
    check(proven.status === 'VERIFIED_INCLUSION' && proven.blockHash === anchor.hash &&
      proven.stateRoot === anchor.stateRoot && proven.codeHash === target.codeHash &&
      proven.storageRoot === rpcProof.storageHash && proven.value === BigInt(entry.value) &&
      proven.nonce === BigInt(rpcProof.nonce) && proven.balance === BigInt(rpcProof.balance), 'STATE_INCLUSION_OR_VALUE_MISMATCH');
    slots.push({ slot, proof: [...entry.proof], verifiedValue: proven.value.toString() });
  }
  return { blockHash: anchor.hash, runtime, accountProof: [...rpcProof.accountProof], slots };
}

function checkedPolicy(bytes, pin) {
  check(typeof pin === 'string' && /^[0-9a-f]{64}$/.test(pin) && digest(bytes) === pin, 'SOURCE_APPROVAL_PIN_MISMATCH');
  const policy = JSON.parse(Buffer.from(bytes));
  const { anchor, target, plan, genesisProfile, anchorProfile, blockTagMode } = policy;
  check(policy.mode === 'SYNTHETIC_SELF_RPC' && anchor.scope === 'LOCAL_FIXTURE' && anchor.chainId === 97 &&
    bytesOf(anchor.genesisHash, 32) && bytesOf(anchor.hash, 32) && bytesOf(anchor.stateRoot, 32) &&
    uint(anchor.height) && anchor.height > 0 && uint(anchor.timestamp) &&
    bytesOf(target.address, 20) && bytesOf(target.codeHash, 32) && Array.isArray(target.slots) &&
    target.slots.length > 0 && target.slots.length <= 16 && new Set(target.slots).size === target.slots.length &&
    target.slots.every(slot => bytesOf(slot, 32) && slot === toBeHex(BigInt(slot), 32)) &&
    ['HASH', 'NUMBER'].includes(blockTagMode) &&
    plan.endpoint === 'http://127.0.0.1' && plan.credentialRef.startsWith('mock-') &&
    plan.chainId === 97 && Array.isArray(genesisProfile) && Array.isArray(anchorProfile), 'SELF_RPC_FIXTURE_SCOPE_ONLY');
  const height = '0x' + anchor.height.toString(16);
  const blockTag = blockTagMode === 'HASH' ? { blockHash: anchor.hash, requireCanonical: true } : height;
  const expected = [ ['eth_chainId', []], ['eth_getBlockByNumber', ['0x0', false]],
    ['eth_getBlockByHash', [anchor.hash, false]], ['eth_getBlockByNumber', [height, false]],
    ['eth_getProof', [target.address, target.slots, blockTag]], ['eth_getCode', [target.address, blockTag]],
    ['eth_getBlockByNumber', [height, false]] ];
  check(same(plan.sequence.map(row => [row.method, row.params]), expected) &&
    policy.limits.maxCalls === expected.length && policy.limits.maxUSDMicros === 0,
    'FIXED_READ_SEQUENCE_REQUIRED');
  return policy;
}

// New raw-envelope collection path, using the existing persistent RPC journal
// and existing read-scope implementation. The only admitted transport is an
// injected synthetic dispatcher. No live host or actual production key enters.
export async function collectSynthetic({ approvalBytes, trustedApprovalSha256, journalPath, authority, clock, dispatch }) {
  const policy = checkedPolicy(Buffer.from(approvalBytes), trustedApprovalSha256);
  const { anchor, target, plan } = policy;
  check(typeof dispatch === 'function', 'SYNTHETIC_DISPATCH_REQUIRED');
  const provider = [plan.sourceId, plan.sourceVersion, plan.endpoint, plan.credentialRef];
  let current;
  let header;
  let genesisRaw;
  let anchorRaw;
  let proofResponse;
  let witness;
  let rejectedResponse;
  const captured = [];
  const journal = openRpcJournal(journalPath, { authority, initialize: true, clock,
    resolveAuth: async ref => { check(ref === plan.credentialRef, 'MOCK_REFERENCE_MISMATCH'); return 'synthetic-only'; },
    transport: ({ endpoint, method, params }) => {
      check(endpoint === plan.endpoint && current?.method === method && same(current.params, params), 'DISPATCH_SCOPE_MISMATCH');
      const request = { jsonrpc: '2.0', id: current.id, method, params: structuredClone(params) };
      // Invoke the approved dispatcher synchronously at the existing fenced
      // handoff. The journal owns debit, uncertainty and no-retry semantics.
      const pending = dispatch(jsonBytes(request));
      return Promise.resolve(pending).then(bytes => {
        const evidenceOnFailure = (Buffer.isBuffer(bytes) || bytes instanceof Uint8Array) && bytes.byteLength <= MAX_RESPONSE
          ? { id: request.id, requestSha256: digest(jsonBytes(request)), responseSha256: digest(bytes), responseBytes: bytes.byteLength }
          : { id: request.id, requestSha256: digest(jsonBytes(request)), responseRejectedBeforeHash: true };
        rejectedResponse = evidenceOnFailure;
        const entry = parseResponse(request, bytes);
        const result = entry.result;
        const index = captured.length;
        if (index === 0) check(result === '0x61', 'CHAIN_ID_MISMATCH');
        if (index === 1) genesisRaw = checkedHeader(result, { hash: anchor.genesisHash, height: 0 }, policy.genesisProfile);
        if (index === 2) { header = structuredClone(result); anchorRaw = checkedHeader(header, anchor, policy.anchorProfile); }
        if (index === 3 || index === 6) check(checkedHeader(result, anchor, policy.anchorProfile) === anchorRaw, 'CANONICAL_BLOCK_CHANGED');
        if (index === 4) proofResponse = structuredClone(result);
        if (index === 5) witness = bindAccountResponse({ anchor, target, header, rpcProof: proofResponse, runtime: result });
        captured.push({ ...entry.evidence, responseRaw: entry.raw });
        rejectedResponse = undefined;
        return result;
      });
    } });
  const lease = journal.takeover(0);
  try {
    journal.approve(lease, Buffer.from(approvalBytes), trustedApprovalSha256);
    for (const row of plan.sequence) {
      current = row;
      await journal.request(lease, { approvalId: policy.id, requestId: row.id, provider, method: row.method, params: row.params });
    }
    check(witness && genesisRaw && anchorRaw && captured.length === plan.sequence.length, 'CAPTURE_INCOMPLETE');
    const records = captured.map(({ responseRaw, ...evidence }) => evidence);
    const captureManifest = { schema: 1, scope: anchor.scope, provider, approvalSha256: trustedApprovalSha256,
      chainId: 97, genesisHash: anchor.genesisHash, blockHash: anchor.hash, stateRoot: anchor.stateRoot,
      height: anchor.height, blockTagMode: policy.blockTagMode, target: structuredClone(target), records };
    return { status: 'SOURCE_AND_STATE_INPUT_BOUND', finalityStatus: 'FINALITY_HOLD', settlementAuthorized: false,
      manifest: captureManifest, manifestSha256: digest(jsonBytes(captureManifest)), rawResponses: captured.map(row => row.responseRaw),
      journal: journal.usage(policy.id), witness };
  } catch (error) {
    return { status: 'HOLD', reason: error.message, finalityStatus: 'FINALITY_HOLD', settlementAuthorized: false,
      journal: journal.usage(policy.id), acceptedResponseCount: captured.length,
      acceptedEvidence: captured.map(({ responseRaw, ...evidence }) => evidence), rejectedResponse };
  } finally { journal.close(); }
}

// Reuse the original independent-finality/proof integration for the archived
// LOCAL_FIXTURE only. A raw genesis header is not available in that fixture's
// artificial namespace, so this path establishes the original proof bridge,
// not a live node chain-identity assertion.
export async function reviewArchivedProofInput(options, responses) {
  const bytes = Buffer.from(options.manifestBytes);
  check(digest(bytes) === options.trustedManifestSha256, 'ORIGINAL_MANIFEST_PIN_MISMATCH');
  const manifest = JSON.parse(bytes);
  check(manifest.scope === 'LOCAL_FIXTURE' && responses.length === 3, 'ARCHIVED_FIXTURE_SCOPE_ONLY');
  const { anchor, stateTarget } = manifest;
  const target = { address: stateTarget.address, slots: [stateTarget.slot], codeHash: stateTarget.codeHash };
  const [block, proof, code] = responses.map(row => parseResponse(row.request, row.raw));
  const sourceHeader = options.bundle.stateWitness.observations[0].header;
  const optionalFields = extensions.filter(name => sourceHeader[name] != null);
  // The archived BSC fixture contains an explicit empty RLP extension.
  // Preserve its exact prior pinned form only for this local proof bridge.
  const pinnedEmptyExtensions=optionalFields.filter(name=>own(fixedExtensions,name)&&sourceHeader[name]==='0x');
  checkedHeader(block.result, anchor, optionalFields, pinnedEmptyExtensions);
  const pinnedBlock = { blockHash: anchor.hash, requireCanonical: true };
  check(same(responses[0].request.params, [anchor.hash, false]) && responses[0].request.method === 'eth_getBlockByHash' &&
    same(responses[1].request.params, [target.address, target.slots, pinnedBlock]) && responses[1].request.method === 'eth_getProof' &&
    same(responses[2].request.params, [target.address, pinnedBlock]) && responses[2].request.method === 'eth_getCode', 'ARCHIVED_REQUEST_SCOPE');
  const witness = bindAccountResponse({ anchor, target, header: block.result, rpcProof: proof.result, runtime: code.result });
  const old = options.bundle.stateWitness;
  const boundOptions = { ...options, bundle: { ...options.bundle, stateWitness: { ...old, proof: { ...old.proof,
    accountProof: witness.accountProof, storageProof: witness.slots[0].proof } } } };
  const review = await openProofReview(boundOptions);
  const verified = review.fixtureWitness(block.result, witness);
  return { status: 'ARCHIVED_PROOF_BRIDGE_VERIFIED', scope: 'LOCAL_FIXTURE', checkpoint: review.checkpoint,
    validatorCount: verified.fields.validatorCount, evidence: [block.evidence, proof.evidence, code.evidence],
    rawGenesisAvailable: false, operationalStatus: 'FINALITY_HOLD', reservationReleaseAllowed: false };
}
