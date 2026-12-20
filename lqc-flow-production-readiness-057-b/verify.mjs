import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, open, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openRecoveryAuthority, sha } from './authority.mjs';
import { sealBackup, restoreBackup } from './backup.mjs';
import { fixturePolicy } from './fixture-policy.mjs';

const ownPath = fileURLToPath(import.meta.url);
const authorityId = '057-B offline fixture authority unique scope';
const oldKey = 'fixture-kek-1';
const newKey = 'fixture-kek-2';
const fixedClock = () => 1000;
const makeKeyring = keys => ({
  async copyKey(ref, purpose) {
    const record = keys[ref];
    if (!record || record.state === 'REVOKED' || (purpose === 'WRAP' && record.state !== 'ACTIVE'))
      throw Error('FIXTURE_KEY_USAGE_DENIED');
    return Buffer.from(record.bytes);
  }
});
const toApproval = (restoreId, snapshot) => Buffer.from(JSON.stringify({
  restoreId, envelopeHash: snapshot.sha256, payloadHash: snapshot.payloadSha256, context: snapshot.context
}));
const restoreArgs = (common, encryptedPath, name, snapshot) => {
  const approvalBytes = toApproval(name, snapshot);
  return { ...common, encryptedPath, approvalBytes, trustedPin: sha(approvalBytes) };
};
async function hashFile(path) {
  const h = createHash('sha256');
  for await (const block of createReadStream(path)) h.update(block);
  return h.digest('hex');
}

