// SPDX-License-Identifier: MIT
import {Interface,isHexString,toQuantity,ZeroAddress} from '../../dex/node_modules/ethers/lib.esm/index.js';

import {reconcileVaultPayment} from '../../lqc-creator-space-04/app/reward-reconciliation.mjs';
import {searchFinalizedTransaction} from '../../lqc-system-e2e-32-stage114-c/app/transaction-recovery.mjs';

const rpcMethods=new Set(['eth_chainId','eth_getBlockByNumber','eth_getTransactionByHash','eth_getTransactionReceipt']);
const genesis='0x6d3c66c5357ec91d5c43af47e234a939b22557cbb552dc45bebbceeed90fbe34';
const payoutAbi=new Interface(['event Paid(bytes32 indexed id,address indexed recipient,address indexed asset,uint256 amount)']);
const sponsoredAbi=new Interface(['event SponsoredResult(bytes32 indexed digest,bool success,uint256 measuredGas,uint256 gasPrice)']);
const providers=[
  ['PublicNode','https://bsc-testnet-rpc.publicnode.com'],
  ['BNB Chain','https://bsc-testnet-dataseed.bnbchain.org'],
];
const eq=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
function requireEvidence(ok,message){if(!ok)throw Error(message);}

export async function recoverCreatorPayout(expected) {
  const witnesses=providers.map(([operator,url])=>({operator,endpoint:url,async rpc(method,params=[]){
    if(!rpcMethods.has(method))throw Error('Read only');
    const response=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
    const payload=await response.json();
    if(!response.ok||payload.id!==1||payload.error||!Object.hasOwn(payload,'result'))throw Error('Witness unavailable');
    return payload.result;
  }}));
  return verifyCreatorRecovery(expected,witnesses);
}

/** Records a Creator payment only after the fixed operating witness pair agrees.
 * Network costs are returned for the separate Gasless proof-settlement path.
 */
export async function reconcileCreatorJournal({store,source,allocationId,expected}){
  return recordObservedCreatorPayout({store,source,allocationId,observation:await recoverCreatorPayout(expected)});
}

async function recordObservedCreatorPayout({store,source,allocationId,observation}){
  if(observation.status!=='PAID')return observation;
  const {commonFinalized,payout}=observation;
  const anchored={...source,snapshot:async()=>commonFinalized};
  const reconciled=await reconcileVaultPayment({store,source:anchored,id:allocationId,rewardId:payout.id});
  return {...observation,reconciled};
}

