import { DatabaseSync } from 'node:sqlite';
import { closeSync, existsSync, openSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { sameCapability } from '../lqc-flow-production-readiness-054-n/transport.mjs';
import { createAuditWriter } from '../lqc-flow-production-readiness-057-a/recovery-evidence.mjs';
import { affects, chains, check, classify, oracleEvent, services, sources, streamConflict, validAction, validService } from './policy.mjs';

const hash = input => createHash('sha256').update(input).digest('hex');
const integer = value => Number.isSafeInteger(value) && value >= 0;
const key = value => typeof value === 'string' && /^[a-z0-9-]{1,80}$/.test(value);
const hex32 = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const auditComponent = { Oracle: 'ORACLE', Finality: 'FINALITY', QShield: 'API', Gateway: 'GATEWAY', Ledger: 'VAULT', Backup: 'BACKUP' };
const rank = ['NORMAL', 'RESTRICTED', 'RECOVERY_HOLD', 'STOPPED'];

export function openMonitor(path, { initialize = false, authority, capabilities, operator, verifyRecovery, clock = Date.now }) {
  const secretList = [operator, ...sources.map(source => capabilities?.[source])];
  check(secretList.every(value => typeof value === 'string' && value.length >= 48) &&
    new Set(secretList).size === secretList.length && typeof authority === 'string' && authority.length >= 24,
  'CONTROL_CAPABILITIES_REQUIRED');
  check(initialize ? !existsSync(path) : existsSync(path), 'MONITOR_STORAGE_UNAVAILABLE');
  if (initialize) closeSync(openSync(path, 'wx', 0o600));
  const db = new DatabaseSync(path);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  function atomic(callback) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = callback();
      db.exec('COMMIT');
      return result;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  try {
    db.exec('PRAGMA busy_timeout=1000; PRAGMA synchronous=FULL');
    if (initialize) {
      db.exec('PRAGMA journal_mode=WAL');
      atomic(() => {
        db.exec(`
          CREATE TABLE identity(authority TEXT PRIMARY KEY);
          CREATE TABLE streams(source TEXT NOT NULL, chain INTEGER NOT NULL, high INTEGER NOT NULL,
            PRIMARY KEY(source,chain));
          CREATE TABLE oracle_samples(chain INTEGER NOT NULL, service TEXT NOT NULL, observed INTEGER NOT NULL, seq INTEGER NOT NULL,
            PRIMARY KEY(chain,service));
          CREATE TABLE events(source TEXT NOT NULL, chain INTEGER NOT NULL, seq INTEGER NOT NULL,
            digest TEXT NOT NULL, PRIMARY KEY(source,chain,seq));
          CREATE TABLE conflicts(source TEXT NOT NULL,chain INTEGER NOT NULL,seq INTEGER NOT NULL,digest TEXT NOT NULL,
            PRIMARY KEY(source,chain,seq,digest));
          CREATE TABLE incidents(id TEXT PRIMARY KEY, chain INTEGER NOT NULL, source TEXT NOT NULL, type TEXT NOT NULL,
            policy TEXT NOT NULL, phase TEXT NOT NULL);
          CREATE TABLE used_approvals(id TEXT PRIMARY KEY, pin TEXT NOT NULL UNIQUE);
          CREATE TABLE outbox(seq INTEGER PRIMARY KEY, event_id TEXT NOT NULL UNIQUE, line TEXT NOT NULL, delivered INTEGER NOT NULL DEFAULT 0);
        `);
        run('INSERT INTO identity VALUES(?)', hash(authority));
      });
    }
    check(get('PRAGMA quick_check(1)').quick_check === 'ok' &&
      get('SELECT authority FROM identity')?.authority === hash(authority), 'MONITOR_STORAGE_INVALID');
  } catch (error) { db.close(); throw error; }

  const audit = createAuditWriter(line => run('INSERT INTO outbox(event_id,line) VALUES(?,?)',
    JSON.parse(line).eventId, line), clock);
  const requireOperator = cap => check(sameCapability(cap, operator), 'RECOVERY_CONTROL_REQUIRED');

  function insertIncident(id, chain, source, type, rules) {
    if (run("INSERT OR IGNORE INTO incidents VALUES(?,?,?,?,?,'OPEN')",
      id, chain, source, type, JSON.stringify(rules)).changes) {
      audit(auditComponent[source], 'SERVICE_STATE', rules.state === 'STOPPED' && source === 'Finality'
        ? 'FINALITY_HOLD' : 'RECOVERY_HOLD');
    }
  }
  function latchSilentOracle() {
    for (const sample of all('SELECT * FROM oracle_samples')) {
      if (oracleEvent({ now: clock(), observedAtMs: sample.observed, upstreamStatus: 'consistent' })) {
        insertIncident(`Oracle:${sample.chain}:liveness:${sample.service}:${sample.observed}`, sample.chain,
          'Oracle', 'ORACLE_STALE', classify('Oracle', 'ORACLE_STALE', sample.service));
      }
    }
  }

  function record(cap, payload) {
    const { source, chain, seq, service } = payload;
    check(sources.includes(source) && sameCapability(cap, capabilities[source]) && chains.includes(chain) &&
      integer(seq) && seq > 0, 'MONITOR_EVENT_UNAUTHORIZED');
    const event = { source, chain, seq, service: service ?? null,
      type: source === 'Oracle' ? oracleEvent({ now: clock(), observedAtMs: payload.observedAtMs,
        upstreamStatus: payload.upstreamStatus }) : payload.type };
    const policy = event.type ? classify(source, event.type, event.service) : null;
    if (!policy) {
      check(source === 'Oracle' && typeof event.service === 'string' &&
        classify('Oracle', 'ORACLE_STALE', event.service), 'HEALTH_SCOPE_INVALID');
    }
    // The digest binds only producer-owned input. Clock-based observation is
    // evaluated only on first ingestion, so delayed duplicates cannot change it.
    const signature = hash(JSON.stringify({ source, chain, seq, service: event.service,
      signal: source === 'Oracle' ? [payload.upstreamStatus === 'consistent' ? 'CONSISTENT' : 'UNVERIFIED',
        integer(payload.observedAtMs) ? payload.observedAtMs : null] : event.type }));
    return atomic(() => {
      const previous = get('SELECT digest FROM events WHERE source=? AND chain=? AND seq=?', source, chain, seq);
      if (previous?.digest === signature || (previous && get(
        'SELECT 1 FROM conflicts WHERE source=? AND chain=? AND seq=? AND digest=?', source, chain, seq, signature))) {
        return 'DUPLICATE';
      }
      const high = get('SELECT high FROM streams WHERE source=? AND chain=?', source, chain)?.high ?? 0;
      const conflict = Boolean(previous) || seq > high + 1;
      const late = !previous && seq <= high;
      if (source === 'Oracle') latchSilentOracle();
      if (previous) run('INSERT INTO conflicts VALUES(?,?,?,?)', source, chain, seq, signature);
      if (conflict) {
        const incidentId = `${source}:${chain}:${seq}:order:${signature}`;
        insertIncident(incidentId, chain, source, 'EVENT_ORDER_UNCERTAIN', streamConflict(source));
      }
      if (!previous) {
        run('INSERT INTO events VALUES(?,?,?,?)', source, chain, seq, signature);
        run(`INSERT INTO streams VALUES(?,?,?) ON CONFLICT(source,chain)
          DO UPDATE SET high=max(high,excluded.high)`, source, chain, seq);
        if (policy) insertIncident(`${source}:${chain}:${seq}`, chain, source, event.type, policy);
        if (!policy && !late) run(`INSERT INTO oracle_samples VALUES(?,?,?,?) ON CONFLICT(chain,service)
          DO UPDATE SET observed=excluded.observed,seq=excluded.seq
          WHERE excluded.observed>=observed`, chain, event.service, payload.observedAtMs, seq);
      }
      return conflict ? 'ORDER_HOLD' : late ? 'LATE_REGISTERED' : policy ? 'RESTRICTED' : 'OBSERVED_NO_CLEAR';
    });
  }

  function active() {
    return atomic(() => {
      latchSilentOracle();
      return all("SELECT * FROM incidents WHERE phase!='CLOSED' ORDER BY id").map(row => {
        const policy = JSON.parse(row.policy);
        return { ...row, ...policy, state: row.phase === 'REVIEW' ? 'RECOVERY_HOLD' : policy.state };
      });
    });
  }
  function scope(route, alarms) {
    check(chains.includes(route.chain) && validService(route.service) && validAction(route.action), 'ACTION_OUTSIDE_MONITOR');
    return alarms.filter(alarm => affects(route, alarm));
  }
  function view(chain) {
    check(chains.includes(chain), 'CHAIN_NOT_SUPPORTED');
    const alarms = active();
    const result = {};
    for (const service of services) {
      const blocks = ['QUOTE', 'SUBMIT', 'CONFIRM', 'SETTLE', 'REFUND', 'RELEASE', 'RESTORE']
        .flatMap(action => scope({ chain, service, action }, alarms));
      result[service] = { state: rank[Math.max(0, ...blocks.map(item => rank.indexOf(item.state)))],
        reasons: [...new Set(blocks.map(item => item.type))] };
    }
    return { scope: 'LOCAL_MONITOR_ONLY', chain, operationalFinality: 'FINALITY_HOLD',
      productionReadiness: 'HOLD', services: result,
      collector: get('SELECT 1 AS pending FROM outbox WHERE delivered=0 LIMIT 1') ? 'OUTBOX_PENDING' : 'NO_PENDING_EVENTS' };
  }
  function review(cap, id) {
    requireOperator(cap);
    atomic(() => {
      check(run("UPDATE incidents SET phase='REVIEW' WHERE id=? AND phase='OPEN'", id).changes === 1,
        'INCIDENT_NOT_OPEN');
      const row = get('SELECT * FROM incidents WHERE id=?', id);
      audit(auditComponent[row.source], 'SERVICE_STATE', 'RECOVERY_HOLD');
    });
  }
  function release(cap, bytes, pin, evidence) {
    requireOperator(cap);
    check(typeof verifyRecovery === 'function' && hex32(pin) && hash(bytes) === pin, 'RECOVERY_APPROVAL_PIN_INVALID');
    const approval = JSON.parse(Buffer.from(bytes));
    return atomic(() => {
      const row = get('SELECT * FROM incidents WHERE id=?', approval.incident);
      const time = clock();
      check(row?.phase === 'REVIEW' && approval.scope === 'LOCAL_MONITOR_RECOVERY' &&
        approval.chain === row.chain && key(approval.id) && integer(time) &&
        integer(approval.expires) && time < approval.expires && integer(approval.epoch) &&
        [approval.finalityPin, approval.ledgerPin, approval.recoveryPin].every(hex32), 'RECOVERY_APPROVAL_SCOPE_INVALID');
      check(row.type !== 'EVENT_ORDER_UNCERTAIN', 'EVENT_ORDER_RECONCILIATION_REQUIRED');
      if (row.source === 'Oracle') {
        const affected = JSON.parse(row.policy).affected;
        const eventSeq = Number(row.id.split(':')[2]);
        for (const service of affected) {
          const sample = get('SELECT observed,seq FROM oracle_samples WHERE chain=? AND service=?', row.chain, service);
          check(sample && (!Number.isSafeInteger(eventSeq) || sample.seq > eventSeq) &&
            oracleEvent({ now: time, observedAtMs: sample.observed, upstreamStatus: 'consistent' }) === null,
          'ORACLE_RECOVERY_OBSERVATION_REQUIRED');
        }
      }
      check(!get('SELECT id FROM used_approvals WHERE id=? OR pin=?', approval.id, pin), 'RECOVERY_APPROVAL_CONSUMED');
      check(verifyRecovery({ approval, evidence, incident: row }) === true, 'RECOVERY_EVIDENCE_OR_AUTHORITY_HOLD');
      run('INSERT INTO used_approvals VALUES(?,?)', approval.id, pin);
      run("UPDATE incidents SET phase='CLOSED' WHERE id=?", row.id);
      audit(auditComponent[row.source], 'CHECKPOINT', 'VERIFIED');
      return { state: 'LOCAL_INCIDENT_CLOSED', executionAuthorized: false, reservationReleaseAllowed: false };
    });
  }
  let draining = false;
  async function deliver(cap, sink) {
    requireOperator(cap);
    check(!draining && typeof sink === 'function', 'AUDIT_COLLECTOR_BUSY_OR_INVALID');
    draining = true;
    try {
      const next = get('SELECT * FROM outbox WHERE delivered=0 ORDER BY seq LIMIT 1');
      if (!next) return 'EMPTY';
      const ack = await sink(next.line);
      check(ack === next.event_id, 'AUDIT_ACK_INVALID');
      atomic(() => run('UPDATE outbox SET delivered=1 WHERE seq=? AND event_id=?', next.seq, ack));
      return 'DELIVERED';
    } finally { draining = false; }
  }

  return { record, view, review, release, deliver,
    admission(route) {
      const relevant = scope(route, active());
      return { monitor: relevant.length ? 'BLOCK' : 'NO_MONITOR_BLOCK',
        reasons: [...new Set(relevant.map(row => row.type))], executionAuthorized: false, reservationReleaseAllowed: false };
    },
    close: () => db.close()
  };
}
