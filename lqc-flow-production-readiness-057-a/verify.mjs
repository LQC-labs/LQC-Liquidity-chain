import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { admitFixtureBackup, createAuditWriter, sealFixtureBackup } from './recovery-evidence.mjs';

const held = JSON.parse(readFileSync(new URL('../lqc-flow-production-readiness-054-r/HELD-EVIDENCE.json', import.meta.url)));
const context = { scope: 'LOCAL_FIXTURE', chainId: 97, kind: 'RECOVERY_LEDGER', generation: 7, height: held.anchor.height,
  genesis: 'ab'.repeat(32), blockHash: held.anchor.block.slice(2), stateRoot: 'cd'.repeat(32), keyRef: 'fixture-ephemeral' };
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const key = randomBytes(32);
const otherKey = randomBytes(32);
try {
  const source = Buffer.from(JSON.stringify(held));
  const envelope = sealFixtureBackup(source, context, key);
  const approval = { sha256: sha256(envelope), minimumGeneration: 7, context };
  assert.equal(envelope.includes(source), false);
  assert.ok(!envelope.toString().includes(held.records[0].intent));
  assert.notDeepEqual(sealFixtureBackup(source, context, key), envelope);
  const restored = admitFixtureBackup(envelope, approval, key);
  assert.deepEqual(restored, { bytes: source, state: 'RESTORE_STAGING_ONLY', executionAuthorized: false });
  const copy = JSON.parse(restored.bytes);
  assert.equal(copy.records.length, 10);
  assert.equal(copy.released, 0);
  assert.ok(copy.records.every(item => item.status === 'FINALITY_HOLD' && !item.terminal.finalized));
  assert.equal(copy.records.reduce((sum, item) => sum + BigInt(item.retained.source), 0n), 25n * 10n ** 18n);
  assert.equal(copy.records.reduce((sum, item) => sum + BigInt(item.retained.destination), 0n), 130n * 10n ** 18n);
  console.log('PASS encrypted isolated export, unique IV and quarantine-only recovery, 10 holds and 25/130 unchanged');

  const heldResult = { state: 'RECOVERY_HOLD', executionAuthorized: false };
  const tamper = transform => {
    const parsed = JSON.parse(envelope);
    transform(parsed);
    const bytes = Buffer.from(JSON.stringify(parsed));
    return admitFixtureBackup(bytes, { ...approval, sha256: sha256(bytes) }, key);
  };
  assert.deepEqual(admitFixtureBackup(envelope, { ...approval, sha256: '0'.repeat(64) }, key), heldResult);
  assert.deepEqual(admitFixtureBackup(envelope, approval, otherKey), heldResult);
  assert.deepEqual(tamper(item => { item.data = (item.data[0] === '0' ? '1' : '0') + item.data.slice(1); }), heldResult);
  assert.deepEqual(tamper(item => { item.meta.height++; }), heldResult);
  const alteredMeta = { ...context, stateRoot: 'de'.repeat(32) };
  const altered = Buffer.from(JSON.stringify({ ...JSON.parse(envelope), meta: alteredMeta }));
  assert.deepEqual(admitFixtureBackup(altered, { ...approval, sha256: sha256(altered), context: alteredMeta }, key), heldResult);
  console.log('PASS transfer pin, wrong key, ciphertext corruption and authenticated metadata tampering reject');

  assert.deepEqual(admitFixtureBackup(envelope, { ...approval, minimumGeneration: 8 }, key), heldResult);
  assert.deepEqual(admitFixtureBackup(envelope, { ...approval, context: { ...context, chainId: 31337 } }, key), heldResult);
  assert.deepEqual(admitFixtureBackup(envelope, { ...approval, context: { ...context, keyRef: 'fixture-next' } }, key), heldResult);
  assert.throws(() => sealFixtureBackup(source, { ...context, scope: 'PRODUCTION' }, key), /BACKUP_CONTEXT_INVALID/);
  console.log('PASS rollback, alternate chain, key epoch substitution and production scope blocked');
} finally {
  key.fill(0);
  otherKey.fill(0);
}

const lines = [];
const writeAudit = createAuditWriter(line => lines.push(line), () => Date.UTC(2026, 11, 17, 9));
const sensitive = ['mock-private-key', 'Authorization: Bearer mock-token', 'user@example.invalid', 'https://node.invalid/?key=mock'];
for (const value of sensitive) {
  assert.throws(() => writeAudit('API', 'CHECKPOINT', value), /AUDIT_EVENT_UNAPPROVED/);
  assert.throws(() => writeAudit('API', { message: value }, 'INTEGRITY_HOLD'), /AUDIT_EVENT_UNAPPROVED/);
  writeAudit('API', 'CHECKPOINT', 'INTEGRITY_HOLD', { message: value });
}
assert.ok(lines.every(line => !sensitive.some(value => line.includes(value))));
assert.deepEqual(Object.keys(JSON.parse(lines[0])), ['version', 'eventId', 'timeUtc', 'component', 'event', 'outcome']);
assert.equal(new Set(lines.map(line => JSON.parse(line).eventId)).size, lines.length);
console.log('PASS audit output admits only fixed fields; injected secrets, endpoints and PII absent');
