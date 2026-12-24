// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {openLedger} from '../../lqc-creator-space-04/app/ledger.mjs';
import {openLocalSpacePayouts} from './payout-service.mjs';
import {DatabaseSync} from 'node:sqlite';
import {observeSpaceRecovery,spaceRecoveryAnchor} from './space-recovery.mjs';

const endpoint=process.argv[2];
assert.match(endpoint,/^http:\/\/127\.0\.0\.1:\d+$/);
async function node(method,params=[]){
  const response=await fetch(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
    headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
  const result=await response.json();
  if(result.error)throw Error(result.error.message);
  return result.result;
}
const methods=new Set();
const rpc=(method,params)=>{methods.add(method);return node(method,params);};
assert.match(await node('web3_clientVersion'),/anvil/i);
assert.equal(await node('eth_chainId'),'0x7a69');
const [from,to,other]=await node('eth_accounts');
const makeRow=async()=>({
  chainId:31337,anchor:await spaceRecoveryAnchor(rpc,31337),
  tx:{from,to,nonce:await node('eth_getTransactionCount',[from,'latest']),data:'0x',value:'0x0'},
});
async function checkFinal(row){
  for(let attempt=0;attempt<20;attempt++){
    const result=await observeSpaceRecovery(rpc,row);
    if(!result.checkpoint)return result;
    row={...row,recoveryScan:result.checkpoint};
  }
  throw Error('Bounded search failed');
}
const row=await makeRow();
const pending=await observeSpaceRecovery(rpc,row);
assert.match(pending.status,/^PENDING$/);
assert.equal((await observeSpaceRecovery(rpc,{...row,anchor:null})).status,'RECOVERY_ANCHOR_MISSING');
await assert.rejects(observeSpaceRecovery(rpc,{...row,anchor:{...row.anchor,hash:'0x'+'11'.repeat(32)}}),/RecoveryAnchorReorg/);
console.log('PASS canonical anchor, missing anchor and unresolved transaction fail closed');

const txHash=await node('eth_sendTransaction',[row.tx]);
assert.equal((await observeSpaceRecovery(rpc,row)).status,'PENDING');
await node('anvil_mine',['0x42']);
const found=await checkFinal(row);
assert.equal(found.status,'FOUND');
assert.equal(found.hash,txHash);
assert.equal(found.receipt.status,'0x1');
console.log('PASS actual Anvil hashless recovery by sender, nonce and transaction identity only after finality');

const conflict=await makeRow();
const replacement=await node('eth_sendTransaction',[{...conflict.tx,to:other}]);
await node('anvil_mine',['0x42']);
const result=await checkFinal(conflict);
assert.equal(result.status,'CONFLICT_PENDING');
assert.equal(result.replacement.hash,replacement);
assert.notEqual(result.status,'FOUND');
assert.ok(!methods.has('eth_sendTransaction'));
console.log('PASS different request with same nonce is held without a success result or recovery send');

const dir=mkdtempSync(join(tmpdir(),'space-recovery-regression-'));
try {
  const file=join(dir,'journal.sqlite');
  const id='0x'+'22'.repeat(32);
  const key=`31337:${to.toLowerCase()}:${id}`;
  const genesisHash=(await node('eth_getBlockByNumber',['0x0',false])).hash;
  const settings={endpoint,dbPath:file,witnessTransport:rpc,config:{
    vault:to,legacyVault:other,certificate:id,genesisHash,
    roles:{treasury:from,approver:from,activationAuthority:from,payoutExecutor:from,payoutGate:from},
  }};
  const sdk=await openLocalSpacePayouts(settings);
  const journal=openLedger(file);
  const {state,revision}=journal.load();
  state.spacePayouts=new Map([[key,{...conflict,request:{id},status:'PENDING'}]]);
  assert.ok(journal.commit(revision,state));
  journal.close();
  assert.equal(await sdk.recover(key),'CONFLICT_PENDING');
  sdk.close();
  await assert.rejects(openLocalSpacePayouts(settings),/requires authenticated restore/);
  const db=new DatabaseSync(file);
  db.exec('CREATE TABLE space_restore_guard(scope TEXT, mode TEXT)');
  db.prepare('INSERT INTO space_restore_guard VALUES (?,?)').run(
      `31337:${to.toLowerCase()}:${genesisHash}`,'REVIEW_ONLY');
  db.close();
  const restored=await openLocalSpacePayouts({...settings,config:{...settings.config,
    restoredSha256:createHash('sha256').update(readFileSync(file)).digest('hex')}});
  try {
    assert.equal(await restored.recover(key),'CONFLICT_PENDING');
    await assert.rejects(restored.reserveExecution({id}),/review-only/);
  } finally {restored.close();}
  const persisted=openLedger(file);
  const entry=persisted.load().state.spacePayouts.get(key);
  assert.equal(entry.recoveryConflict.hash,replacement);
  assert.equal(entry.status,'PENDING');
  assert.equal(entry.hash,undefined);
  persisted.close();
  console.log('PASS actual Space SQLite preserves conflict after reopen and blocks resubmission');
} finally {rmSync(dir,{recursive:true,force:true});}
