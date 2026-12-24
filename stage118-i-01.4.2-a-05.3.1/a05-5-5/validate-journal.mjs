// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {deserialize} from 'node:v8';

const [path,scope]=process.argv.slice(2);
const [chain,vault,genesis]=scope.split(':');
const hash=value=>typeof value==='string'&&/^0x[0-9a-f]{64}$/i.test(value);
assert.match(chain,/^[1-9][0-9]*$/);
assert.match(vault,/^0x[a-f0-9]{40}$/);
assert.ok(hash(genesis));
const db=new DatabaseSync(path,{readOnly:true});
try {
  const marker=db.prepare('SELECT scope, mode FROM space_restore_guard').all();
  assert.deepEqual(marker.map(row=>[row.scope,row.mode]),[[scope,'REVIEW_ONLY']]);
  const rows=db.prepare('SELECT id,revision,state FROM ledger').all();
  assert.equal(rows.length,1);
  assert.equal(rows[0].id,1);
  assert.ok(Number.isSafeInteger(rows[0].revision)&&rows[0].revision>=0);
  const state=deserialize(rows[0].state);
  const payouts=state.spacePayouts??new Map(),approvals=state.spaceApprovalRequests??new Map();
  assert.ok(payouts instanceof Map&&approvals instanceof Map);
  const ids=new Set(),txHashes=new Set(),proofs=new Set(),pendingNonces=new Set();
  const assertKey=key=>assert.match(key,new RegExp('^'+chain+':'+vault+':0x[a-f0-9]{64}$'));
  for(const [key,row] of approvals){
    assertKey(key);
    assert.ok(hash(row.digest)&&hash(row.anchor?.hash)&&/^\d+$/.test(row.epoch)&&/^\d+$/.test(row.deadline));
    assert.ok(!ids.has(row.digest));
    ids.add(row.digest);
  }
  for(const [key,row] of payouts){
    assertKey(key);
    assert.ok(hash(row.anchor?.hash)&&hash(row.digest)&&['PENDING','PAID','REVERTED'].includes(row.status));
    assert.equal(String(row.chainId),chain);
    assert.equal(key,chain+':'+vault+':'+row.request.id.toLowerCase());
    assert.equal(row.tx.to.toLowerCase(),vault);
    if(row.status==='PENDING'){
      assert.ok(!row.hash&&!row.recoveryApproval);
      const nonce=row.tx.from.toLowerCase()+':'+BigInt(row.tx.nonce);
      assert.ok(!pendingNonces.has(nonce));
      pendingNonces.add(nonce);
      continue;
    }
    assert.ok(hash(row.hash)&&hash(row.blockHash)&&!txHashes.has(row.hash.toLowerCase()));
    txHashes.add(row.hash.toLowerCase());
    const proof=row.recoveryApproval;
    assert.ok(proof?.signatures?.length===2&&proof.signatures[0]!==proof.signatures[1]&&!proofs.has(proof.message));
    assert.deepEqual(JSON.parse(proof.message),[
      'LQC Space payout recovery v1',scope,key,row.status,row.hash,row.blockHash,
    ]);
    proofs.add(proof.message);
  }
  console.log(JSON.stringify({approvals:approvals.size,transactions:payouts.size,consumed:proofs.size}));
} finally { db.close(); }
