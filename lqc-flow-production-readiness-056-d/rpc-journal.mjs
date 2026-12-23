import { DatabaseSync } from 'node:sqlite';
import { closeSync, existsSync, openSync } from 'node:fs';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { openReadConnection } from '../lqc-flow-production-readiness-049-d/rpc-connection.mjs';
import { sha256 } from '../lqc-flow-production-readiness-056-c/read-budget.mjs';

const prices = new Map(Object.entries({
  eth_chainId: 0, eth_getBlockByHash: 20, eth_getBlockByNumber: 20, eth_getProof: 20,
  eth_getCode: 20, eth_getTransactionReceipt: 20, eth_getRawTransactionByHash: 20
}));
const uint = n => Number.isSafeInteger(n) && n >= 0;
const id = value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const requireCondition = (ok, reason) => { if (!ok) throw Error(reason); };
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const providerOf = ({ sourceId, sourceVersion, endpoint, credentialRef }) =>
  [sourceId, sourceVersion, endpoint, credentialRef ?? null];

export function openRpcJournal(path, { authority, initialize = false, clock, transport, resolveAuth }) {
  requireCondition(typeof authority === 'string' && authority.length >= 20 &&
    typeof clock === 'function' && typeof transport === 'function', 'LOCAL_AUTHORITY_REQUIRED');
  requireCondition(initialize ? !existsSync(path) : existsSync(path), 'STORAGE_UNAVAILABLE');
  if (initialize) closeSync(openSync(path, 'wx', 0o600));
  const db = new DatabaseSync(path);
  const query = (sql, ...args) => db.prepare(sql).get(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  function atomic(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  const head = () => query('SELECT * FROM coordinator WHERE singleton=1');
  const owned = authorityHash => authorityHash === sha256(authority);

  try {
    db.exec('PRAGMA busy_timeout=1000; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON');
    if (initialize) {
      db.exec('PRAGMA journal_mode=WAL');
      atomic(() => {
        db.exec(`
          CREATE TABLE coordinator(singleton INTEGER PRIMARY KEY CHECK(singleton=1), authority TEXT NOT NULL,
            generation INTEGER NOT NULL, token TEXT);
          CREATE TABLE approvals(id TEXT PRIMARY KEY, pin TEXT NOT NULL, plan TEXT NOT NULL, reservation TEXT NOT NULL UNIQUE,
            next INTEGER NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0, cu INTEGER NOT NULL DEFAULT 0,
            usd_micros INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'ACTIVE');
          CREATE TABLE attempts(id TEXT PRIMARY KEY, approval_id TEXT NOT NULL REFERENCES approvals(id),
            ordinal INTEGER NOT NULL, generation INTEGER NOT NULL, cu INTEGER NOT NULL, status TEXT NOT NULL,
            UNIQUE(approval_id,ordinal));
        `);
        run('INSERT INTO coordinator VALUES(1,?,0,NULL)', sha256(authority));
      });
    }
    requireCondition(query('PRAGMA quick_check(1)').quick_check === 'ok' && owned(head()?.authority), 'STORAGE_INTEGRITY_OR_AUTHORITY');
  } catch (error) {
    db.close();
    throw error;
  }

  function fence(lease) {
    const current = head();
    requireCondition(lease?.generation === current.generation && typeof lease.token === 'string' &&
      typeof current.token === 'string' && timingSafeEqual(Buffer.from(sha256(lease.token), 'hex'),
        Buffer.from(current.token, 'hex')), 'STALE_FENCE');
  }

  function takeover(expectedGeneration) {
    return atomic(() => {
      const current = head();
      requireCondition(uint(expectedGeneration) && current.generation === expectedGeneration &&
        uint(expectedGeneration + 1), 'TAKEOVER_CONFLICT');
      const token = randomUUID();
      run('UPDATE coordinator SET generation=?,token=? WHERE singleton=1', expectedGeneration + 1, sha256(token));
      db.exec(`
        UPDATE approvals SET status='HOLD' WHERE status='ACTIVE' AND id IN
          (SELECT approval_id FROM attempts WHERE status IN ('RESERVED','STARTED'));
        UPDATE attempts SET status='UNCERTAIN' WHERE status IN ('RESERVED','STARTED');
      `);
      return { generation: expectedGeneration + 1, token };
    });
  }

  function limitsAt(approval, time) {
    const { expires, limits, quota } = approval;
    requireCondition(uint(time) && uint(expires) && time < expires, 'APPROVAL_EXPIRED');
    requireCondition(quota?.plan === 'FREE' && quota.paidFallback === false &&
      uint(quota.verifiedAt) && time >= quota.verifiedAt && time - quota.verifiedAt <= 300 &&
      uint(quota.remainingCU) && uint(quota.reservedCU) && id(quota.reservationId) &&
      uint(limits?.maxCalls) && uint(limits.maxCU) && limits.maxUSDMicros === 0, 'QUOTA_OR_COST_POLICY_INVALID');
    return Math.min(limits.maxCU, quota.remainingCU, quota.reservedCU);
  }

  function approve(lease, bytes, trustedPin) {
    requireCondition(sha256(bytes) === trustedPin, 'APPROVAL_PIN_MISMATCH');
    const approval = JSON.parse(Buffer.from(bytes));
    const { plan, limits } = approval;
    const totalBudget = limitsAt(approval, clock());
    requireCondition(id(approval.id) && plan?.chainId === 97 && plan.retentionConfirmed === true &&
      id(plan.sourceId) && typeof plan.sourceVersion === 'string' && typeof plan.endpoint === 'string' &&
      Array.isArray(plan.sequence) && plan.sequence.length > 0 && plan.sequence.length <= limits.maxCalls &&
      plan.sequence.every(item => id(item.id) && prices.has(item.method) && Array.isArray(item.params)) &&
      new Set(plan.sequence.map(item => item.id)).size === plan.sequence.length, 'APPROVAL_SCOPE_INVALID');
    const total = plan.sequence.reduce((sum, item) => sum + prices.get(item.method), 0);
    requireCondition(total <= totalBudget, 'PLAN_EXCEEDS_LIMIT');
    return atomic(() => {
      fence(lease);
      limitsAt(approval, clock());
      requireCondition(!query('SELECT id FROM approvals WHERE id=? OR reservation=?', approval.id, approval.quota.reservationId),
        'APPROVAL_OR_QUOTA_ALREADY_REGISTERED');
      run('INSERT INTO approvals(id,pin,plan,reservation) VALUES(?,?,?,?)',
        approval.id, trustedPin, JSON.stringify(approval), approval.quota.reservationId);
    });
  }

  const approvalAt = key => query('SELECT * FROM approvals WHERE id=?', key);
  const attemptAt = key => query('SELECT * FROM attempts WHERE id=?', key);
  const revoke = (lease, key) => atomic(() => {
    fence(lease);
    requireCondition(approvalAt(key), 'APPROVAL_UNKNOWN');
    run("UPDATE approvals SET status='REVOKED' WHERE id=?", key);
  });

  function authorizeRequest(lease, req, beforeStart) {
    fence(lease);
    const row = approvalAt(req.approvalId);
    requireCondition(row?.status === 'ACTIVE', 'APPROVAL_NOT_ACTIVE');
    const approval = JSON.parse(row.plan);
    const cap = limitsAt(approval, clock());
    const ordinal = beforeStart ? row.next - 1 : row.next;
    const permitted = approval.plan.sequence[ordinal];
    const recorded = attemptAt(req.requestId);
    const cu = prices.get(req.method);
    requireCondition(same(req.provider, providerOf(approval.plan)), 'PROVIDER_CHANGED');
    requireCondition(permitted?.id === req.requestId && permitted.method === req.method &&
      same(permitted.params, req.params), 'REQUEST_OUTSIDE_SCOPE');
    requireCondition(row.calls + Number(!beforeStart) <= approval.limits.maxCalls &&
      row.cu + (beforeStart ? 0 : cu) <= cap && row.usd_micros === 0, 'BUDGET_EXCEEDED');
    requireCondition(beforeStart ? recorded?.status === 'RESERVED' && recorded.generation === lease.generation :
      !recorded && !query("SELECT id FROM attempts WHERE approval_id=? AND status IN ('RESERVED','STARTED')", row.id),
    'DUPLICATE_OR_IN_FLIGHT');
    return { approval, ordinal, cu };
  }

  function finish(lease, req, certain) {
    atomic(() => {
      fence(lease);
      requireCondition(run("UPDATE attempts SET status=? WHERE id=? AND status IN ('RESERVED','STARTED')",
        certain ? 'COMPLETED' : 'UNCERTAIN', req.requestId).changes === 1, 'ATTEMPT_NOT_IN_FLIGHT');
      if (!certain) run("UPDATE approvals SET status='HOLD' WHERE id=? AND status='ACTIVE'", req.approvalId);
    });
  }

  async function request(lease, input) {
    const req = structuredClone(input);
    const { approval } = atomic(() => authorizeRequest(lease, req, false));
    const sequence = [{ method: req.method, params: req.params }];
    const plan = { ...approval.plan, sequence };
    const connection = await openReadConnection({ ...plan, approval: {
      ...plan, granted: true, zeroAdditionalCharge: true, maxCalls: 1
    } }, { transport, resolveAuth });
    atomic(() => {
      const { ordinal, cu } = authorizeRequest(lease, req, false);
      run("INSERT INTO attempts VALUES(?,?,?,?,?,'RESERVED')", req.requestId, req.approvalId, ordinal, lease.generation, cu);
      run('UPDATE approvals SET next=next+1,calls=calls+1,cu=cu+? WHERE id=?', cu, req.approvalId);
    });
    let answer;
    try {
      // The debit is already durable. Start the transport synchronously at the
      // fenced boundary. A live adapter must start dispatch before yielding.
      const pending = atomic(() => {
        authorizeRequest(lease, req, true);
        run("UPDATE attempts SET status='STARTED' WHERE id=?", req.requestId);
        const dispatch = connection.request(req.method, req.params);
        // If SQLite cannot commit after handoff, the durable debit still stands.
        dispatch.catch(() => {});
        return dispatch;
      });
      answer = await pending;
    } catch (error) {
      finish(lease, req, false);
      throw error;
    }
    finish(lease, req, true);
    return answer;
  }

  return { takeover, approve, revoke, request,
    usage: key => {
      const row = approvalAt(key);
      return row && { calls: row.calls, cu: row.cu, usdMicros: row.usd_micros, status: row.status,
        attempts: db.prepare('SELECT id,ordinal,generation,cu,status FROM attempts WHERE approval_id=? ORDER BY ordinal').all(key) };
    },
    close: () => db.close()
  };
}
