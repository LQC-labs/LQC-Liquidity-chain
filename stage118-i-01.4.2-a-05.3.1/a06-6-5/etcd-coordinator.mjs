// SPDX-License-Identifier: MIT
import {createHash,randomUUID} from 'node:crypto';
import {verifyWitnessBundle} from '../a06-6-1/witness-client.mjs';

const b64=value=>Buffer.from(value).toString('base64');
const decimal=value=>typeof value==='string'&&/^(0|[1-9][0-9]*)$/.test(value);
const hash=value=>typeof value==='string'&&/^0x[0-9a-f]{64}$/.test(value);
const compare=(key,target,value)=>({key:b64(key),result:'EQUAL',target,
  [target==='MOD'?'mod_revision':'version']:value});
const put=(key,value,lease)=>({request_put:{key:b64(key),value:b64(JSON.stringify(value)),...(lease&&{lease})}});

export function loopbackEtcd(endpoint) {
  if(!/^http:\/\/127\.0\.0\.1:[1-9][0-9]*$/.test(endpoint))throw Error('Loopback etcd required');
  return async(path,body)=>{
    const response=await fetch(endpoint+path,{method:'POST',redirect:'error',signal:AbortSignal.timeout(1500),
      headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    if(!response.ok)throw Error('etcd request failed');
    return response.json();
  };
}

// Trusted local provisioning pins the scope and first Finance nonce.
export function createCoordinator(call,policy) {
  policy=structuredClone(policy);
  const namespace='/lqc/finance/'+createHash('sha256').update(policy.scope).digest('hex');
  const stateKey=namespace+'/state',lockKey=namespace+'/lock';
  async function read(key) {
    const answer=await call('/v3/kv/range',{key:b64(key),serializable:false});
    if(!answer.header?.revision)throw Error('Missing etcd read revision');
    const kv=answer.kvs?.[0];
    if(!kv)return null;
    if(!decimal(kv.mod_revision)||kv.key!==b64(key))throw Error('Invalid etcd key revision');
    return {revision:kv.mod_revision,value:JSON.parse(Buffer.from(kv.value,'base64').toString())};
  }
  async function txn(checks,writes) {
    const result=await call('/v3/kv/txn',{compare:checks,success:writes,failure:[]});
    if(result.succeeded!==true||!decimal(result.header?.revision))throw Error('Coordinator CAS rejected');
    return result.header.revision;
  }
  async function state() {
    const row=await read(stateKey);
    if(!row||row.value.scope!==policy.scope)throw Error('Missing authoritative Finance state');
    return row;
  }
  async function replace(lock,row,value) {
    return txn([compare(lockKey,'MOD',lock.fence),compare(stateKey,'MOD',row.revision)],
      [put(stateKey,value)]);
  }
  const authenticated=bundle=>{
    const at=verifyWitnessBundle(policy,bundle);
    return {version:at.version,hash:at.sha256};
  };
  async function reserved(lock,bundle,reservation) {
    const checkpoint=authenticated(bundle),row=await state(),current=row.value.reservation;
    if(!current||current.id!==reservation.id||current.status!=='RESERVED'||current.fence!==lock.fence||
      checkpoint.version!==row.value.checkpoint.version||checkpoint.hash!==row.value.checkpoint.hash)
      throw Error('Stale or unresolved Finance issuance');
    return row;
  }
  return Object.freeze({
    async initialize(bundle,firstNonce) {
      if(!decimal(firstNonce))throw Error('Invalid Finance nonce baseline');
      return txn([compare(stateKey,'VERSION','0')],[put(stateKey,{
        scope:policy.scope,checkpoint:authenticated(bundle),nextNonce:firstNonce,reservation:null,
      })]);
    },
    async acquire(ttl=10) {
      if(!Number.isSafeInteger(ttl)||ttl<1||ttl>60)throw Error('Invalid coordinator lease TTL');
      const {ID}=await call('/v3/lease/grant',{TTL:String(ttl)});
      if(!decimal(ID)||ID==='0')throw Error('Missing lease');
      const owner=randomUUID();
      const fence=await txn([compare(lockKey,'VERSION','0')],[put(lockKey,{owner},ID)]);
      return {fence,owner};
    },
    inspect:state,
    async advance(lock,bundle) {
      const next=authenticated(bundle),row=await state();
      if(row.value.reservation||next.version!==row.value.checkpoint.version+1)
        throw Error('Unresolved reservation or nonconsecutive checkpoint');
      return replace(lock,row,{...row.value,checkpoint:next});
    },
    async reserve(lock,bundle,{batchId,nonce,epoch}) {
      const checkpoint=authenticated(bundle),row=await state();
      if(!hash(batchId)||!decimal(nonce)||!decimal(epoch)||nonce!==row.value.nextNonce||
        row.value.reservation||checkpoint.version!==row.value.checkpoint.version||
        checkpoint.hash!==row.value.checkpoint.hash)throw Error('Stale checkpoint or Finance reservation unavailable');
      const reservation={id:randomUUID(),fence:lock.fence,batchId,nonce,epoch,status:'RESERVED'};
      await replace(lock,row,{...row.value,reservation});
      return reservation;
    },
    async assertReserved(lock,bundle,reservation) {
      const row=await reserved(lock,bundle,reservation);
      return txn([compare(lockKey,'MOD',lock.fence),compare(stateKey,'MOD',row.revision)],[]);
    },
    async commit(lock,bundle,reservation,transactionHash) {
      if(!hash(transactionHash))throw Error('Invalid Finance transaction hash');
      const row=await reserved(lock,bundle,reservation);
      return replace(lock,row,{...row.value,reservation:{...row.value.reservation,status:'ISSUED',transactionHash}});
    },
  });
}
