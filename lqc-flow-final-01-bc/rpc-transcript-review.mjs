import { isHexString, getAddress, toBeHex } from '../dex/node_modules/ethers/lib.esm/index.js';
import { chapelGenesis } from '../lqc-flow-production-readiness-056-c/checkpoint.mjs';
import { openProofReview } from '../lqc-flow-production-readiness-056-e/proofs.mjs';
import { parseResponse, checkedHeader, bindAccountResponse, digest } from './rpc-source-binding.mjs';

const check=(value,reason)=>{if(!value)throw Error(reason);};
const encode=value=>Buffer.from(JSON.stringify(value));
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

// Offline handoff for original, approved raw RPC responses. The owned node's
// observation is not a consensus certificate. Only a trusted local finality
// adapter can admit a CHAPEL proof after the source binding succeeds.
export function bindRpcTranscript({policyBytes,trustedPolicySha256,transcript}) {
  check(/^[a-f0-9]{64}$/.test(trustedPolicySha256??'')&&digest(policyBytes)===trustedPolicySha256,'TRANSCRIPT_APPROVAL_PIN_REQUIRED');
  const policy=JSON.parse(Buffer.from(policyBytes));
  const {anchor,target,source,genesisProfile,anchorProfile,blockTagMode}=policy;
  check(policy.scope===anchor.scope&&['LOCAL_FIXTURE','CHAPEL'].includes(policy.scope)&&anchor.chainId===97&&
    Number.isSafeInteger(anchor.height)&&anchor.height>0&&Number.isSafeInteger(anchor.timestamp)&&anchor.timestamp>=0&&
    [anchor.genesisHash,anchor.hash,anchor.stateRoot,target.codeHash].every(v=>isHexString(v,32))&&
    isHexString(target.address,20)&&Array.isArray(target.slots)&&target.slots.length>0&&target.slots.length<=16&&
    target.slots.every(slot=>isHexString(slot,32)&&slot===toBeHex(BigInt(slot),32))&&new Set(target.slots).size===target.slots.length&&
    typeof source.id==='string'&&typeof source.version==='string'&&['HASH','NUMBER'].includes(blockTagMode), 'TRANSCRIPT_SCOPE_INVALID');
  if(policy.scope==='CHAPEL')check(anchor.genesisHash===chapelGenesis&&/^[a-f0-9]{64}$/.test(policy.ownNodeHostAdmissionSha256??''), 'CHAPEL_GENESIS_OR_HOST_ADMISSION_REQUIRED');
  const height='0x'+anchor.height.toString(16);
  const blockTag=blockTagMode==='HASH'?{blockHash:anchor.hash,requireCanonical:true}:height;
  const expected=[['eth_chainId',[]],['eth_getBlockByNumber',['0x0',false]],['eth_getBlockByHash',[anchor.hash,false]],
    ['eth_getBlockByNumber',[height,false]],['eth_getProof',[target.address,target.slots,blockTag]],
    ['eth_getCode',[target.address,blockTag]],['eth_getBlockByNumber',[height,false]]];
  check(Array.isArray(policy.requestIds)&&policy.requestIds.length===expected.length&&
    policy.requestIds.every(id=>typeof id==='string'&&/^[\w-]{1,128}$/.test(id))&&new Set(policy.requestIds).size===expected.length&&
    Array.isArray(transcript)&&transcript.length===expected.length,'TRANSCRIPT_SEQUENCE_REQUIRED');
  const replies=transcript.map(({requestRaw,responseRaw},index)=>{
    const [method,params]=expected[index];const request={jsonrpc:'2.0',id:policy.requestIds[index],method,params};
    check(Buffer.isBuffer(requestRaw)&&requestRaw.length<=65536&&requestRaw.equals(encode(request)),'RAW_REQUEST_SCOPE_MISMATCH');
    return parseResponse(request,responseRaw);
  });
  const [chain,genesis,block,before,proof,code,after]=replies;
  check(chain.result==='0x61','CHAIN_ID_MISMATCH');
  checkedHeader(genesis.result,{hash:anchor.genesisHash,height:0},genesisProfile);
  const rlp=checkedHeader(block.result,anchor,anchorProfile);
  check(checkedHeader(before.result,anchor,anchorProfile)===rlp&&checkedHeader(after.result,anchor,anchorProfile)===rlp,'CANONICAL_BLOCK_CHANGED');
  const witness=bindAccountResponse({anchor,target,header:block.result,rpcProof:proof.result,runtime:code.result});
  const manifest={schema:1,scope:policy.scope,source,policySha256:trustedPolicySha256,anchor,target,blockTagMode,
    records:replies.map(row=>row.evidence)};
  return {status:'OFFLINE_SOURCE_TRANSCRIPT_BOUND',manifest,manifestSha256:digest(encode(manifest)),header:block.result,witness,
    settlementAuthorized:false,operationalStatus:'FINALITY_HOLD'};
}

