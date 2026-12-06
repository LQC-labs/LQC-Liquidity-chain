// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {Wallet,Transaction,id,keccak256} from '../../dex/node_modules/ethers/lib.esm/index.js';
import {createCoordinator} from './etcd-coordinator.mjs';
import {createCoordinatedSigner} from './coordinated-signing.mjs';
import {mockEtcd} from './mock-etcd.mjs';
import {initializeFencedLedger,openFencedLedger,captureInitializedJournal} from '../a06-6-4/fenced-ledger.mjs';

const keys=Array.from({length:2},()=>generateKeyPairSync('ed25519'));
const policy={scope:'isolated:Finance:test',deployment:'space-local',
  keys:keys.map(key=>key.publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('hex'))};
const data='0x1234';
const batchId=keccak256(data);
const intent={batchId,nonce:'0',epoch:'1'};
const draft={batchId,epoch:1n};
const wallet=new Wallet(id('local A-06.6.5 fixture'));
function attestation(version=1){
  const checkpoint={deployment:policy.deployment,sha256:String(version).repeat(64),version};
  const bundle={nonce:randomBytes(32).toString('hex')};
  const issued=Math.floor(Date.now()/1000),expires=issued+20;
  const message=Buffer.from('LQC_EXTERNAL_WITNESS_V1\0'+JSON.stringify([checkpoint,bundle.nonce,issued,expires]));
  bundle.responses=keys.map(key=>({checkpoint,challenge:bundle.nonce,issued,expires,
    signature:sign(null,message,key.privateKey).toString('hex')}));
  return bundle;
}

async function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'lqc-a06-6-5-'));
  const coordPath=join(dir,'coord.sqlite'),dbPath=join(dir,'ledger.sqlite');
  const backend=mockEtcd(coordPath),authority=createCoordinator(backend.call,policy);
  await authority.initialize(attestation(),'0');
  initializeFencedLedger(dbPath,policy,attestation());
  const store=openFencedLedger(dbPath,policy,captureInitializedJournal(dbPath));
  const localLease=store.acquire('fixture',30000);
  t.after(()=>{store.close();backend.close();rmSync(dir,{recursive:true,force:true});});
  const signer={async sign(request){
    const tx=Transaction.from({type:0,chainId:31337,to:wallet.address,data,nonce:0,gasLimit:21000n,gasPrice:1n});
    tx.signature=wallet.signingKey.sign(tx.unsignedHash);
    store.mutate(localLease,'finance-sign',state=>{
      state.financeTransactions=new Map([[request.batchId,{hash:tx.hash,status:'SIGNED_PENDING',tx:{nonce:'0'}}]]);
    });
    return {hash:tx.hash,raw:tx.serialized};
  }};
  return {backend,authority,coordPath,store,signer};
}

test('checkpoint CAS rejects authentic stale attestation after a competing update',async t=>{
  const {backend,authority}=await fixture(t);
  const lock=await authority.acquire();
  const stale=attestation();
  const raced=createCoordinator(async(path,body)=>{
    if(path==='/v3/kv/txn')await authority.advance(lock,attestation(2));
    return backend.call(path,body);
  },policy);
  await assert.rejects(raced.reserve(lock,stale,intent),/CAS rejected/);
  await assert.rejects(authority.reserve(lock,stale,intent),/Stale checkpoint/);
  assert.equal((await authority.inspect()).value.reservation,null);
});

test('one coordinator wins lock and a stale holder cannot commit after expiry',async t=>{
  const {authority,backend}=await fixture(t);
  const locks=await Promise.allSettled([authority.acquire(),authority.acquire()]);
  assert.equal(locks.filter(result=>result.status==='fulfilled').length,1);
  const lock=locks.find(result=>result.status==='fulfilled').value;
  const reservation=await authority.reserve(lock,attestation(),intent);
  backend.expire();
  const successor=await authority.acquire();
  assert.ok(BigInt(successor.fence)>BigInt(lock.fence));
  await assert.rejects(authority.commit(lock,attestation(),reservation,id('hash')),/CAS rejected/);
  await assert.rejects(authority.reserve(successor,attestation(),intent),/unavailable/);
  await assert.rejects(authority.advance(successor,attestation(2)),/Unresolved/);
});

