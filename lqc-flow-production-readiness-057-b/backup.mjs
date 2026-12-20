import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { constants, openSync, closeSync, fsyncSync, linkSync } from 'node:fs';
import { link, mkdir, open, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { check, sha } from './authority.mjs';

const maxBytes = 512 * 1024 * 1024;
const chunkBytes = 256 * 1024;
const format = 'LQC-057B-GCM-FIXTURE';
const kinds = new Set(['CHAIN_CHECKPOINT', 'TRANSACTION_JOURNAL', 'RECOVERY_LEDGER', 'RPC_APPROVAL_JOURNAL']);
const hex = (value, length) => typeof value === 'string' && value.length === length && /^[a-f0-9]+$/.test(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;

export function contextOf(obj) {
  check(obj?.scope === 'LOCAL_FIXTURE' && [97, 31337].includes(obj.chainId) &&
    kinds.has(obj.kind) && integer(obj.generation) && integer(obj.executionEpoch) && integer(obj.height) &&
    [obj.genesis, obj.blockHash, obj.stateRoot, obj.ledgerDigest].every(value => hex(value, 64)) &&
    typeof obj.keyRef === 'string' && /^fixture-[a-z0-9-]{1,64}$/.test(obj.keyRef), 'BACKUP_CONTEXT_INVALID');
  const { scope, kind, chainId, generation, executionEpoch, height, genesis, blockHash, stateRoot, ledgerDigest, keyRef } = obj;
  return { scope, kind, chainId, generation, executionEpoch, height, genesis, blockHash, stateRoot, ledgerDigest, keyRef };
}

const encode = value => Buffer.from(JSON.stringify(value));
const writeHandle = path => open(path, 'wx', 0o600);
async function syncDirectory(path) {
  const fd = await open(path, 'r');
  try { await fd.sync(); } finally { await fd.close(); }
}
async function fileOnly(path) {
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    check((await fd.stat()).isFile(), 'BACKUP_FILE_REQUIRED');
    return fd;
  } catch (error) { await fd.close(); throw error; }
}
async function readExact(fd, length, offset) {
  const bytes = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const result = await fd.read(bytes, done, length - done, offset + done);
    check(result.bytesRead > 0, 'BACKUP_TRUNCATED');
    done += result.bytesRead;
  }
  return bytes;
}

async function writeExact(fd, bytes, offset) {
  for (let cursor = 0; cursor < bytes.length;) {
    const result = await fd.write(bytes, cursor, bytes.length - cursor, offset + cursor);
    check(result.bytesWritten > 0, 'BACKUP_WRITE_FAILED');
    cursor += result.bytesWritten;
  }
}

async function transformFile({ input, output, start, end, outputStart, cipher, before, after, progress }) {
  let written = outputStart;
  for (let position = start; position < end;) {
    const source = await readExact(input, Math.min(chunkBytes, end - position), position);
    before.update(source);
    const result = cipher.update(source);
    try {
      after.update(result);
      await writeExact(output, result, written);
      written += result.length;
      if (progress) await progress(result.length);
    } finally {
      source.fill(0);
      result.fill(0);
    }
    position += source.length;
  }
  const tail = cipher.final();
  try {
    after.update(tail);
    await writeExact(output, tail, written);
  } finally { tail.fill(0); }
}

export async function sealBackup({ source, encryptedPath, context, keyring, authority, lease }) {
  const meta = contextOf(context);
  const input = await fileOnly(source);
  const scratch = encryptedPath + '.partial';
  let output;
  let ownScratch = false;
  let dataKey;
  let wrappingKey;
  try {
    const { size } = await input.stat();
    check(size > 0 && size <= maxBytes, 'BACKUP_SIZE_LIMIT');
    wrappingKey = await keyring.copyKey(meta.keyRef, 'WRAP');
    check(Buffer.isBuffer(wrappingKey) && wrappingKey.length === 32, 'FIXTURE_CUSTODY_REQUIRED');
    const wrapNonce = authority.allocateNonce(lease);
    dataKey = randomBytes(32);
    const dataNonce = randomBytes(12);
    const base = { format, meta, size, wrapNonce: wrapNonce.toString('hex'), dataNonce: dataNonce.toString('hex') };
    const wrap = createCipheriv('aes-256-gcm', wrappingKey, wrapNonce, { authTagLength: 16 });
    wrap.setAAD(encode(base));
    const encryptedKey = Buffer.concat([wrap.update(dataKey), wrap.final()]);
    const header = encode({ ...base, wrappedKey: encryptedKey.toString('hex'), wrapTag: wrap.getAuthTag().toString('hex') });
    const framing = Buffer.alloc(4);
    framing.writeUInt32BE(header.length);
    const cipher = createCipheriv('aes-256-gcm', dataKey, dataNonce, { authTagLength: 16 });
    cipher.setAAD(header);
    output = await writeHandle(scratch);
    ownScratch = true;
    await output.writeFile(Buffer.concat([framing, header]));
    const transfer = createHash('sha256').update(framing).update(header);
    const content = createHash('sha256');
    await transformFile({ input, output, start: 0, end: size, outputStart: 4 + header.length,
      cipher, before: content, after: transfer });
    const tag = cipher.getAuthTag();
    check((await output.write(tag, 0, tag.length, framing.length + header.length + size)).bytesWritten === tag.length,
      'BACKUP_TAG_WRITE_FAILED');
    check((await output.stat()).size === 4 + header.length + size + 16 && (await input.stat()).size === size,
      'BACKUP_SIZE_CHANGED');
    await output.sync();
    await link(scratch, encryptedPath);
    await syncDirectory(dirname(encryptedPath));
    authority.noteBackup(lease);
    return { sha256: transfer.update(tag).digest('hex'), payloadSha256: content.digest('hex'), bytes: size,
      context: meta, wrapNonce: base.wrapNonce };
  } finally {
    wrappingKey?.fill(0);
    dataKey?.fill(0);
    await Promise.all([input.close(), output?.close()]);
    if (ownScratch) await unlink(scratch);
  }
}

