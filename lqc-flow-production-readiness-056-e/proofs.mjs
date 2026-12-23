import { readFileSync } from 'node:fs';
import { getAddress, isHexString, keccak256 } from '../dex/node_modules/ethers/lib.esm/index.js';
import { reviewBundle, chapelGenesis } from '../lqc-flow-production-readiness-056-c/checkpoint.mjs';
import { sha256 } from '../lqc-flow-production-readiness-056-c/read-budget.mjs';
import { verifyHistoricalState } from '../lqc-flow-production-readiness-048-e/historical-state.mjs';
import { encodeHeader } from '../lqc-system-e2e-32-stage118-e-04/proof-nodes.mjs';

const check = (ok, reason) => { if (!ok) throw Error(reason); };

// Only archive review may read the three original, immutable inputs.
// No caller-supplied catalog, synthetic fallback or alternate trust root.
function load(path, pin) {
  let bytes;
  try { bytes = readFileSync(new URL(path, import.meta.url)); }
  catch { throw Error('ARCHIVE_INPUT_REQUIRED'); }
  check(sha256(bytes) === pin, 'ARCHIVE_INPUT_PIN_MISMATCH');
  return JSON.parse(bytes);
}
function archiveInputs() {
  const previous = load('../lqc-flow-production-readiness-056-c/CONTRACT-SPEC.json', '97ffbefdefd0b2dae1ba655ba6dbbb74bf07188c730e74c45b086637db3ac1fd');
  const supplement = load('../lqc-flow-production-readiness-056-d/CONTRACT-ATTRIBUTION.json', '9cd5d3fb8558c01b993cf1ac60a65ecbd063bc20b046c6147621724fd2f54008');
  const derived = load('../lqc-flow-production-readiness-056-d/DERIVED-PROOF.json', '434ef171f53db6998bf7d0095873fb5722d3f5a821b4d109c765d6bd8277da0d');
  return { previous, supplement, derived };
}

export function buildCatalog() {
  return checkedCatalog(archiveInputs());
}

function checkedCatalog({ previous, supplement, derived }) {
  const records = new Map();
  for (const row of previous.entries) {
    const address = getAddress(row.address);
    const source = supplement.rows.find(item => getAddress(item.address) === address);
    check(source ? source.status === 'ARCHIVED_RUNTIME_ATTRIBUTED' &&
      source.reconstructedRuntime === row.archivedRuntimeKeccak256 : row.archivedExactLayout, 'CATALOG_ATTRIBUTION_MISMATCH');
    const fields = source?.fields ?? row.archivedExactLayout.fields;
    const additional = derived.operands.filter(item => getAddress(item.address) === address)
      .map(item => ({ ...item, name: item.label })).filter(item => !fields.some(field => field.name === item.name));
    check(!records.has(address), 'DUPLICATE_CATALOG_ADDRESS');
    records.set(address, { address, runtimeHash: row.archivedRuntimeKeccak256, fields: [...fields, ...additional],
      immutable: source?.immutableBindings ?? [], slots: [...new Set([...fields, ...additional].map(field => field.slot))],
      scope: 'ARCHIVED_CANDIDATE', currentProxy: null });
  }
  check(records.size === 25 && previous.entries.reduce((sum, row) => sum + row.candidateBindings.length, 0) === 26,
    'CATALOG_COUNT');
  return records;
}

// Same pinned account-trie extraction interface used by 055-E proof.mjs. The
// original inclusion semantics are preserved, including the absence HOLD.
const legacy = readFileSync(new URL('../lqc-flow-production-readiness-048-e/historical-state.mjs', import.meta.url), 'utf8');
check(sha256(legacy) === 'f5f9dbd64799bb078b6b0555028e7f85844145b5ab16f8d9f383b7aa056631cf', 'TRIE_BASELINE_CHANGED');
const start = legacy.indexOf('const requireEvidence');
const end = legacy.indexOf('function scalar(');
check(start >= 0 && end > start, 'TRIE_INTERFACE_CHANGED');
const ethers = new URL('../dex/node_modules/ethers/lib.esm/index.js', import.meta.url).href;
const moduleText = 'import {decodeRlp, encodeRlp, dataLength, keccak256, isHexString} from ' + JSON.stringify(ethers) + '\n' +
  legacy.slice(start, end) + '\nexport {includedValue, decode};';
const { includedValue, decode } = await import('data:text/javascript;base64,' + Buffer.from(moduleText).toString('base64'));

export function unpack(word, { offset, bytes }) {
  check(typeof word === 'bigint' && word >= 0n && word < (1n << 256n) &&
    Number.isInteger(offset) && Number.isInteger(bytes) && offset >= 0 && bytes > 0 && offset + bytes <= 32,
  'PACKED_FIELD_RANGE');
  return (word >> BigInt(offset * 8)) & ((1n << BigInt(bytes * 8)) - 1n);
}