// No fixture adapter or transcript can choose a trust anchor. Existing 056-C/E
// original finality review is invoked with trusted local manifest and adapter.
// Actual Chapel verifier availability and raw receipts remain external gates.
export async function reviewChapelRpcTranscript({policyBytes,trustedPolicySha256,transcript,reviewOptions}) {
  try {
    const captured=bindRpcTranscript({policyBytes,trustedPolicySha256,transcript});
    check(captured.manifest.scope==='CHAPEL','ACTUAL_CHAPEL_SCOPE_REQUIRED');
    check(digest(reviewOptions.manifestBytes)===reviewOptions.trustedManifestSha256,'INDEPENDENT_MANIFEST_PIN_MISMATCH');
    const independent=JSON.parse(Buffer.from(reviewOptions.manifestBytes));
    const {anchor,target,source}=captured.manifest;
    check(independent.scope==='CHAPEL'&&reviewOptions.adapter?.scope==='CHAPEL'&&
      ['chainId','genesisHash','height','hash','stateRoot','timestamp'].every(key=>anchor[key]===independent.anchor[key])&&
      getAddress(target.address)===getAddress(independent.stateTarget.address)&&target.codeHash===independent.stateTarget.codeHash&&
      target.slots.includes(independent.stateTarget.slot),'INDEPENDENT_ANCHOR_OR_TARGET_DISAGREEMENT');
    const original=reviewOptions.bundle.stateWitness;
    check(original.headerSources.includes(source.id)&&original.headerSources.length===2&&
      original.observations.some(item=>item.sourceId===source.id),'APPROVED_SOURCE_ROLE_REQUIRED');
    const slot=captured.witness.slots.find(row=>row.slot===independent.stateTarget.slot);
    const bundle={...reviewOptions.bundle,stateWitness:{...original,observations:original.observations.map(item=>item.sourceId===source.id?
      {...item,network:{chainId:anchor.chainId,genesisHash:anchor.genesisHash},header:captured.header}:item),
      proof:{...original.proof,sourceId:source.id,blockHash:anchor.hash,address:target.address,slot:slot.slot,
        accountProof:captured.witness.accountProof,storageProof:slot.proof}}};
    const proofReview=await openProofReview({...reviewOptions,bundle});
    check(proofReview.checkpoint.status==='CHAPEL_EVIDENCE_VERIFIED','INDEPENDENT_CHAPEL_REVIEW_REQUIRED');
    return {status:'CHAPEL_SOURCE_AND_EXISTING_VERIFIER_MATCH',sourceManifestSha256:captured.manifestSha256,
      checkpoint:proofReview.checkpoint,settlementAuthorized:false,operationalStatus:'FINALITY_HOLD',reservationReleaseAllowed:false};
  }catch(error){return {status:'HOLD',reason:error.message,operationalStatus:'FINALITY_HOLD',reservationReleaseAllowed:false};}
}
