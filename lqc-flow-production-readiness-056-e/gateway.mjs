import { getAddress, isHexString } from '../dex/node_modules/ethers/lib.esm/index.js';
import { sameCapability } from '../lqc-flow-production-readiness-054-n/transport.mjs';
import { sha256 } from '../lqc-flow-production-readiness-056-c/read-budget.mjs';
import { openRpcJournal } from '../lqc-flow-production-readiness-056-d/rpc-journal.mjs';

const requireGate = (ok, reason) => { if (!ok) throw Error(reason); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const anchorBlock = hash => ({ blockHash: hash, requireCanonical: true });

function requirePlan(policy, checkpoint, catalog) {
  const { mode, anchor, plan, quota, limits } = policy;
  if (mode !== 'MOCK') {
    requireGate(checkpoint?.scope === 'CHAPEL' && checkpoint.status === 'CHAPEL_EVIDENCE_VERIFIED',
      'INDEPENDENT_CHAPEL_CHECKPOINT_REQUIRED');
    requireGate(quota?.plan === 'FREE' && quota.paidFallback === false && limits?.maxUSDMicros === 0,
      'ZERO_COST_UNCONFIRMED');
    throw Error('EXTERNAL_ADAPTER_DISABLED');
  }
  requireGate(checkpoint?.scope === 'LOCAL_FIXTURE' && checkpoint.status === 'LOCAL_EVIDENCE_VERIFIED' &&
    anchor?.chainId === 97 && anchor.hash === checkpoint.hash && anchor.stateRoot === checkpoint.stateRoot &&
    isHexString(anchor.hash, 32) && isHexString(anchor.stateRoot, 32), 'APPROVAL_CHECKPOINT_MISMATCH');
  requireGate(plan?.chainId === 97 && plan.endpoint === 'http://127.0.0.1' &&
    Array.isArray(plan.sequence), 'MOCK_ONLY');
  for (const { method, params } of plan.sequence) {
    if (method === 'eth_chainId') {
      requireGate(same(params, []), 'CHAIN_PARAMS_UNAPPROVED');
    } else if (method === 'eth_getBlockByHash') {
      requireGate(same(params, [anchor.hash, false]), 'BLOCK_OUTSIDE_SCOPE');
    } else if (method === 'eth_getProof' || method === 'eth_getCode') {
      const address = getAddress(params[0]);
      const target = catalog.get(address);
      requireGate(target && same(params.at(-1), anchorBlock(anchor.hash)), 'ADDRESS_OR_BLOCK_OUTSIDE_SCOPE');
      if (method === 'eth_getProof') {
        const slots = params[1];
        requireGate(params.length === 3 && Array.isArray(slots) && new Set(slots).size === slots.length &&
          slots.every(slot => isHexString(slot, 32) && target.slots.includes(slot)), 'SLOT_OUTSIDE_SCOPE');
      } else {
        requireGate(params.length === 2, 'CODE_PARAMS_UNAPPROVED');
      }
    } else {
      throw Error('READ_METHOD_UNAPPROVED');
    }
  }
}

// A sole local authority owns this journal and its mock writer. The RPC-facing
// API exposes neither the journal nor the writer. No network adapter is shipped.
export function openGateway(path, { authority, initialize, clock, adminSecret, readerSecret,
  checkpoint, catalog, prepare, mockWrite }) {
  requireGate(typeof adminSecret === 'string' && adminSecret.length >= 48 &&
    typeof readerSecret === 'string' && readerSecret.length >= 48 && adminSecret !== readerSecret,
  'CAPABILITIES_REQUIRED');
  let lease;
  let reader;
  const admin = cap => requireGate(sameCapability(cap, adminSecret), 'CONTROL_CAPABILITY_REQUIRED');
  const current = candidate => requireGate(lease && candidate?.generation === lease.generation &&
    sameCapability(candidate.token, lease.token) && clock() < lease.expires, 'GATEWAY_LEASE_EXPIRED_OR_STALE');
  const journal = openRpcJournal(path, { authority, initialize, clock,
    resolveAuth: async ref => {
      const task = reader;
      requireGate(task && ref === task.ref, 'MOCK_PREPARATION_OUTSIDE_SCOPE');
      await prepare(task.request);
      current(task.lease);
      return 'local-mock-only';
    },
    transport: ({ endpoint, method, params }) => {
      // 054-N checks at write, not at connect; 056-D holds its SQLite fence
      // through this synchronous handoff after committing the debit.
      current(reader?.lease);
      requireGate(endpoint === 'http://127.0.0.1' && reader.request.method === method &&
        same(reader.request.params, params), 'DISPATCH_OUTSIDE_SCOPE');
      return mockWrite({ method, params, requestId: reader.request.requestId });
    }
  });
  return {
    takeover(cap, expectedGeneration, expires) {
      admin(cap);
      requireGate(Number.isSafeInteger(expires) && expires > clock(), 'GATEWAY_LEASE_INVALID');
      lease = { ...journal.takeover(expectedGeneration), expires };
      return structuredClone(lease);
    },
    approve(cap, candidate, bytes, pin) {
      admin(cap);
      current(candidate);
      requireGate(sha256(bytes) === pin, 'APPROVAL_PIN_MISMATCH');
      const policy = JSON.parse(Buffer.from(bytes));
      requirePlan(policy, checkpoint, catalog);
      requireGate(typeof policy.plan.credentialRef === 'string' && policy.plan.credentialRef.startsWith('mock-'),
        'MOCK_CREDENTIAL_REFERENCE_REQUIRED');
      journal.approve(candidate, bytes, pin);
    },
    revoke(cap, candidate, id) {
      admin(cap);
      current(candidate);
      journal.revoke(candidate, id);
    },
    async read(cap, candidate, input) {
      requireGate(sameCapability(cap, readerSecret), 'READER_CAPABILITY_REQUIRED');
      current(candidate);
      requireGate(!reader, 'SINGLE_WRITER_BUSY');
      reader = { lease: structuredClone(candidate), request: structuredClone(input), ref: input.provider?.[3] };
      try { return await journal.request(reader.lease, reader.request); }
      finally { reader = undefined; }
    },
    usage(cap, id) {
      admin(cap);
      return journal.usage(id);
    },
    close(cap) {
      admin(cap);
      requireGate(!reader, 'SINGLE_WRITER_BUSY');
      journal.close();
    }
  };
}