export async function openProofReview(options) {
  const manifestBytes = Buffer.from(options.manifestBytes);
  const evidence = await reviewBundle({ ...options, manifestBytes });
  check(evidence.status === 'LOCAL_EVIDENCE_VERIFIED' || evidence.status === 'CHAPEL_EVIDENCE_VERIFIED',
    evidence.reason ?? 'INDEPENDENT_FINALITY_REQUIRED');
  const { scope, anchor, stateTarget, proxyPolicies = [] } = JSON.parse(manifestBytes);
  const records = archiveInputs();
  const catalog = checkedCatalog(records);
  const { previous, derived } = records;
  check(scope !== 'CHAPEL' || anchor.genesisHash === chapelGenesis, 'CHAPEL_NAMESPACE_MISMATCH');

  function identify(address, runtimeHash, proof) {
    check(proof.blockHash === anchor.hash && isHexString(proof.runtime, true) &&
      proof.runtime.length <= 2 + 2 * 65536 && keccak256(proof.runtime) === runtimeHash, 'RUNTIME_OR_BLOCK_MISMATCH');
    const account = decode(includedValue(anchor.stateRoot, keccak256(address), proof.accountProof));
    check(Array.isArray(account) && account.length === 4 && account[3] === runtimeHash, 'ACCOUNT_CODE_HASH_MISMATCH');
    return account[3];
  }

  function word(address, runtimeHash, header, proof, slot) {
    const checkpoint = { hash: anchor.hash, height: anchor.height };
    check(header.stateRoot === anchor.stateRoot && encodeHeader(header) && proof.blockHash === anchor.hash &&
      Array.isArray(proof.slots), 'CONTRACT_WITNESS_CONTEXT');
    const matches = proof.slots.filter(entry => entry.slot === slot);
    check(matches.length === 1, 'SLOT_PROOF_MISSING_OR_DUPLICATE');
    const result = verifyHistoricalState({ header, checkpoint, continuity: { status: 'unchanged', checkpoint },
      address, slot, accountProof: proof.accountProof, storageProof: matches[0].proof });
    check(result.status === 'VERIFIED_INCLUSION' && result.codeHash === runtimeHash, 'STORAGE_PROOF_HOLD');
    return result.value;
  }

  function analyze(row, header, proof) {
    identify(row.address, row.runtimeHash, proof);
    const words = new Map();
    const fields = {};
    for (const field of row.fields) {
      if (!words.has(field.slot)) words.set(field.slot, word(row.address, row.runtimeHash, header, proof, field.slot));
      fields[field.name] = unpack(words.get(field.slot), field).toString();
    }
    return { fields, immutable: Object.fromEntries(row.immutable.map(item => [item.name, item.archivedValue])) };
  }
  function reviewContract(address, header, proof) {
      const row = catalog.get(getAddress(address));
      if (!row) return { status: 'HOLD', reason: 'ADDRESS_UNLISTED' };
      try {
        check(scope === 'CHAPEL', 'CANDIDATE_REQUIRES_CHAPEL_STATE');
        const values = analyze(row, header, proof);
        return { status: 'ARCHIVED_CODE_AND_INCLUDED_STATE_MATCH', ...values,
          reuseAuthorized: false, upgradeAuthority: 'UNVERIFIED' };
      } catch (error) { return { status: 'HOLD', reason: error.message }; }
    }

  return {
    checkpoint: Object.freeze({ scope, status: evidence.status, hash: anchor.hash, stateRoot: anchor.stateRoot }),
    fixtureWitness(header, proof) {
      check(scope === 'LOCAL_FIXTURE', 'FIXTURE_SCOPE_ONLY');
      const target = stateTarget;
      return analyze({ address: target.address, runtimeHash: target.codeHash, immutable: [],
        fields: [{ name: 'validatorCount', slot: target.slot, offset: 0, bytes: 32 }] }, header, proof);
    },
    contract: reviewContract,
    derived(header, witnessByAddress) {
      try {
        const operands = derived.operands.map(item => reviewContract(item.address, header, witnessByAddress[item.address]));
        const router = reviewContract(derived.routerCodeProofRequired, header, witnessByAddress[derived.routerCodeProofRequired]);
        check(operands.every(item => item.status === 'ARCHIVED_CODE_AND_INCLUDED_STATE_MATCH') &&
          router.status === 'ARCHIVED_CODE_AND_INCLUDED_STATE_MATCH', 'DERIVED_DEPENDENCY_PROOF_HOLD');
        const values = derived.operands.map((item, index) => operands[index].fields[item.label]);
        check(values.every(value => value === '0' || value === '1'), 'DERIVED_BOOL_INVALID');
        return { status: 'DERIVED_VALUE_VERIFIED', value: values.includes('1'), reuseAuthorized: false };
      } catch (error) { return { status: 'HOLD', reason: error.message }; }
    },
    proxy(address, header, proof) {
      try {
        const policy = proxyPolicies.find(item => item.address === address);
        check(scope === 'CHAPEL' && policy?.kind === 'ERC1967_DIRECT_PINNED_LAYOUT' &&
          isHexString(policy.implementationAddress, 20) && isHexString(policy.adminAddress, 20) &&
          getAddress(policy.implementationAddress) !== getAddress('0x' + '00'.repeat(20)) &&
          getAddress(policy.adminAddress) !== getAddress('0x' + '00'.repeat(20)), 'PROXY_LAYOUT_OR_AUTHORITY_UNVERIFIED');
        identify(policy.address, policy.runtimeHash, proof.proxy);
        const slots = previous.conditionalEip1967Slots;
        check(word(policy.address, policy.runtimeHash, header, proof.proxy, slots.implementation) ===
          BigInt(policy.implementationAddress) && word(policy.address, policy.runtimeHash, header, proof.proxy, slots.admin) ===
          BigInt(policy.adminAddress), 'PROXY_BINDING_MISMATCH');
        identify(policy.implementationAddress, policy.implementationCodeHash, proof.implementation);
        return { status: 'PROXY_BINDING_VERIFIED', upgradeAuthority: 'ADMIN_POLICY_UNVERIFIED', reuseAuthorized: false };
      } catch (error) { return { status: 'HOLD', reason: error.message }; }
    }
  };
}