export async function restoreBackup({ encryptedPath, quarantine, approvalBytes, trustedPin, keyring, authority, lease, progress }) {
  check(sha(approvalBytes) === trustedPin, 'RESTORE_APPROVAL_PIN_MISMATCH');
  const approval = JSON.parse(Buffer.from(approvalBytes));
  const { restoreId, envelopeHash, payloadHash } = approval;
  const context = contextOf(approval.context);
  check(hex(envelopeHash, 64) && hex(payloadHash, 64), 'RESTORE_HASH_PIN_MISSING');
  authority.startRestore(lease, restoreId, envelopeHash, context);
  const privateDir = join(quarantine, restoreId);
  const scratch = join(privateDir, '.partial');
  const outputPath = join(privateDir, 'snapshot.quarantine');
  let input;
  let output;
  let ownsScratch = false;
  let committed = false;
  let published = false;
  let wrappingKey;
  let dataKey;
  try {
    await mkdir(privateDir, { mode: 0o700 });
    input = await fileOnly(encryptedPath);
    const framing = await readExact(input, 4, 0);
    const n = framing.readUInt32BE();
    check(n > 0 && n <= 8192, 'BACKUP_HEADER_LIMIT');
    const header = await readExact(input, n, 4);
    const { format: label, meta, size, wrapNonce, dataNonce, wrappedKey, wrapTag } = JSON.parse(header);
    check(label === format && JSON.stringify(contextOf(meta)) === JSON.stringify(context) &&
      integer(size) && size > 0 && size <= maxBytes && hex(wrapNonce, 24) && hex(dataNonce, 24) &&
      hex(wrappedKey, 64) && hex(wrapTag, 32), 'BACKUP_HEADER_SCOPE_INVALID');
    check((await input.stat()).size === 4 + n + size + 16, 'BACKUP_TRUNCATED_OR_SURPLUS');
    const tag = await readExact(input, 16, 4 + n + size);
    wrappingKey = await keyring.copyKey(context.keyRef, 'UNWRAP');
    check(Buffer.isBuffer(wrappingKey) && wrappingKey.length === 32, 'FIXTURE_CUSTODY_REQUIRED');
    const unwrap = createDecipheriv('aes-256-gcm', wrappingKey, Buffer.from(wrapNonce, 'hex'), { authTagLength: 16 });
    unwrap.setAAD(encode({ format, meta, size, wrapNonce, dataNonce }));
    unwrap.setAuthTag(Buffer.from(wrapTag, 'hex'));
    dataKey = Buffer.concat([unwrap.update(Buffer.from(wrappedKey, 'hex')), unwrap.final()]);
    const decipher = createDecipheriv('aes-256-gcm', dataKey, Buffer.from(dataNonce, 'hex'), { authTagLength: 16 });
    decipher.setAAD(header);
    decipher.setAuthTag(tag);
    output = await writeHandle(scratch);
    ownsScratch = true;
    const transfer = createHash('sha256').update(framing).update(header);
    const content = createHash('sha256');
    await transformFile({ input, output, start: 4 + n, end: 4 + n + size, outputStart: 0,
      cipher: decipher, before: transfer, after: content, progress });
    check(transfer.update(tag).digest('hex') === envelopeHash && content.digest('hex') === payloadHash &&
      (await output.stat()).size === size, 'RESTORE_DIGEST_MISMATCH');
    if (context.kind === 'RECOVERY_LEDGER') {
      const stagingReader = await fileOnly(scratch);
      try {
        const ledgerLength = (await readExact(stagingReader, 4, 0)).readUInt32BE();
        check(ledgerLength > 0 && ledgerLength <= 262144 && ledgerLength + 4 <= size, 'RECOVERY_LEDGER_FRAME_INVALID');
        check(sha(await readExact(stagingReader, ledgerLength, 4)) === context.ledgerDigest, 'RESTORED_LEDGER_MISMATCH');
      } finally { await stagingReader.close(); }
    }
    await output.sync();
    authority.staged(lease, restoreId, () => {
      // Publish without overwrite under the current fence, then commit STAGED.
      linkSync(scratch, outputPath);
      published = true;
      const directory = openSync(privateDir, 'r');
      try { fsyncSync(directory); } finally { closeSync(directory); }
    });
    committed = true;
    return { state: 'RESTORE_STAGING_ONLY', bytes: size, payloadSha256: payloadHash, outputPath,
      financialExecutionAuthorized: false };
  } catch (error) {
    authority.hold(lease, restoreId);
    throw error;
  } finally {
    wrappingKey?.fill(0);
    dataKey?.fill(0);
    await Promise.all([input?.close(), output?.close()]);
    if (ownsScratch) await unlink(scratch);
    if (!committed && published) await unlink(outputPath).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}
