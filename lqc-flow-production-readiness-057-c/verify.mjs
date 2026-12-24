import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { capability } from '../lqc-flow-production-readiness-054-n/transport.mjs';
import { openRecoveryAuthority, sha } from '../lqc-flow-production-readiness-057-b/authority.mjs';
import { fixturePolicy } from '../lqc-flow-production-readiness-057-b/fixture-policy.mjs';
import { restoreBackup, sealBackup } from '../lqc-flow-production-readiness-057-b/backup.mjs';
import { openMonitor } from './controller.mjs';
import { chains, sources } from './policy.mjs';
import { permitBinding, recoveryBridge } from './recovery-bridge.mjs';
import { readStatus, showRiskStatus } from './status.mjs';
import { randomBytes } from 'node:crypto';

const temp = await mkdtemp(join(tmpdir(), 'lqc057c-'));
const dbPath = join(temp, 'monitor.db');
const authorityPath = join(temp, 'recovery.db');
const fixture = await fixturePolicy();
const token = randomBytes(32);
const keyring = { copyKey: async () => Buffer.from(token) };
let now = 200_000;
let recoverySession;
const authority = openRecoveryAuthority(authorityPath, {
  initialize: true, authority: '057-C isolated recovery upstream', clock: () => now, verifyFixtureEvidence: fixture.verify
});
const operator = capability();
const capabilities = Object.fromEntries(sources.map(source => [source, capability()]));
const config = { authority: '057-C isolated monitor authority', operator, capabilities, clock: () => now,
  verifyRecovery: recoveryBridge({ ...fixture, currentRecovery: () => recoverySession }) };
