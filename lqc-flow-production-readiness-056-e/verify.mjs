import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keccak256 } from '../dex/node_modules/ethers/lib.esm/index.js';
import { sha256 } from '../lqc-flow-production-readiness-056-c/read-budget.mjs';
import { capability } from '../lqc-flow-production-readiness-054-n/transport.mjs';
import { openGateway } from './gateway.mjs';
import { buildCatalog, openProofReview, unpack } from './proofs.mjs';
import { options, header, anchor, witness, runtime } from './fixture.mjs';

const catalog = buildCatalog();
assert.equal(catalog.size, 25);
assert.equal([...catalog.values()].flatMap(row => row.immutable).length, 43);
assert.equal(keccak256(runtime), witness.codeHash);
const proof = { blockHash: anchor.Hash, runtime, accountProof: witness.meta.account,
  slots: [{ slot: options.bundle.stateWitness.proof.slot, proof: witness.meta.count }] };
const review = await openProofReview(options);
assert.deepEqual(review.fixtureWitness(header, proof), { fields: { validatorCount: '4' }, immutable: {} });
assert.throws(() => review.fixtureWitness(header, { ...proof, slots: [] }), /SLOT_PROOF_MISSING/);
assert.throws(() => review.fixtureWitness(header, { ...proof, runtime: '0x00' }), /RUNTIME_OR_BLOCK_MISMATCH/);
assert.throws(() => review.fixtureWitness(header, { ...proof, accountProof: ['0xc0'] }), /proof node/);
assert.equal(unpack((0x1234n << 160n) + 7n, { offset: 20, bytes: 2 }), 0x1234n);
assert.equal(review.contract([...catalog.keys()][0], header, proof).reason, 'CANDIDATE_REQUIRES_CHAPEL_STATE');
assert.equal(review.derived(header, {}).reason, 'DERIVED_DEPENDENCY_PROOF_HOLD');
assert.equal(review.proxy({}, header, {}).reason, 'PROXY_LAYOUT_OR_AUTHORITY_UNVERIFIED');
console.log('PASS 25-address catalogue linked; pinned Parlia fixture runtime and storage verified, packed values and HOLD gates checked');

const dir = mkdtempSync(join(tmpdir(), 'lqc056e-'));
const path = join(dir, 'rpc.db');
const admin = capability();
const reader = capability();
const provider = ['replay', 'v1', 'http://127.0.0.1', 'mock-local'];
const contract = [...catalog.values()].find(row => row.slots.length > 0);
const block = { blockHash: anchor.Hash, requireCanonical: true };
let time = 1000;
let tick = () => time;
let dispatches = 0;
let before = async () => {};
let mock = () => 'read-only'; 
const deps = { authority: '056-E isolated single authority', clock: () => tick(), adminSecret: admin,
  readerSecret: reader, catalog, checkpoint: review.checkpoint,
  prepare: request => before(request), mockWrite: ({ method }) => { dispatches++; return mock(method); } };
const frozen = (id, mode = 'MOCK') => ({ id, mode, anchor: { chainId: 97, hash: anchor.Hash, stateRoot: witness.root },
  expires: 1100, plan: { sourceId: provider[0], sourceVersion: provider[1], endpoint: provider[2],
    credentialRef: provider[3], chainId: 97, retentionConfirmed: true, sequence: [
      { id: id + '-proof', method: 'eth_getProof', params: [contract.address, [contract.slots[0]], block] }
    ] }, quota: { plan: 'FREE', paidFallback: false, verifiedAt: 1000, remainingCU: 20, reservedCU: 20,
    reservationId: id + '-quota' }, limits: { maxCalls: 1, maxCU: 20, maxUSDMicros: 0 } });
const req = policy => ({ approvalId: policy.id, requestId: policy.plan.sequence[0].id, provider,
  method: policy.plan.sequence[0].method, params: policy.plan.sequence[0].params });
const approve = (gateway, lease, policy) => {
  const bytes = Buffer.from(JSON.stringify(policy));
  gateway.approve(admin, lease, bytes, sha256(bytes));
};

