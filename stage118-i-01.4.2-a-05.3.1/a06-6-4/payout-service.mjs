// SPDX-License-Identifier: MIT
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {reviewReceipt} from '../a05-5-5/original/receipt-review.mjs';
import {FetchRequest,Interface,JsonRpcProvider,TypedDataEncoder,ZeroHash,keccak256,getAddress,toQuantity}
  from '../../dex/node_modules/ethers/lib.esm/index.js';
import {executionCalldata,payoutPlan,payoutTypes} from '../../lqc-creator-core-04-continuity-isolated.xxvvr0/app/payout-request.mjs';
import {createVaultBinding} from '../../lqc-creator-space-05/app/vault-binding.mjs';
import {openFencedLedger} from './fenced-ledger.mjs';
import {spaceRecoveryAnchor,observeSpaceRecovery} from '../a05-5-5/space-recovery.mjs';

import {prepareDualApproval} from '../a05-5-2/verified/dual-payout.mjs';
import {pairedRpc,finalizedPair,localWitness} from '../a05-5-5/witnesses.mjs';
import {recoveryMessage,twoSignatures} from '../a05-5-2/checkpoint.mjs';

import {spaceAuthority} from '../a06-1/space-authority.mjs';

const tuple='(bytes32 id,address asset,address recipient,uint256 amount,uint256 nonce,uint64 deadline)';
const spaceAbi=new Interface([
  `function approvePayoutAtEpoch(${tuple} request,uint256 expectedEpoch)`,
  `function payoutDigest(${tuple} request) view returns(bytes32)`,
  `function previewPayout(${tuple} request) view returns(bytes32,uint256)`,
  'function rewards(bytes32) view returns(bytes32,bytes32,uint8,address,address,uint256,bool)',
  ...['legacyVault','authenticatedLedger','obligationRegistry','payoutGate','treasury','approver',
    'activationAuthority','payoutExecutor','spaceRegistry'].map(name=>`function ${name}() view returns(address)`),
  ...['paymentsEnabled','checkRevenueAuthentication'].map(name=>`function ${name}() view returns(bool)`),
  'function checkRewardObligation(bytes32) view returns(bool)',
  'function payoutEpoch() view returns(uint256)',
  'function payoutApprovalEpoch(bytes32) view returns(uint256)',
  'function payoutNonce(address) view returns(uint256)',
  'function payoutApproval(bytes32) view returns(bytes32)',
  'function rewardRevenueEvent(bytes32) view returns(bytes32)',
  'event Paid(bytes32 indexed id,address indexed recipient,address indexed asset,uint256 amount)',
]);
const registryAbi=new Interface(['function certifiedManifest() view returns(bytes32)']);
const spaceTypes={Payout:[...payoutTypes.Payout,{name:'epoch',type:'uint256'}]};
const chainId=31337;

export function productionPayoutStatus() {
  return {status:'BLOCKED',reason:'독립 전수 로그 인증과 레거시 등록 통제가 미완료입니다.'};
}

// Dedicated legacy review path. The existing Creator Hub continues to use its V2 SDK.
export function prepareLegacyReview({chainId,vault,grant,deadline}) {
  const {approvalCalldata,...review}=payoutPlan(chainId,vault,grant,deadline);
  return {...review,status:'READ_ONLY'};
}

