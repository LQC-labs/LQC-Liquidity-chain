// SPDX-License-Identifier: MIT
import {createPublicKey,randomBytes,verify} from 'node:crypto';

const hex=(v,n)=>typeof v==='string'&&new RegExp(`^[0-9a-f]{${n}}$`).test(v);
function canonical(checkpoint){
  return Object.fromEntries(Object.entries(checkpoint).sort(([a],[b])=>a.localeCompare(b)));
}

export async function requestWitnessBundle(endpoints){
  if(endpoints.length!==2||new Set(endpoints.map(endpoint=>new URL(endpoint).origin)).size!==2||
      endpoints.some(endpoint=>!/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint)))throw Error('Distinct loopback witnesses required');
  const nonce=randomBytes(32).toString('hex');
  const responses=await Promise.all(endpoints.map(async endpoint=>{
    const result=await fetch(endpoint+'/v1/attest',{method:'POST',redirect:'error',signal:AbortSignal.timeout(1500),
      headers:{'content-type':'application/json'},body:JSON.stringify({challenge:nonce})});
    if(!result.ok)throw Error('Checkpoint witness denied');
    return result.json();
  }));
  return {nonce,responses};
}

export function verifyWitnessBundle(policy,bundle) {
  if(!Array.isArray(policy.keys)||policy.keys.length!==2||new Set(policy.keys).size!==2||
     !policy.keys.every(key=>hex(key,64))||!hex(bundle.nonce,64)||bundle.responses.length!==2){
    throw Error('Malformed witness policy or bundle');
  }
  const now=Math.floor(Date.now()/1000);
  const values=bundle.responses.map((r,index)=>{
    const c=r.checkpoint;
    if(!c||Object.keys(c).sort().join()!=='deployment,sha256,version'||c.deployment!==policy.deployment||
        !hex(c.sha256,64)||!Number.isSafeInteger(c.version)||c.version<1||r.challenge!==bundle.nonce||
        !Number.isSafeInteger(r.issued)||!Number.isSafeInteger(r.expires)||
        r.issued>now||r.expires<=now||r.expires-r.issued>30||!hex(r.signature,128)){
      throw Error('Witness scope, challenge or freshness mismatch');
    }
    const key=createPublicKey({key:Buffer.from('302a300506032b6570032100'+policy.keys[index],'hex'),format:'der',type:'spki'});
    const message=Buffer.from('LQC_EXTERNAL_WITNESS_V1\0'+JSON.stringify([canonical(c),r.challenge,r.issued,r.expires]));
    if(!verify(null,message,key,Buffer.from(r.signature,'hex')))throw Error('Invalid checkpoint witness signature');
    return canonical(c);
  });
  if(JSON.stringify(values[0])!==JSON.stringify(values[1]))throw Error('Checkpoint witness disagreement');
  return values[0];
}