const old = openGateway(path, { ...deps, initialize: true });
let next;
let noFeeGateway;
try {
  const lease = old.takeover(admin, 0, 1090);
  assert.throws(() => approve(old, lease, frozen('external', 'EXTERNAL')), /INDEPENDENT_CHAPEL_CHECKPOINT_REQUIRED/);
  // This alternate checkpoint is a policy-branch test only. It is never
  // returned by the evidence verifier and has no path to an external sender.
  noFeeGateway = openGateway(join(dir, 'policy-only.db'), { ...deps, initialize: true,
    checkpoint: { scope: 'CHAPEL', status: 'CHAPEL_EVIDENCE_VERIFIED' } });
  const feeLease = noFeeGateway.takeover(admin, 0, 1090);
  const fee = frozen('fee', 'EXTERNAL');
  fee.quota.paidFallback = true;
  assert.throws(() => approve(noFeeGateway, feeLease, fee), /ZERO_COST_UNCONFIRMED/);
  assert.throws(() => approve(noFeeGateway, feeLease, frozen('still-disabled', 'EXTERNAL')), /EXTERNAL_ADAPTER_DISABLED/);
  const changed = frozen('changed-slot');
  changed.plan.sequence[0].params[1] = ['0x' + 'ff'.repeat(32)];
  assert.throws(() => approve(old, lease, changed), /SLOT_OUTSIDE_SCOPE/);
  const changedBlock = frozen('wrong-block');
  changedBlock.plan.sequence[0].params[2] = { blockHash: '0x' + 'aa'.repeat(32), requireCanonical: true };
  assert.throws(() => approve(old, lease, changedBlock), /ADDRESS_OR_BLOCK_OUTSIDE_SCOPE/);
  assert.equal(dispatches, 0);
  console.log('PASS no checkpoint, no free quota, changed slots or block and external adapter blocked before send');

  const expired = frozen('deadline');
  approve(old, lease, expired);
  let ready;
  before = () => new Promise(resolve => { ready = resolve; });
  const expiring = old.read(reader, lease, req(expired));
  time = 1091;
  ready();
  await assert.rejects(expiring, /GATEWAY_LEASE_EXPIRED_OR_STALE/);
  assert.equal(old.usage(admin, expired.id).calls, 0);
  time = 1000;

  const revoked = frozen('revoked');
  approve(old, lease, revoked);
  const revoking = old.read(reader, lease, req(revoked));
  old.revoke(admin, lease, revoked.id);
  ready();
  await assert.rejects(revoking, /APPROVAL_NOT_ACTIVE/);
  assert.equal(old.usage(admin, revoked.id).calls, 0);

  const cutover = frozen('cutover');
  approve(old, lease, cutover);
  const delayed = old.read(reader, lease, req(cutover));
  await assert.rejects(old.read(reader, lease, req(cutover)), /SINGLE_WRITER_BUSY/);
  next = openGateway(path, deps);
  const newest = next.takeover(admin, 1, 1090);
  ready();
  await assert.rejects(delayed, /STALE_FENCE/);
  assert.equal(dispatches, 0);
  before = async () => {};
  assert.equal(await next.read(reader, newest, req(cutover)), 'read-only');
  await assert.rejects(next.read(reader, newest, req(cutover)), /REQUEST_OUTSIDE_SCOPE/);
  assert.equal(dispatches, 1);
  assert.equal(next.usage(admin, cutover.id).cu, 20);
  console.log('PASS preparation-time expiry, revocation, old gateway takeover and duplicate request blocked');

  const late = frozen('expires-at-handoff');
  approve(next, newest, late);
  before = async () => {
    let count = 0;
    tick = () => ++count < 4 ? 1000 : 1091;
  };
  await assert.rejects(next.read(reader, newest, req(late)), /RPC request stopped/);
  tick = () => time;
  before = async () => {};
  const lateUsage = next.usage(admin, late.id);
  assert.equal(lateUsage.cu, 20);
  assert.equal(lateUsage.attempts[0].status, 'UNCERTAIN');
  assert.equal(dispatches, 1);
  console.log('PASS expiry at final handoff blocks mock writer after committed debit and retains conservative HOLD');

  const uncertain = frozen('uncertain');
  approve(next, newest, uncertain);
  mock = () => Promise.reject(Error('mock ACK lost'));
  await assert.rejects(next.read(reader, newest, req(uncertain)), /RPC request stopped/);
  const usage = next.usage(admin, uncertain.id);
  assert.equal(usage.calls, 1);
  assert.equal(usage.cu, 20);
  assert.equal(usage.status, 'HOLD');
  assert.equal(usage.attempts[0].status, 'UNCERTAIN');
  await assert.rejects(next.read(reader, newest, req(uncertain)), /APPROVAL_NOT_ACTIVE/);
  assert.equal(dispatches, 2);
  console.log('PASS synchronous handoff with lost ACK retains debit and closes approval without retry');
} finally {
  noFeeGateway?.close(admin);
  next?.close(admin);
  old.close(admin);
  rmSync(dir, { recursive: true });
}