export async function openLocalSpacePayouts({endpoint,witnessEndpoint,witnessTransport,dbPath,config,fencePolicy,lease,journalPin}) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint)) throw Error('Local Anvil required');
  const {vault,legacyVault,legacyRuntimeHash,ledger,registry,certificate,runtimeHash,roles,genesisHash,recoveryAuthorities}=structuredClone(config);
  const to=getAddress(vault);
  if (to===getAddress(legacyVault)||certificate===ZeroHash||
      !['treasury','approver','activationAuthority','payoutExecutor','payoutGate'].every(role=>roles[role])) {
    throw Error('Incomplete pinned payout configuration');
  }
  const connection=new FetchRequest(endpoint);
  connection.timeout=1500;
  const node=new JsonRpcProvider(connection,chainId,{staticNetwork:true,batchMaxCount:1,cacheTimeout:-1});
  const primary=(method,params=[])=>node.send(method,params);
  if (endpoint===witnessEndpoint) { node.destroy(); throw Error('Distinct witness endpoint required'); }
  const witness=witnessTransport??localWitness(witnessEndpoint);
  const rpc=pairedRpc(primary,witness);
  const finalized=()=>finalizedPair(primary,witness,chainId,genesisHash);
  let store,readOnly;
  try {
    if (BigInt(await rpc('eth_chainId'))!==BigInt(chainId)||
        !/anvil/i.test(await primary('web3_clientVersion'))) throw Error('Local Anvil required');
    await finalized();
    readOnly=typeof config.restoredSha256==='string';
    if(readOnly){
      if(!/^[a-f0-9]{64}$/.test(config.restoredSha256))throw Error('Invalid restored checkpoint digest');
      const digest=createHash('sha256');
      for await(const bytes of createReadStream(dbPath))digest.update(bytes);
      if(digest.digest('hex')!==config.restoredSha256)throw Error('Restored checkpoint digest mismatch');
      const reader=new DatabaseSync(dbPath,{readOnly:true});
      try {
        const marker=reader.prepare('SELECT scope,mode FROM space_restore_guard').get();
        if(marker?.scope!==`${chainId}:${to.toLowerCase()}:${genesisHash}`||marker?.mode!=='REVIEW_ONLY')
          throw Error('Restore scope mismatch');
        const {deserialize}=await import('node:v8');
        store={
          load(){const row=reader.prepare('SELECT revision,state FROM ledger WHERE id=1').get();
            return {revision:row.revision,state:deserialize(row.state)};},
          close:()=>reader.close(),
        };
      } catch(error){reader.close();throw error;}
    } else {
      if(!fencePolicy||!lease||fencePolicy.scope!==`${chainId}:${to.toLowerCase()}:${genesisHash}`) {
        throw Error('Fenced Space journal required');
      }
      store=openFencedLedger(dbPath,fencePolicy,journalPin);
    }
  } catch(error) {
    node.destroy();
    throw error;
  }
  const binding=createVaultBinding({rpc,abi:spaceAbi,hash:keccak256,address:to,chainId,
    expectedRuntimeHash:runtimeHash,expectedRoles:roles});
  async function call(abi,address,name,args,block,from) {
    const data=abi.encodeFunctionData(name,args);
    const result=await rpc('eth_call',[{to:address,data,...(from&&{from})},
      {blockHash:block.hash,requireCanonical:true}]);
    return abi.decodeFunctionResult(name,result);
  }
  const read=(name,args,block,from)=>call(spaceAbi,to,name,args,block,from);
  async function prepare({id,deadline}) {
    const finalBlock=await finalized();
    await binding.verify(finalBlock);
    await Promise.all([read('payoutEpoch',[],finalBlock),read('payoutApproval',[id],finalBlock),
      read('rewards',[id],finalBlock)]);
    const block=await spaceRecoveryAnchor(rpc,chainId);
    const verified=await binding.verify(block);
    if (!verified.enabled) throw Error('Space payouts disabled');
    const [[legacy],[boundLedger],[boundRegistry],[authenticated],[obligation],[epoch],reward,[revenueEvent]]=
      await Promise.all([
        read('legacyVault',[],block),read('authenticatedLedger',[],block),read('obligationRegistry',[],block),
        read('checkRevenueAuthentication',[],block),read('checkRewardObligation',[id],block),
        read('payoutEpoch',[],block),read('rewards',[id],block),read('rewardRevenueEvent',[id],block),
      ]);
    if (legacy!==getAddress(legacyVault)||boundLedger!==getAddress(ledger)||boundRegistry!==getAddress(registry)||
        !authenticated||!obligation||revenueEvent===ZeroHash||
        (await call(registryAbi,registry,'certifiedManifest',[],block))[0]!==certificate) {
      throw Error('Authenticated obligation required');
    }
    const [,,,asset,recipient,amount,paid]=reward;
    if (paid||amount===0n) throw Error('Reward not payable');
    const [nonce]=await read('payoutNonce',[recipient],block);
    const request={id,asset,recipient,amount,nonce,deadline:BigInt(deadline)};
    const domain={name:'LQC Creator Space Vault',version:'3',chainId,verifyingContract:to};
    const digest=TypedDataEncoder.hash(domain,spaceTypes,{...request,epoch});
    if ((await read('payoutDigest',[request],block))[0]!==digest) throw Error('Payout digest mismatch');
    return {request,epoch,digest,domain,types:spaceTypes,block,revenueEvent};
  }

  function writable() { if(readOnly)throw Error('Restored journal is review-only'); store.assertLease(lease); }
  function update(operation,mutate,table='spacePayouts') {
    writable();
    return store.mutate(lease,operation,(state,scope)=>{
      state[table]??=new Map();
      return mutate(state[table],scope,state);
    });
  }
  const requireCurrent=row=>{
    if(!row||row.generation!==lease?.generation||row.checkpoint!==lease?.checkpoint) {
      throw Error('Journal record belongs to an earlier checkpoint');
    }
    return row;
  };
  const stamp=()=>({generation:lease.generation,checkpoint:lease.checkpoint});
  const keyFor=id=>`${chainId}:${to.toLowerCase()}:${id.toLowerCase()}`;

  const resolveSpaceAuthority=spaceAuthority({policy:structuredClone(config.authority),vault:to,rpc,read,call,
    verifyVault:binding.verify,finalized,latest:()=>spaceRecoveryAnchor(rpc,chainId)});
  const sdk={
    resolveSpaceAuthority,
    reviewOnly:readOnly,
    async roleSnapshot(scope) {
      const block=await finalized();
      const latest=await spaceRecoveryAnchor(rpc,chainId);
      async function at(anchor) {
        const address=scope==='space'?to:getAddress(legacyVault);
        if(scope==='space')await binding.verify(anchor);
        const code=await rpc('eth_getCode',[address,{blockHash:anchor.hash,requireCanonical:true}]);
        if(code==='0x'||keccak256(code)!==(scope==='space'?runtimeHash:legacyRuntimeHash))throw Error('Vault runtime mismatch');
        const direct=await Promise.all(['approver','payoutExecutor','payoutGate'].map(name=>call(spaceAbi,address,name,[],anchor)));
        const [[finance],[executor],[gate]]=direct;
        const gateAbi=new Interface(['function risk() view returns(address)','function guardian() view returns(address)']);
        const [[risk],[guardian]]=gate==='0x0000000000000000000000000000000000000000'?
          [[gate],[gate]]:await Promise.all(['risk','guardian'].map(name=>call(gateAbi,gate,name,[],anchor)));
        return {finance,executor,risk,guardian};
      }
      const [a,b]=await Promise.all([at(block),at(latest)]);
      if(JSON.stringify(a)!==JSON.stringify(b))throw Error('Vault roles are not finalized');
      return a;
    },
    async inspectLegacy(id) {
      const block=await finalized();
      const address=getAddress(legacyVault);
      const code=await rpc('eth_getCode',[address,{blockHash:block.hash,requireCanonical:true}]);
      if (code==='0x'||keccak256(code)!==legacyRuntimeHash) throw Error('Legacy runtime mismatch');
      const [reward,[enabled],[approval]]=await Promise.all([
        call(spaceAbi,address,'rewards',[id],block),call(spaceAbi,address,'paymentsEnabled',[],block),
        call(spaceAbi,address,'payoutApproval',[id],block),
      ]);
      const [,,,asset,recipient,amount,paid]=reward;
      if (amount===0n) throw Error('Unknown Legacy reward');
      return {status:paid?'지급 완료 · 별도 장부':!enabled?'미지급 · 지급 비활성 · 별도 장부':
        approval===ZeroHash?'미지급 · 승인 대기 · 별도 장부':'재무 승인 확인 · 별도 장부',
        vault:address,id,asset,recipient,amount:String(amount)};
    },
    async inspect(id) {
      const block=await finalized();
      const {enabled}=await binding.verify(block);
      const [reward,[epoch],[approval],[approvalEpoch],[revenueEvent]]=await Promise.all([
        read('rewards',[id],block),read('payoutEpoch',[],block),read('payoutApproval',[id],block),
        read('payoutApprovalEpoch',[id],block),read('rewardRevenueEvent',[id],block),
      ]);
      const {state}=store.load();
      const execution=state.spacePayouts?.get(keyFor(id));
      const review=state.spaceApprovalRequests?.get(keyFor(id));
      const [,,,asset,recipient,amount,paid]=reward;
      if (amount===0n) throw Error('Unknown Space reward');
      const context={chainId,vault:to,id,asset,recipient,amount:String(amount),epoch:String(epoch)};
      let status='UNPAID';
      let reason=null;
      let confirmedRevenue=false;
      try {
        confirmedRevenue=(await read('checkRevenueAuthentication',[],block))[0]&&
          (await read('checkRewardObligation',[id],block))[0]&&revenueEvent!==ZeroHash&&
          (await call(registryAbi,registry,'certifiedManifest',[],block))[0]===certificate;
        if (!confirmedRevenue) throw Error('Unverified revenue');
      } catch {
        if (!paid) {
          status='BLOCKED';
          reason='인증 Ledger 또는 ObligationRegistry 검증 실패';
        }
      }
      if (paid) {
        status=execution?.status==='PAID'?'PAID':'PAID_ONCHAIN';
      } else if (!reason) {
        if (!readOnly&&execution&&(execution.generation!==lease.generation||execution.checkpoint!==lease.checkpoint)) {
          status='BLOCKED';
          reason='이전 체크포인트의 예약은 별도 대사가 필요합니다.';
        } else if (execution?.recoveryConflict) {
          status='BLOCKED';
          reason='확정 nonce 충돌 · 기존 요청 보류';
        } else if (execution?.status==='PENDING') status='PENDING';
        else if (execution?.status==='REVERTED') {
          status='BLOCKED';
          reason='거래 실패 · 별도 검토 필요';
        } else if (!enabled) {
          status='BLOCKED';
          reason='Vault 지급 비활성';
        }
        else if (approval!==ZeroHash&&approvalEpoch!==epoch) {
          status='BLOCKED';
          reason='이전 지급 회차 승인의 별도 폐기 필요';
        } else if (approval!==ZeroHash) status='APPROVED';
        else if (review?.epoch===String(epoch)) {
          try {
            const authority=await resolveSpaceAuthority(review.account,id);
            if(authority.fingerprint!==review.authorityFingerprint||authority.held||!authority.enabled||
               BigInt(review.deadline)<=BigInt(Math.floor(Date.now()/1000))) throw Error('Review revoked');
            status='APPROVAL_PENDING';
          } catch {
            status='BLOCKED';
            reason='지급 승인 요청의 권한이 변경되었거나 만료되었습니다.';
          }
        }
        else if (review) {
          status='BLOCKED';
          reason='이전 회차 요청의 별도 검토 필요';
        }
      }
      return {context,status,confirmedRevenue,reason,
        receipt:status==='PAID'?{hash:execution.hash,blockHash:execution.blockHash}:null};
    },
    async requestApproval(context,deadline,recheck,account,fingerprint) {
      writable();
      const current=await sdk.inspect(context.id);
      const matches=(a,b)=>Object.keys(b).every(key=>a[key]===b[key]);
      if (!matches(context,current.context)) throw Error('지급 요청 문맥 불일치');
      const authority=await resolveSpaceAuthority(account,context.id);
      if(!authority.roles.includes('finance')||authority.fingerprint!==fingerprint||authority.held||!authority.enabled) {
        throw Error('Payout approval authority changed');
      }
      if (current.status==='APPROVAL_PENDING') {
        const existing=store.load().state.spaceApprovalRequests?.get(keyFor(context.id));
        if(requireCurrent(existing).authorityFingerprint!==fingerprint||
           BigInt(existing.deadline)<=BigInt(Math.floor(Date.now()/1000)))throw Error('Payout approval request expired or revoked');
        return current;
      }
      if (current.status!=='UNPAID') throw Error('지급 요청 차단');
      const plan=await sdk.prepareApproval({id:context.id,deadline});
      const {id,recipient,asset,amount}=plan.request;
      if (!matches(context,{chainId,vault:to,id,asset,recipient,amount:String(amount),epoch:String(plan.epoch)})) {
        throw Error('지급 요청 문맥 불일치');
      }
      const renewed=await recheck();
      if(renewed?.fingerprint!==fingerprint||!renewed.roles.includes('finance'))throw Error('Payout approval authority changed');
      update('approval-request',(rows,{consume})=>{
        const key=keyFor(id);
        const existing=rows.get(key);
        if (existing) {requireCurrent(existing);throw Error('이미 지급 승인 요청이 있습니다');}
        consume('approval-digest',plan.digest);
        rows.set(key,{...stamp(),epoch:String(plan.epoch),digest:plan.digest,deadline:String(plan.request.deadline),anchor:plan.block,account,authorityFingerprint:fingerprint});
      },'spaceApprovalRequests');
      return {...current,status:'APPROVAL_PENDING'};
    },
    async prepareApproval(input) {
      writable();
      const plan=await prepare(input);
      const finalizedBlock=await finalized();
      const expectedRuntime=await rpc('eth_getCode',[to,{blockHash:finalizedBlock.hash,requireCanonical:true}]);
      if (keccak256(expectedRuntime)!==runtimeHash) throw Error('Wrong Vault runtime');
      const codec={
        encodeRead:(name,args)=>spaceAbi.encodeFunctionData(name,args),
        decodeRead(name,raw){
          const out=spaceAbi.decodeFunctionResult(name,raw);
          if(name!=='rewards')return out[0];
          const [,,,asset,recipient,amount,paid]=out;
          return {asset,recipient,amount,paid};
        },
        encodeApproval:call=>spaceAbi.encodeFunctionData(call.functionName,call.args),
      };
      const reviewed=await prepareDualApproval({
        primary:{id:'primary',rpc:primary},secondary:{id:'witness',rpc:witness},codec,
        policy:{vault:to,approver:roles.approver,chainId:BigInt(chainId),expectedRuntime},
        request:plan.request,limits:{maxAgeSeconds:180,maxFutureSeconds:120,timeoutMs:1500,maxTotalMs:10000},
      });
      const args=[plan.request,plan.epoch];
      if (reviewed.plan.epoch!==plan.epoch||
          reviewed.transaction.data!==spaceAbi.encodeFunctionData('approvePayoutAtEpoch',args)) {
        throw Error('Latest approval context differs from finalized context');
      }
      await read('approvePayoutAtEpoch',args,plan.block,roles.approver);
      return {...plan,unsigned:{chainId,to,from:roles.approver,value:'0x0',
        data:spaceAbi.encodeFunctionData('approvePayoutAtEpoch',args)}};
    },
    async reserveExecution({id,deadline,expectedDigest,signature}) {
      writable();
      const plan=await prepare({id,deadline});
      const [digest,amount]=await read('previewPayout',[plan.request],plan.block);
      if (digest!==expectedDigest||digest!==plan.digest||amount!==plan.request.amount) throw Error('Approval changed');
      const data=executionCalldata(plan.request,signature);
      const tx={from:getAddress(roles.payoutExecutor),to,data,value:'0x0'};
      await rpc('eth_call',[tx,{blockHash:plan.block.hash,requireCanonical:true}]);
      const [nonce,minedNonce]=await Promise.all(['pending','latest'].map(tag=>
        rpc('eth_getTransactionCount',[tx.from,tag])));
      if (BigInt(nonce)!==BigInt(minedNonce)||(await spaceRecoveryAnchor(rpc,chainId)).hash!==plan.block.hash) {
        throw Error('Executor state changed');
      }
      const key=keyFor(id);
      update('reservation',(rows,{consume},state)=>{
        const approval=requireCurrent(state.spaceApprovalRequests?.get(key));
        if(approval.digest!==digest)throw Error('Fenced approval digest mismatch');
        if (rows.has(key)||Array.from(rows.values()).some(row=>row.status==='PENDING'&&
          row.chainId===chainId&&row.tx.from===tx.from&&BigInt(row.tx.nonce)===BigInt(nonce))) {
          throw Error('Duplicate payout or executor nonce');
        }
        consume('reservation-digest',digest);
        rows.set(key,{...stamp(),chainId,anchor:plan.block,tx:{...tx,nonce},request:plan.request,
          epoch:plan.epoch,digest,status:'PENDING'});
      });
      return {key,unsigned:{...tx,chainId,nonce}};
    },
    async registerTransactionHash(key,hash) {
      writable();
      const row=requireCurrent(store.load().state.spacePayouts?.get(key));
      if(key!==keyFor(row.request.id)||row.status!=='PENDING'||row.recoveryConflict||
          !/^0x[0-9a-f]{64}$/i.test(hash))throw Error('Invalid handoff');
      const tx=await rpc('eth_getTransactionByHash',[hash]);
      const same=(a,b)=>typeof a==='string'&&a.toLowerCase()===b.toLowerCase();
      if(!tx||!same(tx.hash,hash)||!same(tx.from,row.tx.from)||!same(tx.to,row.tx.to)||
          !same(tx.input,row.tx.data)||BigInt(tx.chainId)!==BigInt(chainId)||
          BigInt(tx.nonce)!==BigInt(row.tx.nonce)||BigInt(tx.value)!==BigInt(row.tx.value)){
        throw Error('Handoff transaction mismatch');
      }
      return update('handoff',(rows,{consume})=>{
        const current=requireCurrent(rows.get(key));
        if(current.status!=='PENDING'||current.recoveryConflict||current.hash)throw Error('Handoff already recorded or closed');
        consume('transaction-hash',hash.toLowerCase());
        current.hash=hash.toLowerCase();
        return current.hash;
      });
    },
    async recover(key,signatures) {
      const row=store.load().state.spacePayouts?.get(key);
      if (!row||key!==keyFor(row.request.id)) throw Error('Unknown payout journal entry');
      if (row.status!=='PENDING') return row.status;
      if (row.recoveryConflict) return 'CONFLICT_PENDING';
      writable();
      requireCurrent(row);
      await finalized();
      const found=await observeSpaceRecovery(rpc,row);
      if (found.replacement) return update('conflict',rows=>{
        const current=requireCurrent(rows.get(key));
        if (current.status!=='PENDING') return current.status;
        if (!current.recoveryConflict) current.recoveryConflict=found.replacement;
        return 'CONFLICT_PENDING';
      });
      if (found.status!=='FOUND') {
        if (found.checkpoint) update('scan',rows=>{
          const current=requireCurrent(rows.get(key));
          if (current.status==='PENDING'&&(!current.recoveryScan||
              BigInt(found.checkpoint.number)>BigInt(current.recoveryScan.number))) current.recoveryScan=found.checkpoint;
        });
        return found.status;
      }
      const receipt=found.receipt;
      const restricted=agent=>(method,params)=>{
        if(!['eth_chainId','eth_getBlockByNumber','eth_getTransactionByHash','eth_getTransactionReceipt'].includes(method))
          throw Error('Receipt RPC read only');
        return agent(method,params);
      };
      const observed=await reviewReceipt({primary:{id:'primary',rpc:restricted(primary)},
        secondary:{id:'witness',rpc:restricted(witness)},chainId:BigInt(chainId),transaction:row.tx,txHash:found.hash,
        timeoutMs:1500,maxAgeSeconds:180});
      if(observed.status!==(receipt.status==='0x1'?'FINALIZED_SUCCESS':'FINALIZED_REVERT')||
          observed.blockHash!==receipt.blockHash||observed.blockNumber!==BigInt(receipt.blockNumber)) {
        throw Error('Receipt reviews disagree');
      }
      const status=receipt.status==='0x1'?'PAID':'REVERTED';
      if (status==='PAID') {
        const events=receipt.logs.filter(log=>log.address.toLowerCase()===to.toLowerCase()&&
          log.topics[0]===spaceAbi.getEvent('Paid').topicHash).map(log=>spaceAbi.parseLog(log).args);
        const {id,recipient,asset,amount}=row.request;
        const block={hash:receipt.blockHash};
        const [reward]=await Promise.all([read('rewards',[id],block),binding.verify(block)]);
        if (events.length!==1||events[0].id!==id||events[0].recipient!==recipient||
            events[0].asset!==asset||events[0].amount!==amount||!reward[6]||reward[3]!==asset||
            reward[4]!==recipient||reward[5]!==amount) throw Error('Payout ledger mismatch');
      }
      const scope=`${chainId}:${to.toLowerCase()}:${genesisHash}`;
      const baseMessage=recoveryMessage(scope,key,status,found.hash,receipt.blockHash);
      const message=JSON.stringify(['LQC fenced recovery v1',baseMessage,lease.generation,lease.checkpoint,lease.token]);
      if (!signatures) return {status:'RECOVERY_APPROVAL_REQUIRED',message};
      twoSignatures(message,signatures,recoveryAuthorities);
      return update('settlement',(rows,{consume})=>{
        const current=requireCurrent(rows.get(key));
        if (current.status!=='PENDING') return current.status;
        if(current.recoveryConflict)return 'CONFLICT_PENDING';
        consume('recovery-proof',createHash('sha256').update(message).digest('hex'));
        if(current.hash!==found.hash){
          consume('transaction-hash',found.hash);
          if(current.hash)current.originalHash=current.hash;
        }
        Object.assign(current,{status,hash:found.hash,blockHash:receipt.blockHash,
          blockNumber:toQuantity(BigInt(receipt.blockNumber)),recoveryApproval:{message:baseMessage,fencedMessage:message,signatures}});
        return status;
      });
    },
    close() { store.close(); node.destroy(); },
  };
  return sdk;
}