if (process.argv[2] === 'worker') {
  process.once('message', async ({ path, keys, lease, quarantine, encryptedPath, label, snapshot, mode }) => {
    for (const value of Object.values(keys)) value.bytes = Buffer.from(value.bytes, 'hex');
    const authority = openRecoveryAuthority(path, { authority: authorityId, clock: fixedClock });
    try {
      const start = performance.now();
      const data = await restoreBackup({ ...restoreArgs({ keyring: makeKeyring(keys), authority, lease, quarantine }, encryptedPath,
        label, snapshot), progress: mode === 'kill' ? async () => {
          process.send({ phase: 'RESTORING' });
          await new Promise(() => {});
        } : undefined });
      process.send({ ...data, elapsedMs: performance.now() - start, peakRssKiB: process.resourceUsage().maxRSS });
    } catch (error) {
      process.send({ error: error.message });
    } finally {
      authority.close();
      for (const value of Object.values(keys)) value.bytes.fill(0);
      process.disconnect();
    }
  });
} else {
  const workspace = dirname(dirname(ownPath));
  const root = await mkdtemp(join(workspace, '.lqc057b-fixture-'));
  const quarantine = join(root, 'quarantine');
  const journal = join(root, 'authority.sqlite');
  await mkdir(quarantine, { mode: 0o700 });
  const keys = { [oldKey]: { state: 'ACTIVE', bytes: randomBytes(32) }, [newKey]: { state: 'ACTIVE', bytes: randomBytes(32) } };
  const keyring = makeKeyring(keys);
  const policy = await fixturePolicy();
  const settings = { authority: authorityId, clock: fixedClock, verifyFixtureEvidence: policy.verify };
  let authority = openRecoveryAuthority(journal, { ...settings, initialize: true });
  let lease = authority.takeover(0);
  const common = () => ({ authority, lease, quarantine, keyring });
  const kids = new Set();
  function worker(encryptedPath, label, snapshot, mode) {
    const child = fork(ownPath, ['worker'], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    kids.add(child);
    const childExit = once(child, 'exit');
    childExit.then(() => kids.delete(child));
    const first = once(child, 'message');
    child.send({ path: journal, keys: Object.fromEntries(Object.entries(keys).map(([ref, value]) =>
      [ref, { state: value.state, bytes: value.bytes.toString('hex') }])), lease, quarantine, encryptedPath, label, snapshot, mode });
    return { child, childExit, first };
  }
  const fileFor = label => join(root, label + '.gcm');
  const ledgerFrame = Buffer.alloc(4);
  ledgerFrame.writeUInt32BE(policy.ledger.length);
  const sample = join(root, 'small.export');
  const smallBytes = Buffer.concat([ledgerFrame, policy.ledger, Buffer.from('opaque historical approval and lease data')]);
  try {
    await writeFile(sample, smallBytes, { mode: 0o600 });
    const seal = (label, generation, keyRef = newKey, source = sample) => sealBackup({ ...common(), source,
      encryptedPath: fileFor(label), context: policy.context(generation, 0, keyRef) });
    const small = await seal('small', 1, oldKey);
    authority.close();
    authority = openRecoveryAuthority(journal, settings);
    const next = await seal('next', 2);
    assert.notEqual(small.wrapNonce, next.wrapNonce);
    assert.equal(BigInt('0x' + next.wrapNonce), BigInt('0x' + small.wrapNonce) + 1n);
    keys[oldKey].state = 'DECRYPT_ONLY';
    await assert.rejects(seal('retired', 3, oldKey), /FIXTURE_KEY_USAGE_DENIED/);
    const restored = await restoreBackup(restoreArgs(common(), fileFor('small'), 'small', small));
    assert.deepEqual(await readFile(restored.outputPath), smallBytes);
    assert.equal(restored.financialExecutionAuthorized, false);
    assert.equal(authority.status('small').phase, 'STAGED');
    keys[oldKey].state = 'REVOKED';
    await assert.rejects(keyring.copyKey(oldKey, 'UNWRAP'), /FIXTURE_KEY_USAGE_DENIED/);
    console.log('PASS durable wrapping nonce across restart, decrypt-only rotation, revocation and quarantine-only restore');

    const approval = { scope: 'LOCAL_MOCK_ONLY', restoreId: 'small', epoch: lease.epoch, backupDigest: small.sha256,
      contextDigest: sha(Buffer.from(JSON.stringify(small.context))), expires: 1100,
      finalityPin: sha(policy.finality), ledgerPin: sha(policy.ledger) };
    const evidence = { context: small.context, finality: policy.finality, ledger: policy.ledger };
    const grant = (policyJson, e, pin) => {
      const bytes = Buffer.from(JSON.stringify(policyJson));
      return authority.grant(lease, 'small', bytes, pin ?? sha(bytes), e);
    };
    assert.throws(() => grant(approval, evidence, '0'.repeat(64)), /APPROVAL_PIN_MISMATCH/);
    assert.throws(() => grant(approval, { ...evidence, finality: Buffer.from('claimed finality') }), /FINALITY_OR_LEDGER_HOLD/);
    assert.throws(() => grant(approval, { ...evidence, ledger: Buffer.from('unreconciled') }), /FINALITY_OR_LEDGER_HOLD/);
    const permit = grant(approval, evidence);
    assert.deepEqual(authority.consumeMock(lease, permit), { state: 'MOCK_ADMISSION_CONSUMED', financialExecutionAuthorized: false });
    assert.throws(() => authority.consumeMock(lease, permit), /PERMIT_INVALID/);
    await assert.rejects(restoreBackup(restoreArgs(common(), fileFor('small'), 'duplicate', small)), /DUPLICATE_RESTORE/);
    console.log('PASS finality, ledger and separate approval required; one-use mock permit and duplicate restore blocked');

    // Tamper with authenticated ciphertext and pin this altered transfer digest,
    // so rejection depends on GCM and not merely the outer SHA-256.
    const damaged = Buffer.from(await readFile(fileFor('next')));
    damaged[damaged.length - 20] ^= 1;
    await writeFile(fileFor('damaged'), damaged, { mode: 0o600 });
    await assert.rejects(restoreBackup(restoreArgs(common(), fileFor('damaged'), 'damaged',
      { ...next, sha256: sha(damaged) })));
    assert.equal(authority.status('damaged').phase, 'RECOVERY_HOLD');
    assert.deepEqual(await readdir(join(quarantine, 'damaged')), []);
    const newer = await seal('trunc-source', 3);
    const truncated = (await readFile(fileFor('trunc-source'))).subarray(0, -8);
    await writeFile(fileFor('truncated'), truncated, { mode: 0o600 });
    await assert.rejects(restoreBackup(restoreArgs(common(), fileFor('truncated'), 'truncated',
      { ...newer, sha256: sha(truncated) })), /TRUNCATED/);
    const stale = await seal('stale', 2);
    await assert.rejects(restoreBackup(restoreArgs(common(), fileFor('stale'), 'stale', stale)), /GENERATION_STALE/);
    console.log('PASS authenticated ciphertext tampering, partial file and prior generation stay held');

    const pending = await seal('pending-permit', 4);
    await restoreBackup(restoreArgs(common(), fileFor('pending-permit'), 'pending-permit', pending));
    const pendingApproval = Buffer.from(JSON.stringify({ ...approval, restoreId: 'pending-permit', backupDigest: pending.sha256,
      contextDigest: sha(Buffer.from(JSON.stringify(pending.context))) }));
    const pendingPermit = authority.grant(lease, 'pending-permit', pendingApproval, sha(pendingApproval),
      { ...evidence, context: pending.context });
    assert.equal(authority.status('pending-permit').phase, 'PERMITTED');

    const interrupted = await seal('interrupted', 5);
    const child = worker(fileFor('interrupted'), 'interrupted', interrupted, 'kill');
    assert.deepEqual((await child.first)[0], { phase: 'RESTORING' });
    child.child.kill('SIGKILL');
    assert.deepEqual(await child.childExit, [null, 'SIGKILL']);
    const previousLease = lease;
    authority.close();
    authority = openRecoveryAuthority(journal, settings);
    lease = authority.takeover(previousLease.epoch);
    assert.throws(() => authority.consumeMock(previousLease, pendingPermit), /STALE_RECOVERY_FENCE/);
    assert.equal(authority.status('pending-permit').phase, 'RECOVERY_HOLD');
    assert.throws(() => authority.consumeMock(lease, pendingPermit), /RECOVERY_PERMIT_INVALID/);
    assert.equal(authority.status('interrupted').phase, 'RECOVERY_HOLD');
    assert.ok(!(await readdir(join(quarantine, 'interrupted'))).includes('snapshot.quarantine'));
    await assert.rejects(restoreBackup(restoreArgs(common(), fileFor('interrupted'), 'replayed', interrupted)), /DUPLICATE_RESTORE/);
    console.log('PASS SIGKILL in decryption, no published snapshot, restart fences old epoch and blocks replay');

    const bigFile = join(root, 'large.export');
    const size = 128 * 1024 * 1024;
    const fd = await open(bigFile, 'wx', 0o600);
    try {
      await fd.writeFile(smallBytes);
      const filler = randomBytes(1024 * 1024);
      for (let offset = smallBytes.length; offset < size;) {
        const { bytesWritten } = await fd.write(filler, 0, Math.min(filler.length, size - offset), offset);
        assert.ok(bytesWritten > 0);
        offset += bytesWritten;
      }
      await fd.sync();
    } finally { await fd.close(); }
    const large = await seal('large', 6, newKey, bigFile);
    const load = worker(fileFor('large'), 'large', large, 'measure');
    const [report] = await load.first;
    assert.equal((await load.childExit)[0], 0);
    assert.equal(report.state, 'RESTORE_STAGING_ONLY', report.error);
    assert.equal(report.bytes, size);
    assert.equal(await hashFile(report.outputPath), large.payloadSha256);
    const files = await Promise.all([bigFile, fileFor('large'), report.outputPath].map(stat));
    const stages = { sourceBytes: files[0].size, encryptedBytes: files[1].size, restoredBytes: files[2].size,
      allocatedBytes: files.reduce((sum, file) => sum + file.blocks * 512, 0) };
    console.log('PASS streamed 128 MiB fixture and independently reread restored SHA-256');
    console.log(JSON.stringify({ ...stages, restoreElapsedMs: Math.round(report.elapsedMs), restorePeakRssKiB: report.peakRssKiB,
      payloadSha256: large.payloadSha256 }));
    const audit = authority.auditLines();
    assert.ok(audit.every(line => {
      assert.deepEqual(Object.keys(JSON.parse(line)), ['version', 'eventId', 'timeUtc', 'component', 'event', 'outcome']);
      return !line.includes(oldKey) && !line.includes(newKey) && !line.includes(large.payloadSha256);
    }));
    console.log('PASS durable audit events use 057-A allowlisted projection only');
  } finally {
    for (const child of kids) child.kill();
    authority.close();
    for (const value of Object.values(keys)) value.bytes.fill(0);
    await rm(root, { recursive: true, force: true });
  }
}