/** Compare observations. Only recoverCreatorPayout constructs the fixed operating RPC pair. */
export async function verifyCreatorRecovery(expected,witnesses){
  requireEvidence(witnesses.length===2&&witnesses[0].operator!==witnesses[1].operator&&
    new URL(witnesses[0].endpoint).origin!==new URL(witnesses[1].endpoint).origin,'Independent witnesses required');
  if(expected.hash==null){
    const row={chainId:97,anchor:expected.anchor,recoveryScan:expected.recoveryScan,tx:{
      from:expected.from,to:expected.to,data:expected.data,
      nonce:toQuantity(BigInt(expected.nonce)),value:toQuantity(BigInt(expected.value)),
    }};
    if(!row.anchor)return {status:'RECOVERY_ANCHOR_MISSING'};
    const found=await Promise.all(witnesses.map(({rpc})=>searchFinalizedTransaction(rpc,row)));
    const [first,second]=found;
    if(first.status==='FOUND'&&second.status==='FOUND'){
      requireEvidence(eq(first.hash,second.hash),'Witness discovery disagreement');
      return verifyCreatorRecovery({...expected,hash:first.hash},witnesses);
    }
    if(first.status==='REPLACED'||second.status==='REPLACED')return {status:'CONFLICT_PENDING'};
    const checkpoint=first.checkpoint&&second.checkpoint&&
      first.checkpoint.number===second.checkpoint.number&&eq(first.checkpoint.hash,second.checkpoint.hash)?
      first.checkpoint:undefined;
    return {status:first.status==='SEARCH_LIMIT'&&second.status==='SEARCH_LIMIT'?'SEARCH_LIMIT':'PENDING_WITNESSES',
      ...(checkpoint?{checkpoint}:{})};
  }
  const {hash,from,to,nonce,value,data,vault,id,recipient,asset,amount,sponsorDigest}=expected;
  requireEvidence(isHexString(hash,32)&&isHexString(id,32)&&[vault,recipient,asset,from,to].every(a=>isHexString(a,20)&&!eq(a,ZeroAddress))&&
    isHexString(data)&&BigInt(amount)>0n&&(sponsorDigest===undefined||isHexString(sponsorDigest,32)),'Invalid journal binding');
  const observed=await Promise.all(witnesses.map(async ({rpc})=>{
    const block=(height)=>rpc('eth_getBlockByNumber',[height,false]);
    const [chain,start,final,tx,receipt]=await Promise.all([
      rpc('eth_chainId'),block('0x0'),block('finalized'),
      rpc('eth_getTransactionByHash',[hash]),rpc('eth_getTransactionReceipt',[hash]),
    ]);
    requireEvidence(BigInt(chain)===97n&&eq(start?.hash,genesis)&&isHexString(final?.hash,32),'Witness chain mismatch');
    if(!receipt||!tx||BigInt(receipt.blockNumber)>BigInt(final.number))return {pending:true};
    requireEvidence(eq(tx.hash,hash)&&eq(receipt.transactionHash,hash)&&eq(tx.from,from)&&eq(tx.to,to)&&
      eq(receipt.from,from)&&eq(receipt.to,to)&&eq(tx.input,data)&&BigInt(tx.chainId)===97n&&
      BigInt(tx.nonce)===BigInt(nonce)&&BigInt(tx.value)===BigInt(value)&&
      BigInt(tx.blockNumber)===BigInt(receipt.blockNumber)&&eq(tx.blockHash,receipt.blockHash)&&
      BigInt(tx.transactionIndex)===BigInt(receipt.transactionIndex)&&['0x0','0x1'].includes(receipt.status),'Transaction binding mismatch');
    const [mined,stillFinal]=await Promise.all([block(receipt.blockNumber),block(final.number)]);
    requireEvidence(eq(mined?.hash,receipt.blockHash)&&
      eq(mined.transactions?.[Number(BigInt(receipt.transactionIndex))],hash)&&eq(stillFinal?.hash,final.hash),'Noncanonical receipt');
    const events=receipt.logs.filter(log=>eq(log.address,vault)&&eq(log.topics[0],payoutAbi.getEvent('Paid').topicHash))
      .map(log=>{
        requireEvidence(!log.removed&&eq(log.transactionHash,hash)&&eq(log.blockHash,receipt.blockHash),'Noncanonical payout log');
        return payoutAbi.parseLog(log).args;
      }).filter(args=>eq(args.id,id));
    let status=receipt.status==='0x1'?'PAID':'REVERTED';
    if(status==='PAID'&&sponsorDigest!==undefined){
      const results=receipt.logs.filter(log=>eq(log.address,to)&&eq(log.topics[0],sponsoredAbi.getEvent('SponsoredResult').topicHash))
        .map(log=>{
          requireEvidence(!log.removed&&eq(log.transactionHash,hash)&&eq(log.blockHash,receipt.blockHash),
            'Noncanonical sponsorship log');
          return sponsoredAbi.parseLog(log).args;
        }).filter(args=>eq(args.digest,sponsorDigest));
      requireEvidence(results.length===1,'Sponsorship result mismatch');
      if(!results[0].success)status='INTERNAL_FAILED';
    }
    const succeeded=status==='PAID';
    requireEvidence(succeeded?events.length===1&&eq(events[0].recipient,recipient)&&eq(events[0].asset,asset)&&
      events[0].amount===BigInt(amount):events.length===0,'Creator payout mismatch');
    const gasUsed=BigInt(receipt.gasUsed),gasPrice=BigInt(receipt.effectiveGasPrice);
    requireEvidence(gasUsed>0n&&gasPrice>=0n,'Invalid gas evidence');
    return {finalNumber:BigInt(final.number),finalHash:final.hash,
      result:{status,hash:hash.toLowerCase(),blockHash:receipt.blockHash.toLowerCase(),
        blockNumber:toQuantity(BigInt(receipt.blockNumber)),payout:succeeded?{id,recipient,asset,amount:String(BigInt(amount))}:null,
        networkCost:{payer:from,gasUsed:String(gasUsed),effectiveGasPrice:String(gasPrice),
          wei:String(gasUsed*gasPrice),settlement:'REQUIRES_SEPARATE_COST_PROOF'}}};
  }));
  if(observed.some(value=>value.pending))return {status:'PENDING_WITNESSES'};
  const [a,b]=observed;
  requireEvidence(JSON.stringify(a.result)===JSON.stringify(b.result),'Witness receipt disagreement');
  const head=a.finalNumber<=b.finalNumber?a:b;
  const blocks=await Promise.all(witnesses.map(({rpc})=>rpc('eth_getBlockByNumber',[toQuantity(head.finalNumber),false])));
  requireEvidence(blocks.every(block=>eq(block?.hash,head.finalHash)),'Witness finalized hash disagreement');
  return {...a.result,commonFinalized:{number:toQuantity(head.finalNumber),hash:head.finalHash}};
}
