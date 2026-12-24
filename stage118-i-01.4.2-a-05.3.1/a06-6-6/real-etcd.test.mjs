// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomBytes,sign,randomUUID} from 'node:crypto';
import {mkdtempSync,openSync,closeSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {Wallet,Transaction,id,keccak256} from '../../dex/node_modules/ethers/lib.esm/index.js';
import {createCoordinator,loopbackEtcd} from '../a06-6-5/etcd-coordinator.mjs';
import {createCoordinatedSigner} from '../a06-6-5/coordinated-signing.mjs';
import {requestWitnessBundle} from '../a06-6-1/witness-client.mjs';
import {initializeFencedLedger,openFencedLedger,captureInitializedJournal} from '../a06-6-4/fenced-ledger.mjs';

const bin=process.env.ETCD_BIN;
const port=Number(process.env.ETCD_TEST_PORT??19660);
assert.ok(bin&&Number.isInteger(port)&&port>=1024&&port<=65530);
const url=port=>`http://127.0.0.1:${port}`;
const members=Array.from({length:3},(_,i)=>({
  name:`member${i}`,client:url(port+i),peer:url(port+3+i),
}));
const initial=members.map(m=>`${m.name}=${m.peer}`).join(',');
const token=randomUUID();
const data='0x1234',batchId=keccak256(data);
const draft={batchId,epoch:1n},intent={batchId,nonce:'0',epoch:'1'};
const wallet=new Wallet(id('local etcd fixture signer only'));
const keys=Array.from({length:2},()=>generateKeyPairSync('ed25519'));
const publicKeys=keys.map(key=>key.publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('hex'));

async function until(check,message,ms=18000) {
  const deadline=Date.now()+ms;
  while(Date.now()<deadline){
    try{const result=await check();if(result)return result;}catch{}
    await delay(130);
  }
  throw Error(message);
}
function fixtureAttestation(version=1){
  const checkpoint={deployment:'space-local',sha256:String(version).repeat(64),version};
  const nonce=randomBytes(32).toString('hex');
  const issued=Math.floor(Date.now()/1000),expires=issued+20;
  const message=Buffer.from('LQC_EXTERNAL_WITNESS_V1\0'+JSON.stringify([checkpoint,nonce,issued,expires]));
  return {nonce,responses:keys.map(key=>({checkpoint,challenge:nonce,issued,expires,
    signature:sign(null,message,key.privateKey).toString('hex')}))};
}
function newPolicy(keys=publicKeys){return {scope:`local-etcd:${randomUUID()}`,deployment:'space-local',keys};}

test('real loopback etcd cluster', {timeout:100000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'lqc-a06-6-6-etcd-'));
  function start(m,existing=false){
    const log=openSync(join(dir,m.name+'.log'),'a',0o600);
    m.proc=spawn(bin,['--name',m.name,'--data-dir',join(dir,m.name),
      '--listen-client-urls',m.client,'--advertise-client-urls',m.client,
      '--listen-peer-urls',m.peer,'--initial-advertise-peer-urls',m.peer,
      '--initial-cluster',initial,'--initial-cluster-token',token,'--initial-cluster-state',existing?'existing':'new',
      '--log-level','warn'],{stdio:['ignore',log,log]});
    closeSync(log);
    m.exit=once(m.proc,'exit');
    m.call=loopbackEtcd(m.client);
  }
  async function stop(m){
    if(m.proc.exitCode!==null||m.proc.signalCode!==null)return;
    m.proc.kill('SIGKILL');
    await m.exit;
  }
  t.after(async()=>{await Promise.all(members.map(stop));rmSync(dir,{recursive:true,force:true});});
  members.forEach(m=>start(m));
  const statuses=()=>Promise.all(members.map(async m=>({m,...await m.call('/v3/maintenance/status',{})})));
  await until(async()=>{
    const statusesNow=await statuses();
    return statusesNow.every(s=>s.leader&&s.leader===statusesNow[0].leader);
  },'Three etcd members did not elect one leader');
  const status=await statuses();
  assert.equal(new Set(status.map(s=>s.header.member_id)).size,3);
  console.log('etcd version',status[0].version,'members',status.length);

  await t.test('CAS serializes concurrent locks and reservations and expired lease fences old owner',async()=>{
    const policy=newPolicy(),a=createCoordinator(members[0].call,policy),b=createCoordinator(members[1].call,policy);
    const version=await a.initialize(fixtureAttestation(),'0');
    const locks=await Promise.allSettled([a.acquire(4),b.acquire(4)]);
    assert.equal(locks.filter(s=>s.status==='fulfilled').length,1);
    const lock=locks.find(s=>s.status==='fulfilled').value;
    assert.ok(BigInt(lock.fence)>BigInt(version));
    const outcomes=await Promise.allSettled([a.reserve(lock,fixtureAttestation(),intent),b.reserve(lock,fixtureAttestation(),intent)]);
    assert.equal(outcomes.filter(s=>s.status==='fulfilled').length,1);
    const reservation=outcomes.find(s=>s.status==='fulfilled').value;
    const next=await until(()=>b.acquire(8),'Lease did not expire');
    assert.ok(BigInt(next.fence)>BigInt(lock.fence));
    await assert.rejects(a.commit(lock,fixtureAttestation(),reservation,id('fixture hash')),/CAS rejected/);
    assert.equal((await b.inspect()).value.reservation.id,reservation.id);
  });

  const policy=newPolicy();
  const before=await statuses();
  const leader=before.find(s=>s.header.member_id===s.leader).m;
  const survivors=members.filter(m=>m!==leader);
  const original=createCoordinator(leader.call,policy);
  await original.initialize(fixtureAttestation(),'0');
  const lock=await original.acquire(45);
  const reservation=await original.reserve(lock,fixtureAttestation(),intent);
  await t.test('leader kill elects another leader and preserves reservation across restart',async()=>{
    await stop(leader);
    await assert.rejects(original.inspect());
    await until(async()=>{
      const responses=await Promise.all(survivors.map(m=>m.call('/v3/maintenance/status',{})));
      return responses[0].leader&&responses.every(s=>s.leader===responses[0].leader&&s.leader!==before[0].leader);
    },'New leader not elected');
    assert.equal((await createCoordinator(survivors[0].call,policy).inspect()).value.reservation.id,reservation.id);
    start(leader,true);
    await until(async()=>(await original.inspect()).value.reservation?.id===reservation.id,'Restarted leader data diverged');
  });

  await t.test('quorum loss prevents signing and reservation survives quorum restoration',async()=>{
    const emptyPolicy=newPolicy();
    const authority=createCoordinator(leader.call,emptyPolicy);
    await authority.initialize(fixtureAttestation(),'0');
    const signingLock=await authority.acquire(30);
    await Promise.all(survivors.map(stop));
    let called=false;
    const boundary=createCoordinatedSigner({authority,lock:signingLock,attest:fixtureAttestation,
      signer:{sign(){called=true;}},store:{load:()=>({state:{}})}});
    await assert.rejects(boundary.sign(draft,0));
    assert.equal(called,false);
    survivors.forEach(m=>start(m,true));
    await until(async()=>(await original.inspect()).value.reservation?.id===reservation.id,'Reservation lost after quorum return');
    assert.equal((await authority.inspect()).value.reservation,null);
  });

  await t.test('lost issued response preserves real etcd and SQLite records without releasing raw bytes',async()=>{
    const p=newPolicy(),base=members[0].call,auth=createCoordinator(base,p);
    await auth.initialize(fixtureAttestation(),'0');
    const journal=join(dir,'local-ledger.sqlite');
    initializeFencedLedger(journal,p,fixtureAttestation());
    const pin=captureInitializedJournal(journal);
    const store=openFencedLedger(journal,p,pin);
    try{
      const lease=store.acquire('runner',30000),leaseEtcd=await auth.acquire(20);
      const received=createCoordinator(async(path,body)=>{
        const result=await base(path,body);
        const entry=body.success?.[0]?.request_put?.value;
        if(result.succeeded&&entry&&JSON.parse(Buffer.from(entry,'base64')).reservation?.status==='ISSUED')
          throw Error('fixture dropped successful commit response');
        return result;
      },p);
      let calls=0;
      const signer={async sign(){
        calls++;
        const tx=Transaction.from({type:0,chainId:31337,to:wallet.address,data,nonce:0,gasLimit:50000n,gasPrice:1n});
        tx.signature=wallet.signingKey.sign(tx.unsignedHash);
        store.mutate(lease,'finance-sign',state=>{
          state.financeTransactions=new Map([[batchId,{hash:tx.hash,status:'SIGNED_PENDING',tx:{nonce:'0'}}]]);
        });
        return {raw:tx.serialized,hash:tx.hash};
      }};
      const boundary=createCoordinatedSigner({authority:received,lock:leaseEtcd,attest:fixtureAttestation,signer,store});
      await assert.rejects(boundary.sign(draft,0),/dropped successful commit response/);
      const reopened=openFencedLedger(journal,p,pin);
      try{
        const recheck=createCoordinatedSigner({authority:createCoordinator(members[2].call,p),store:reopened});
        const recovered=await recheck.recover();
        assert.equal(recovered.status,'BLOCKED_RECONCILE_ON_CHAIN');
        assert.equal(recovered.journalHash,recovered.reservation.transactionHash);
        const missing=createCoordinatedSigner({authority:auth,store:{load:()=>({state:{}})}});
        assert.equal((await missing.recover()).status,'BLOCKED_JOURNAL_MISSING');
        await assert.rejects(boundary.sign(draft,0),/Unresolved local Finance journal/);
        assert.equal(calls,1);
      }finally{reopened.close();}
    }finally{store.close();}
  });

  await t.test('actual HTTP witness advancement rejects the previous signed checkpoint',async()=>{
    const source=resolve('..');
    const worker=spawn('python3',['-B',join(source,'a06-6-1','witness-fixture.py')],{
      env:{...process.env,LQC_A06_SOURCE:source,
        PYTHONPATH:[join(source,'a06-3'),join(source,'a05-5-5'),join(source,'a05-5-5','original')].join(':')},
      stdio:['pipe','pipe','inherit'],
    });
    const exit=once(worker,'exit');
    try{
      const lines=createInterface({input:worker.stdout})[Symbol.asyncIterator]();
      const setup=JSON.parse((await lines.next()).value);
      const p=newPolicy(setup.keys),a=createCoordinator(members[0].call,p),b=createCoordinator(members[1].call,p);
      const old=await requestWitnessBundle(setup.endpoints);
      await a.initialize(old,'0');
      const lock=await a.acquire(20);
      worker.stdin.write('{"action":"advance"}\n');
      assert.equal((await lines.next()).done,false);
      const next=await requestWitnessBundle(setup.endpoints);
      await a.advance(lock,next);
      await assert.rejects(b.reserve(lock,old,intent),/Stale checkpoint/);
      assert.equal((await b.inspect()).value.reservation,null);
      await b.reserve(lock,next,intent);
      assert.equal((await a.inspect()).value.checkpoint.version,2);
    }finally{worker.stdin.end();await exit;}
  });
});