test('raw bytes leave only after SQLite journal and authoritative issued record agree',async t=>{
  const {authority,store,signer}=await fixture(t);
  const lock=await authority.acquire();
  const boundary=createCoordinatedSigner({authority,lock,attest:attestation,store,signer});
  const signed=await boundary.sign(draft,0);
  const state=(await authority.inspect()).value;
  assert.equal(state.reservation.status,'ISSUED');
  assert.equal(state.reservation.transactionHash,signed.hash);
  assert.equal((await boundary.recover()).journalHash,signed.hash);
  await assert.rejects(boundary.sign(draft,0),/Unresolved local Finance journal/);
});

test('lost commit response withholds output and preserves both records for reconciliation',async t=>{
  const {authority,backend,store,signer}=await fixture(t);
  const lock=await authority.acquire();
  const unreliable=createCoordinator(async(path,body)=>{
    const result=await backend.call(path,body);
    const entry=body.success?.[0]?.request_put?.value;
    if(entry&&JSON.parse(Buffer.from(entry,'base64')).reservation?.status==='ISSUED')throw Error('network disconnected');
    return result;
  },policy);
  const boundary=createCoordinatedSigner({authority:unreliable,lock,attest:attestation,store,signer});
  await assert.rejects(boundary.sign(draft,0),/network disconnected/);
  assert.equal((await authority.inspect()).value.reservation.status,'ISSUED');
  assert.equal((await boundary.recover()).status,'BLOCKED_RECONCILE_ON_CHAIN');
});

test('coordinator failure before reservation never invokes the signing key',async t=>{
  const {authority,store}=await fixture(t);
  const lock=await authority.acquire();
  let called=false;
  const disconnected=createCoordinator(async()=>{throw Error('coordinator disconnected');},policy);
  const boundary=createCoordinatedSigner({authority:disconnected,lock,attest:attestation,store,
    signer:{sign(){called=true;}}});
  await assert.rejects(boundary.sign(draft,0),/coordinator disconnected/);
  assert.equal(called,false);
  assert.equal(store.load().state.financeTransactions,undefined);
});

test('forced process termination leaves durable reservation and drains neither nonce nor journal',async t=>{
  const {authority,coordPath,store,signer}=await fixture(t);
  const child=spawn(process.execPath,['--input-type=module','-e',`
    import {mockEtcd} from './mock-etcd.mjs';
    import {createCoordinator} from './etcd-coordinator.mjs';
    const {path,policy,intent,bundle}=JSON.parse(process.argv[1]);
    const server=mockEtcd(path),authority=createCoordinator(server.call,policy);
    const lock=await authority.acquire();
    await authority.reserve(lock,bundle,intent);
    process.stdout.write('reserved\\n');
    setInterval(()=>{},10000);
  `,JSON.stringify({path:coordPath,policy,intent,bundle:attestation()})],{stdio:['ignore','pipe','inherit']});
  const exit=once(child,'exit');
  const ready=Promise.race([once(child.stdout,'data'),exit.then(()=>{throw Error('Fixture worker exited before reserving');})]);
  try {assert.match((await ready)[0].toString(),/reserved/);}
  finally {child.kill('SIGKILL');}
  assert.equal((await exit)[1],'SIGKILL');
  const boundary=createCoordinatedSigner({authority,attest:attestation,store,signer});
  assert.equal((await boundary.recover()).status,'BLOCKED_JOURNAL_MISSING');
  assert.equal((await authority.inspect()).value.nextNonce,'0');
});


test('local pending transaction without authoritative reservation blocks recovery and new issuance',async t=>{
  const {authority,store,signer}=await fixture(t);
  const lock=await authority.acquire();
  await signer.sign(draft);
  const boundary=createCoordinatedSigner({authority,lock,attest:attestation,store,signer});
  assert.equal((await boundary.recover()).status,'BLOCKED_ORPHAN_JOURNAL');
  await assert.rejects(boundary.sign(draft,0),/Unresolved local Finance journal/);
  assert.equal((await authority.inspect()).value.reservation,null);
});
