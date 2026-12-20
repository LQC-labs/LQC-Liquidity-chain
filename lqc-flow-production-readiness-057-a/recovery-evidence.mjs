import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';

const maxBytes = 8 * 1024 * 1024;
const evidenceKinds = new Set(['CHAIN_CHECKPOINT', 'TRANSACTION_JOURNAL', 'RECOVERY_LEDGER', 'RPC_APPROVAL_JOURNAL']);
const components = new Set(['API', 'RPC', 'FINALITY', 'SOLVER', 'ORACLE', 'VAULT', 'BACKUP', 'GATEWAY']);
const events = new Map([
  ['CHECKPOINT', new Set(['VERIFIED', 'INTEGRITY_HOLD'])],
  ['SERVICE_STATE', new Set(['RECOVERY_HOLD', 'FINALITY_HOLD', 'RESTORED_READ_ONLY'])],
  ['EXECUTION_FENCE', new Set(['REVOKED', 'CONFLICT', 'SUBMISSION_UNKNOWN'])]
]);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const requireState = (condition, code) => { if (!condition) throw Error(code); };
const hex = (value, length) => typeof value === 'string' && value.length === length && /^[a-f0-9]+$/.test(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;

function contextOf(context) {
  requireState(context?.scope === 'LOCAL_FIXTURE' && [97, 31337].includes(context.chainId) &&
    evidenceKinds.has(context.kind) && integer(context.generation) && integer(context.height) &&
    hex(context.genesis, 64) && hex(context.blockHash, 64) && hex(context.stateRoot, 64) &&
    typeof context.keyRef === 'string' && /^fixture-[a-z0-9-]{1,64}$/.test(context.keyRef),
  'BACKUP_CONTEXT_INVALID');
  return { scope: context.scope, chainId: context.chainId, kind: context.kind, generation: context.generation,
    height: context.height, genesis: context.genesis, blockHash: context.blockHash, stateRoot: context.stateRoot,
    keyRef: context.keyRef };
}

// This envelope wraps only an already consistent checkpoint or journal export.
export function sealFixtureBackup(bytes, context, key) {
  requireState(Buffer.isBuffer(bytes) && bytes.length <= maxBytes && Buffer.isBuffer(key) && key.length === 32,
    'BACKUP_INPUT_INVALID');
  const meta = contextOf(context);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(JSON.stringify(meta)));
  const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.from(JSON.stringify({ version: 1, meta, iv: iv.toString('hex'),
    data: ciphertext.toString('hex'), tag: cipher.getAuthTag().toString('hex') }));
}

// The expected context, minimum generation and transfer digest come from
// independent, locally approved recovery control, never from the backup.
export function admitFixtureBackup(envelope, approved, key) {
  let part;
  try {
    requireState(Buffer.isBuffer(envelope) && envelope.length <= 2 * maxBytes + 4096 &&
      Buffer.isBuffer(key) && key.length === 32 && hex(approved?.sha256, 64), 'RESTORE_INPUT_INVALID');
    requireState(digest(envelope) === approved.sha256, 'BACKUP_DIGEST_MISMATCH');
    const seal = JSON.parse(envelope);
    const meta = contextOf(seal.meta);
    requireState(integer(approved.minimumGeneration) && meta.generation >= approved.minimumGeneration,
      'BACKUP_GENERATION_STALE');
    requireState(JSON.stringify(meta) === JSON.stringify(contextOf(approved.context)), 'BACKUP_CONTEXT_MISMATCH');
    requireState(seal.version === 1 && hex(seal.iv, 24) && hex(seal.tag, 32) &&
      typeof seal.data === 'string' && seal.data.length <= 2 * maxBytes && seal.data.length % 2 === 0 &&
      (seal.data === '' || hex(seal.data, seal.data.length)), 'BACKUP_FORMAT_INVALID');
    const decrypt = createDecipheriv('aes-256-gcm', key, Buffer.from(seal.iv, 'hex'), { authTagLength: 16 });
    decrypt.setAAD(Buffer.from(JSON.stringify(meta)));
    decrypt.setAuthTag(Buffer.from(seal.tag, 'hex'));
    part = decrypt.update(Buffer.from(seal.data, 'hex'));
    const bytes = Buffer.concat([part, decrypt.final()]);
    return { bytes, state: 'RESTORE_STAGING_ONLY', executionAuthorized: false };
  } catch {
    return { state: 'RECOVERY_HOLD', executionAuthorized: false };
  } finally {
    part?.fill(0);
  }
}

// Project onto a finite event vocabulary. Raw objects, exception messages,
// endpoints and account identifiers cannot appear in the output.
export function createAuditWriter(write, clock) {
  return (component, event, outcome) => {
    requireState(components.has(component) && events.get(event)?.has(outcome), 'AUDIT_EVENT_UNAPPROVED');
    const time = clock();
    requireState(integer(time) && time <= 8640000000000000, 'AUDIT_CLOCK_INVALID');
    write(JSON.stringify({ version: 1, eventId: randomUUID(), timeUtc: new Date(time).toISOString(),
      component, event, outcome }) + '\n');
  };
}
