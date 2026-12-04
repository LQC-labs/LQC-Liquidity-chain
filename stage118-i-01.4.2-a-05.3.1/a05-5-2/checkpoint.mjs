// SPDX-License-Identifier: MIT
import {createHash} from 'node:crypto';
import {createReadStream,constants} from 'node:fs';
import {copyFile,chmod,link,lstat,mkdtemp,open,unlink,rmdir} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {backup,DatabaseSync} from 'node:sqlite';
import {getAddress,verifyMessage} from '../../dex/node_modules/ethers/lib.esm/index.js';

export function twoSignatures(message,signatures,authorities) {
  const expected=authorities.map(getAddress).sort();
  if (expected.length!==2||expected[0]===expected[1]||signatures.length!==2||
      signatures.map(signature=>verifyMessage(message,signature)).sort().join()!==expected.join()) {
    throw Error('Two independent approvals required');
  }
}

export const recoveryMessage=(scope,key,status,hash,blockHash)=>JSON.stringify([
  'LQC Space payout recovery v1',scope,key,status,hash,blockHash,
]);
export const checkpointMessage=checkpoint=>JSON.stringify([
  'LQC Space SQLite checkpoint v1',checkpoint.scope,checkpoint.sequence,checkpoint.sha256,
]);

async function fileHash(path) {
  const hash=createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest('hex');
}

export async function snapshotDatabase(source,destination,scope,sequence) {
  if (!Number.isSafeInteger(sequence)||sequence<1) throw Error('Invalid checkpoint sequence');
  const db=new DatabaseSync(source,{readOnly:true});
  try { await backup(db,destination); }
  finally { db.close(); }
  await chmod(destination,0o600);
  return {scope,sequence,sha256:await fileHash(destination)};
}

// The latest externally retained authenticated checkpoint is a required trust input.
export async function restoreDatabase({source,destination,checkpoint,latest,scope,authorities}) {
  for (const entry of [checkpoint,latest]) {
    if (entry.scope!==scope||!Number.isSafeInteger(entry.sequence)||entry.sequence<1||
        !/^[a-f0-9]{64}$/.test(entry.sha256)) throw Error('Invalid checkpoint');
    twoSignatures(checkpointMessage(entry),entry.signatures,authorities);
  }
  if (checkpoint.sequence!==latest.sequence||checkpoint.sha256!==latest.sha256) throw Error('Checkpoint rollback');
  if (await fileHash(source)!==checkpoint.sha256) throw Error('Backup integrity mismatch');
  const parent=dirname(destination);
  const quarantine=await mkdtemp(join(parent,'.lqc-restore-'));
  const staged=join(quarantine,'snapshot.sqlite');
  try {
    await copyFile(source,staged,constants.COPYFILE_EXCL);
    await chmod(staged,0o600);
    if (await fileHash(staged)!==checkpoint.sha256) throw Error('Restored integrity mismatch');
    for (const suffix of ['-wal','-shm','-journal']) {
      try { await lstat(destination+suffix); throw Error('Unexpected SQLite sidecar'); }
      catch(error) { if(error.code!=='ENOENT') throw error; }
    }
    const file=await open(staged,'r');
    try { await file.sync(); } finally { await file.close(); }
    await link(staged,destination);
    const directory=await open(parent,'r');
    try { await directory.sync(); } finally { await directory.close(); }
  } finally {
    try { await unlink(staged); } catch(error) { if(error.code!=='ENOENT') throw error; }
    await rmdir(quarantine);
  }
}
