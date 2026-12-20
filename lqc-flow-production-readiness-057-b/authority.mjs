import { DatabaseSync } from 'node:sqlite';
import { closeSync, existsSync, openSync } from 'node:fs';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createAuditWriter } from '../lqc-flow-production-readiness-057-a/recovery-evidence.mjs';

export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const check = (ok, code) => { if (!ok) throw Error(code); };
const hex32 = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const integer = n => Number.isSafeInteger(n) && n >= 0;
const tag = value => typeof value === 'string' && /^[a-z0-9-]{1,80}$/.test(value);
const events = {
  fence: ['GATEWAY', 'EXECUTION_FENCE', 'REVOKED'],
  backup: ['BACKUP', 'CHECKPOINT', 'VERIFIED'],
  restore: ['BACKUP', 'SERVICE_STATE', 'RESTORED_READ_ONLY'],
  reject: ['BACKUP', 'CHECKPOINT', 'INTEGRITY_HOLD'],
  approved: ['GATEWAY', 'CHECKPOINT', 'VERIFIED'],
  consumed: ['GATEWAY', 'SERVICE_STATE', 'RESTORED_READ_ONLY']
};

// Adapt the 054-M/056-D single-authority, BEGIN IMMEDIATE and fencing pattern.
// This file is separate from, and never imported from, a restored backup.
export function openRecoveryAuthority(path, { authority, initialize = false, clock = Date.now, verifyFixtureEvidence } = {}) {
  check(typeof authority === 'string' && authority.length >= 24, 'AUTHORITY_REQUIRED');
  check(initialize ? !existsSync(path) : existsSync(path), 'AUTHORITY_STORE_UNAVAILABLE');
  if (initialize) closeSync(openSync(path, 'wx', 0o600));
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout=1000; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL');
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const head = () => get('SELECT * FROM head WHERE singleton=1');
  const restore = id => get('SELECT * FROM restores WHERE id=?', id);
  function atomic(callback) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = callback();
      db.exec('COMMIT');
      return value;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  try {
    if (initialize) {
      db.exec('PRAGMA journal_mode=WAL');
      atomic(() => {
        db.exec(`
          CREATE TABLE head(singleton INTEGER PRIMARY KEY CHECK(singleton=1), authority TEXT NOT NULL,
            epoch INTEGER NOT NULL DEFAULT 0, token TEXT, nonce_counter INTEGER NOT NULL DEFAULT 0);
          CREATE TABLE watermarks(domain TEXT PRIMARY KEY, generation INTEGER NOT NULL);
          CREATE TABLE restores(id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE, epoch INTEGER NOT NULL,
            context_digest TEXT NOT NULL, phase TEXT NOT NULL, permit TEXT UNIQUE, expires INTEGER);
          CREATE TABLE audit(seq INTEGER PRIMARY KEY, line TEXT NOT NULL);
        `);
        run('INSERT INTO head(singleton,authority) VALUES(1,?)', sha(authority));
      });
    }
    check(get('PRAGMA quick_check(1)').quick_check === 'ok' && head()?.authority === sha(authority), 'AUTHORITY_STORE_INVALID');
  } catch (error) { db.close(); throw error; }

  const audit = createAuditWriter(line => run('INSERT INTO audit(line) VALUES(?)', line.trimEnd()), clock);
  function fence(lease) {
    const current = head();
    check(lease?.epoch === current.epoch && typeof lease.token === 'string' && hex32(current.token) &&
      timingSafeEqual(Buffer.from(sha(lease.token), 'hex'), Buffer.from(current.token, 'hex')), 'STALE_RECOVERY_FENCE');
  }

  function takeover(expectedEpoch) {
    return atomic(() => {
      check(integer(expectedEpoch) && expectedEpoch < Number.MAX_SAFE_INTEGER &&
        head().epoch === expectedEpoch, 'RECOVERY_TAKEOVER_CONFLICT');
      const epoch = expectedEpoch + 1;
      const token = randomUUID();
      run('UPDATE head SET epoch=?,token=? WHERE singleton=1', epoch, sha(token));
      run("UPDATE restores SET phase='RECOVERY_HOLD' WHERE phase IN ('RESTORING','STAGED','PERMITTED')");
      audit(...events.fence);
      return { epoch, token };
    });
  }

  function allocateNonce(lease) {
    return atomic(() => {
      fence(lease);
      const count = head().nonce_counter + 1;
      check(integer(count), 'BACKUP_NONCE_EXHAUSTED');
      run('UPDATE head SET nonce_counter=? WHERE singleton=1', count);
      const nonce = Buffer.from('4c5143420000000000000000', 'hex');
      nonce.writeBigUInt64BE(BigInt(count), 4);
      return nonce;
    });
  }

  function noteBackup(lease) {
    atomic(() => { fence(lease); audit(...events.backup); });
  }

  function startRestore(lease, id, envelopeHash, context) {
    atomic(() => {
      fence(lease);
      check(tag(id) && hex32(envelopeHash) && integer(context.generation) &&
        context.executionEpoch < lease.epoch, 'RESTORE_CONTEXT_OR_EPOCH_INVALID');
      check(!restore(id) && !get('SELECT id FROM restores WHERE digest=?', envelopeHash), 'DUPLICATE_RESTORE');
      // One monotonic line per independent chain genesis and data kind.
      const domain = sha(JSON.stringify([context.chainId, context.genesis, context.kind]));
      const water = get('SELECT generation FROM watermarks WHERE domain=?', domain);
      check(!water || water.generation < context.generation, 'RESTORE_GENERATION_STALE');
      run(`INSERT INTO watermarks VALUES(?,?) ON CONFLICT(domain)
        DO UPDATE SET generation=excluded.generation`, domain, context.generation);
      run("INSERT INTO restores(id,digest,epoch,context_digest,phase) VALUES(?,?,?,?,'RESTORING')",
        id, envelopeHash, lease.epoch, sha(JSON.stringify(context)));
    });
  }

  function staged(lease, id, publish) {
    atomic(() => {
      fence(lease);
      check(restore(id)?.phase === 'RESTORING' && restore(id).epoch === lease.epoch, 'RESTORE_NOT_PENDING');
      publish();
      run("UPDATE restores SET phase='STAGED' WHERE id=?", id);
      audit(...events.restore);
    });
  }

  function hold(lease, id) {
    atomic(() => {
      fence(lease);
      if (run("UPDATE restores SET phase='RECOVERY_HOLD' WHERE id=? AND phase='RESTORING'", id).changes) {
        audit(...events.reject);
      }
    });
  }

  // An admission caller must provide a verified, separately authenticated
  // recovery decision, never the JSON embedded in the backup.
  function grant(lease, id, approvalBytes, approvalPin, evidence) {
    check(sha(approvalBytes) === approvalPin, 'RECOVERY_APPROVAL_PIN_MISMATCH');
    const approval = JSON.parse(Buffer.from(approvalBytes));
    check(typeof verifyFixtureEvidence === 'function', 'RECOVERY_VERIFIER_REQUIRED');
    return atomic(() => {
      fence(lease);
      const row = restore(id);
      check(row?.phase === 'STAGED' && row.epoch === lease.epoch, 'RESTORE_NOT_STAGED');
      check(approval.scope === 'LOCAL_MOCK_ONLY' && approval.restoreId === id &&
        approval.epoch === lease.epoch && approval.backupDigest === row.digest &&
        approval.contextDigest === row.context_digest && integer(approval.expires) && clock() < approval.expires &&
        hex32(approval.finalityPin) && hex32(approval.ledgerPin), 'RECOVERY_APPROVAL_SCOPE_MISMATCH');
      check(verifyFixtureEvidence({ approval, evidence, row }) === true, 'FINALITY_OR_LEDGER_HOLD');
      const permit = randomUUID();
      run("UPDATE restores SET phase='PERMITTED',permit=?,expires=? WHERE id=?", sha(permit), approval.expires, id);
      audit(...events.approved);
      return { restoreId: id, epoch: lease.epoch, permit, scope: 'LOCAL_MOCK_ONLY', financialExecutionAuthorized: false };
    });
  }

  function consumeMock(lease, permit) {
    return atomic(() => {
      fence(lease);
      const row = restore(permit?.restoreId);
      check(row?.phase === 'PERMITTED' && row.epoch === lease.epoch && permit.epoch === lease.epoch &&
        permit.scope === 'LOCAL_MOCK_ONLY' && typeof permit.permit === 'string' &&
        row.permit === sha(permit.permit) && clock() < row.expires, 'RECOVERY_PERMIT_INVALID');
      run("UPDATE restores SET phase='CONSUMED',permit=NULL WHERE id=?", permit.restoreId);
      audit(...events.consumed);
      return { state: 'MOCK_ADMISSION_CONSUMED', financialExecutionAuthorized: false };
    });
  }

  return { takeover, allocateNonce, noteBackup, startRestore, staged, hold, grant, consumeMock,
    status: restore, auditLines: () => db.prepare('SELECT line FROM audit ORDER BY seq').all().map(row => row.line),
    close: () => db.close() };
}