let monitor = openMonitor(dbPath, { ...config, initialize: true });
const record = (source, chain, seq, data) => monitor.record(capabilities[source], { source, chain, seq, ...data });
const allow = (chain, service, action) => monitor.admission({ chain, service, action });
const row = (chain, service) => monitor.view(chain).services[service];
try {
  assert.equal(record('Oracle', 97, 1, { service: 'Spot', observedAtMs: 80_000, upstreamStatus: 'consistent' }), 'OBSERVED_NO_CLEAR');
  assert.equal(allow(97, 'Spot', 'QUOTE').monitor, 'NO_MONITOR_BLOCK');
  now++;
  assert.equal(allow(97, 'Spot', 'QUOTE').monitor, 'BLOCK');
  assert.equal(record('Oracle', 97, 2, { service: 'Spot', observedAtMs: now, upstreamStatus: 'consistent' }), 'OBSERVED_NO_CLEAR');
  assert.equal(row(97, 'Spot').state, 'RESTRICTED');
  record('Oracle', 97, 3, { service: 'Lending', observedAtMs: now, upstreamStatus: 'mismatch' });
  assert.equal(row(97, 'Lending').state, 'RESTRICTED');
  assert.equal(allow(97, 'Staking', 'SUBMIT').monitor, 'NO_MONITOR_BLOCK');
  assert.equal(allow(31337, 'Spot', 'SUBMIT').monitor, 'NO_MONITOR_BLOCK');
  assert.equal(allow(97, 'Lending', 'READ').monitor, 'NO_MONITOR_BLOCK');
  console.log('PASS 120-second Oracle boundary, silent expiry, mismatch, healthy report cannot clear, isolated routes');

  assert.throws(() => monitor.record(capabilities.Oracle, { source: 'Finality', chain: 97, seq: 1,
    type: 'FINALITY_CONFLICT' }), /UNAUTHORIZED/);
  assert.throws(() => record('QShield', 97, 1, { type: 'INVALID_SIGNATURE', service: 'Space' }), /SCOPE_DENIED/);
  record('Finality', 97, 1, { type: 'FINALITY_CONFLICT' });
  record('QShield', 97, 1, { type: 'INVALID_SIGNATURE', service: 'Staking' });
  record('Gateway', 31337, 1, { type: 'AUTHORITY_EXPIRED', service: 'Creator' });
  record('Ledger', 97, 1, { type: 'LEDGER_MISMATCH', service: 'Launchpad' });
  record('Backup', 97, 1, { type: 'BACKUP_TAMPER', service: 'Wallet' });
  for (const action of ['SETTLE', 'REFUND', 'RELEASE']) {
    assert.deepEqual(allow(31337, 'Intent/Solver', action), { monitor: 'BLOCK',
      reasons: ['FINALITY_CONFLICT'], executionAuthorized: false, reservationReleaseAllowed: false });
  }
  assert.equal(allow(97, 'Staking', 'SUBMIT').monitor, 'BLOCK');
  assert.equal(allow(31337, 'Creator', 'SUBMIT').monitor, 'BLOCK');
  assert.equal(allow(97, 'Launchpad', 'RELEASE').monitor, 'BLOCK');
  assert.equal(allow(97, 'Wallet', 'RESTORE').monitor, 'BLOCK');
  assert.equal(allow(97, 'Space', 'READ').monitor, 'NO_MONITOR_BLOCK');
  assert.equal(allow(97, 'Earn', 'SUBMIT').executionAuthorized, false);
  for (const action of ['ADMIN', 'FORCE_SETTLE', 'ASSET_MOVE']) {
    assert.throws(() => allow(97, 'Wallet', action), /OUTSIDE_MONITOR/);
  }
  console.log('PASS six signals map to isolated paths; bilateral finality holds; emergency gate has no financial authority');

  assert.equal(record('Backup', 97, 3, { type: 'BACKUP_TAMPER', service: 'Earn' }), 'ORDER_HOLD');
  assert.equal(record('Backup', 97, 2, { type: 'BACKUP_TAMPER', service: 'Space' }), 'LATE_REGISTERED');
  assert.equal(record('Backup', 97, 2, { type: 'BACKUP_TAMPER', service: 'Space' }), 'DUPLICATE');
  assert.equal(record('Backup', 97, 2, { type: 'BACKUP_TAMPER', service: 'Spot' }), 'ORDER_HOLD');
  assert.equal(record('Backup', 97, 2, { type: 'BACKUP_TAMPER', service: 'Spot' }), 'DUPLICATE');
  assert.equal(allow(97, 'Spot', 'RESTORE').monitor, 'BLOCK');
  assert.equal(allow(97, 'Earn', 'SUBMIT').monitor, 'NO_MONITOR_BLOCK');
  let lostLine;
  await assert.rejects(monitor.deliver(operator, async line => { lostLine = line; throw Error('fixture lost ACK'); }), /lost ACK/);
  monitor.close();
  monitor = openMonitor(dbPath, config);
  assert.equal(row(97, 'LQUSD').state, 'STOPPED');
  assert.equal(row(97, 'Space').state, 'RECOVERY_HOLD');
  assert.equal(monitor.view(97).collector, 'OUTBOX_PENDING');
  await assert.rejects(monitor.deliver(operator, async line => {
    assert.equal(line, lostLine);
    return 'wrong-id';
  }), /AUDIT_ACK_INVALID/);
  assert.equal(await monitor.deliver(operator, async line => {
    assert.equal(line, lostLine);
    const event = JSON.parse(line);
    assert.deepEqual(Object.keys(event), ['version', 'eventId', 'timeUtc', 'component', 'event', 'outcome']);
    return event.eventId;
  }), 'DELIVERED');
  console.log('PASS reordered and conflicting events fail closed; restart preserves state and retries same audit event ID');

  const lease = authority.takeover(0);
  const context = fixture.context(1, 0, 'fixture-057c');
  const frame = Buffer.alloc(4);
  frame.writeUInt32BE(fixture.ledger.length);
  const source = join(temp, 'fixture.payload');
  const encryptedPath = join(temp, 'fixture.backup');
  await writeFile(source, Buffer.concat([frame, fixture.ledger]), { mode: 0o600 });
  const quarantine = join(temp, 'quarantine');
  await mkdir(quarantine, { mode: 0o700 });
  const sealed = await sealBackup({ source, encryptedPath, context, keyring, authority, lease });
  const restoreApproval = Buffer.from(JSON.stringify({ restoreId: 'monitor-fixture', envelopeHash: sealed.sha256,
    payloadHash: sealed.payloadSha256, context }));
  await restoreBackup({ encryptedPath, quarantine, approvalBytes: restoreApproval, trustedPin: sha(restoreApproval),
    keyring, authority, lease });
  const recoveryApproval = Buffer.from(JSON.stringify({ scope: 'LOCAL_MOCK_ONLY', restoreId: 'monitor-fixture',
    epoch: lease.epoch, backupDigest: sealed.sha256, contextDigest: sha(JSON.stringify(context)), expires: now + 100_000,
    finalityPin: sha(fixture.finality), ledgerPin: sha(fixture.ledger) }));
  const permit = authority.grant(lease, 'monitor-fixture', recoveryApproval, sha(recoveryApproval),
    { finality: fixture.finality, ledger: fixture.ledger, context });
  recoverySession = { authority, lease, permit };
  const incident = 'QShield:97:1';
  const approval = { scope: 'LOCAL_MONITOR_RECOVERY', chain: 97, id: 'clear-staking', incident,
    epoch: lease.epoch, expires: now + 100_000, finalityPin: sha(fixture.finality), ledgerPin: sha(fixture.ledger),
    recoveryPin: sha(permitBinding({ incident, permit })) };
  const bytes = Buffer.from(JSON.stringify(approval));
  const proof = { finality: fixture.finality, ledger: fixture.ledger };
  const orderIncident = 'Backup:97:3:order:' + sha(JSON.stringify({
    source: 'Backup', chain: 97, seq: 3, service: 'Earn', signal: 'BACKUP_TAMPER'
  }));
  for (const [target, error] of [
    [orderIncident, /EVENT_ORDER_RECONCILIATION_REQUIRED/],
    ['Oracle:97:3', /ORACLE_RECOVERY_OBSERVATION_REQUIRED/]
  ]) {
    const id = target;
    monitor.review(operator, id);
    const denied = Buffer.from(JSON.stringify({ ...approval, incident: id, id: 'alternate-incident' }));
    assert.throws(() => monitor.release(operator, denied, sha(denied), proof), error);
  }
  assert.throws(() => monitor.release(operator, bytes, sha(bytes), proof), /SCOPE_INVALID/);
  monitor.review(operator, incident);
  assert.equal(row(97, 'Staking').state, 'RECOVERY_HOLD');
  assert.throws(() => monitor.release(operator, bytes, '0'.repeat(64), proof), /PIN_INVALID/);
  assert.throws(() => monitor.release(operator, bytes, sha(bytes), { ...proof, ledger: Buffer.from('wrong ledger') }), /EVIDENCE_OR_AUTHORITY/);
  const wrongEpoch = Buffer.from(JSON.stringify({ ...approval, epoch: lease.epoch + 1 }));
  assert.throws(() => monitor.release(operator, wrongEpoch, sha(wrongEpoch), proof), /EVIDENCE_OR_AUTHORITY/);
  assert.equal(allow(97, 'Staking', 'SUBMIT').monitor, 'BLOCK');
  assert.deepEqual(monitor.release(operator, bytes, sha(bytes), proof), {
    state: 'LOCAL_INCIDENT_CLOSED', executionAuthorized: false, reservationReleaseAllowed: false });
  assert.equal(allow(97, 'Staking', 'SUBMIT').monitor, 'NO_MONITOR_BLOCK');
  assert.equal(allow(97, 'Intent/Solver', 'SETTLE').monitor, 'BLOCK');
  assert.throws(() => monitor.release(operator, bytes, sha(bytes), proof), /SCOPE_INVALID/);
  assert.throws(() => authority.consumeMock(lease, permit), /PERMIT_INVALID/);
  console.log('PASS recovery requires explicit review, pinned finality and ledger, current authority and one-use 057-B approval');

  assert.equal(readStatus({ monitor, method: 'GET', chain: 97 }).status, 403);
  assert.equal(readStatus({ monitor, session: { authenticated: true, role: 'USER' }, method: 'POST', chain: 97 }).status, 405);
  for (const chain of chains) {
    const response = readStatus({ monitor, session: { authenticated: true, role: 'USER' }, method: 'GET', chain });
    assert.equal(response.status, 200);
    assert.equal(Object.keys(response.body.services).length, 11);
    assert.ok(!JSON.stringify(response.body).includes('QShield:97:1'));
    const nodes = [];
    const container = { ownerDocument: { createElement(tag) { return { tag, textContent: '' }; } },
      replaceChildren: () => nodes.splice(0), append: (...items) => nodes.push(...items) };
    showRiskStatus(container, response.body);
    assert.ok(nodes.some(node => node.textContent === '정지'));
    assert.ok(nodes.some(node => node.textContent === '정상' || node.textContent === '복구 대기'));
  }
  console.log('PASS authenticated read-only 11-service status and existing text renderer projection');

  const held = JSON.parse(fixture.ledger);
  for (const [name, expected] of [['source', 25n], ['destination', 130n]]) {
    assert.equal(held.records.reduce((sum, row) => sum + BigInt(row.retained[name]), 0n), expected * 10n ** 18n);
  }
  assert.equal(held.records.length, 10);
  assert.equal(held.released, 0);
  assert.ok(held.records.every(row => row.status === 'FINALITY_HOLD' && !row.terminal.finalized));
  console.log('PASS preserved 10 holds, 25/130 reservations, and zero releases');
} finally {
  monitor.close();
  authority.close();
  token.fill(0);
  await rm(temp, { recursive: true, force: true });
}
